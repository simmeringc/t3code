import {
  type ProjectId,
  type RecapGetInput,
  type RecapGetResult,
  type RecapRefreshInput,
  type RecapRefreshResult,
  type RecapTarget,
  type ThreadId,
  ThreadRecapEntry,
} from "@t3tools/contracts";
import { sliceWholeGraphemes } from "@t3tools/provider-core/server/textGenerationUtils";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

interface Snapshot {
  readonly entry: ThreadRecapEntry;
  readonly reply?: string;
  readonly projectId?: ProjectId;
}

const maxBytes = 2 * 1024 * 1024;
const maxEntries = 300;
const decodeCache = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(ThreadRecapEntry)));
const encodeEntry = Schema.encodeEffect(Schema.fromJsonString(ThreadRecapEntry));
const decodeEntry = Schema.decodeUnknownEffect(ThreadRecapEntry);
const revision = (entry: ThreadRecapEntry) =>
  JSON.stringify([entry.threadId, entry.runId, entry.messageId, entry.messageUpdatedAt]);

function empty(
  { threadId, runId }: RecapTarget,
  generationState: ThreadRecapEntry["generationState"],
): ThreadRecapEntry {
  return {
    threadId,
    runId,
    messageId: null,
    messageUpdatedAt: null,
    source: "empty",
    generationState,
    excerpt: "",
    headline: null,
    highlights: [],
    askSummary: null,
    needsDecision: false,
  };
}

function plainText(text: string) {
  const plain = text
    .replace(/!?\[([^[\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|>|[-+*]|\d+[.)])\s+/gm, "")
    .replace(/^```[^\n]*/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|\s)([*_])([^*_\n]+)\2(?=\W|$)/g, "$1$3")
    .replace(/\s+/g, " ")
    .trim();
  return sliceWholeGraphemes(plain || text, 280).trimEnd() || "…";
}

function redact(text: string) {
  return text
    .toWellFormed()
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(/^```(?:diff|patch|stdout|stderr)\b[\s\S]*?(?:^```|(?![\s\S]))/gim, "[omitted]")
    .replace(/(?:request_secret|t3_environment_link)\b[^\n]*/gi, "[omitted]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted]")
    .replace(/https?:\/\/[^\s)]+/gi, "[link]")
    .replace(
      /(?:\bbearer\s+|\bauthorization["']?\s*:\s*|(?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*)[^\n]+/gi,
      "[redacted]",
    )
    .replace(/(?:\/Users\/|\/home\/|~\/)[^\s)]+/g, "[path]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+/g, "[redacted]");
}

export class ThreadRecapService extends Context.Service<
  ThreadRecapService,
  {
    readonly getRecaps: (input: RecapGetInput) => Effect.Effect<RecapGetResult>;
    readonly refreshRecap: (input: RecapRefreshInput) => Effect.Effect<RecapRefreshResult>;
  }
>()("t3/recap/ThreadRecapService") {}

const makeCache = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(baseDir, "recap-cache-v1.json");
  const entries = new Map<string, ThreadRecapEntry>();
  const writes = yield* Semaphore.make(1);

  const touch = (entry: ThreadRecapEntry) => {
    const key = revision(entry);
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (!oldest.done) entries.delete(oldest.value);
    }
    return entry;
  };

  const persist = Effect.gen(function* () {
    const parts: string[] = [];
    let bytes = 2;
    for (const [key, entry] of Array.from(entries).reverse()) {
      const part = yield* encodeEntry(entry);
      bytes += Buffer.byteLength(part) + (parts.length ? 1 : 0);
      if (bytes > maxBytes) entries.delete(key);
      else parts.push(part);
    }
    const temp = yield* fs.makeTempFileScoped({ directory: baseDir, prefix: "recap-" });
    yield* fs.writeFileString(temp, "[" + parts.reverse().join(",") + "]", { mode: 0o600 });
    yield* fs.chmod(temp, 0o600);
    yield* fs.rename(temp, file);
  }).pipe(Effect.scoped, Effect.ignore, writes.withPermit);

  yield* Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return;
    const info = yield* fs.lstat(file);
    if (info.type !== "File") return;
    if (Number(info.size) > maxBytes) return yield* persist;
    if ((info.mode & 0o777) !== 0o600) yield* fs.chmod(file, 0o600);
    const saved = yield* decodeCache(yield* fs.readFileString(file));
    for (const entry of saved) {
      if (
        entry.source === "ai" &&
        entry.generationState === "ready" &&
        entry.headline &&
        entry.messageId &&
        entry.messageUpdatedAt
      )
        touch(entry);
    }
    if (entries.size !== saved.length) yield* persist;
  }).pipe(Effect.catchTags({ SchemaError: () => persist }), Effect.ignore);

  return {
    get: (key: string) => {
      const entry = entries.get(key);
      return entry && touch(entry);
    },
    store: (entry: ThreadRecapEntry) => {
      touch(entry);
      return persist;
    },
    evict: (threadId: ThreadId) => {
      let changed = false;
      for (const [key, entry] of entries) {
        if (entry.threadId === threadId) {
          entries.delete(key);
          changed = true;
        }
      }
      return changed ? persist : Effect.void;
    },
  };
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const generator = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const cache = yield* makeCache;
  const permits = yield* Semaphore.make(2);
  const scope = yield* Effect.scope;
  const flights = new Map<string, { threadId: ThreadId; fiber: Fiber.Fiber<ThreadRecapEntry> }>();

  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, (event) => {
      if (event.type !== "thread.archived" && event.type !== "thread.deleted") return Effect.void;
      for (const [key, flight] of flights) {
        if (flight.threadId === event.threadId) flights.delete(key);
      }
      return cache.evict(event.threadId);
    }),
  );

  const read = Effect.fnUntraced(function* (target: RecapTarget, forGeneration: boolean) {
    const { threadId, runId } = target;
    const { thread, runs, messages } = yield* threads.getThreadRecords(
      threadId,
      ["runs", "messages"],
      {
        messageRoles: ["assistant"],
        messageRunIds: [runId],
        recentMessageLimit: 4,
      },
    );
    const run = runs.find((item) => item.id === runId);
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      !run ||
      run.status === "rolled_back" ||
      runs.some((other) => other.ordinal > run.ordinal && other.status === "completed")
    ) {
      return { entry: empty(target, "stale_run") };
    }
    const message = messages.findLast(
      (item) =>
        item.threadId === threadId &&
        item.runId === runId &&
        item.role === "assistant" &&
        !item.streaming &&
        !item.workflowScript &&
        item.text.trim().length > 0,
    );
    if (!message || !ThreadManagement.isTerminalRunStatus(run.status)) {
      return { entry: empty(target, "not_requested") };
    }
    const text = message.text.trim();
    const reply = redact(sliceWholeGraphemes(text, 4_000));
    const entry: ThreadRecapEntry = {
      ...empty(target, text.length <= 240 ? "ready" : "not_requested"),
      messageId: message.id,
      messageUpdatedAt: DateTime.formatIso(message.updatedAt),
      source: "excerpt",
      excerpt: plainText(reply),
    };
    return forGeneration && text.length > 240
      ? { entry, reply: sliceWholeGraphemes(reply, 4_000), projectId: thread.projectId }
      : { entry };
  });

  const inspect = Effect.fnUntraced(function* (
    target: RecapTarget,
    forGeneration = false,
  ): Effect.fn.Return<Snapshot> {
    return yield* read(target, forGeneration).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed({
              entry: { ...empty(target, "failed"), errorDetail: "Could not read this reply." },
            }),
      ),
    );
  });

  const generate = Effect.fnUntraced(function* (snapshot: Snapshot, key: string) {
    const { entry, reply, projectId } = snapshot;
    if (reply === undefined || projectId === undefined) return entry;
    const owner = yield* Effect.fiberId;
    const current = () => flights.get(key)?.fiber.id === owner;
    const failed = {
      ...entry,
      generationState: "failed",
      errorDetail: "Could not generate highlights.",
    } as const;
    const result = yield* Effect.gen(function* () {
      if (!current()) return empty(entry, "stale_run");
      const { settings } = resolveProjectSettings(yield* serverSettings.getSettings, projectId);
      const generated = yield* generator.generateThreadRecap({
        modelSelection: settings.textGenerationModelSelection,
        projectId,
        cwd: config.cwd,
        assistantReply: reply,
        responseTimeout: "15 seconds",
      });
      if (!generated.headline?.trim()) return failed;
      return yield* decodeEntry({
        ...entry,
        source: "ai",
        generationState: "ready",
        headline: generated.headline,
        highlights: generated.highlights,
        askSummary: generated.askSummary,
        needsDecision: generated.needsDecision,
      });
    }).pipe(
      Effect.timeout("15 seconds"),
      permits.withPermit,
      Effect.catchTags({
        TextGenerationError: (error) =>
          Effect.succeed(
            /unsupported|does not (?:support|provide)|no text generation provider is available/i.test(
              error.detail,
            )
              ? {
                  ...entry,
                  generationState: "unsupported" as const,
                  errorDetail: "This provider cannot generate highlights.",
                }
              : failed,
          ),
        TimeoutError: () =>
          Effect.succeed({ ...failed, errorDetail: "Highlight generation timed out." }),
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(failed),
      ),
    );
    if (!current()) return empty(entry, "stale_run");
    if (result.source !== "ai") return result;
    const latest = yield* inspect(entry);
    if (revision(latest.entry) !== key) return latest.entry;
    if (!current()) return empty(entry, "stale_run");
    yield* cache.store(result);
    return result;
  });

  const getRecaps = Effect.fn("ThreadRecapService.getRecaps")(function* (input: RecapGetInput) {
    const entries = yield* Effect.forEach(
      input.targets,
      (target) =>
        inspect(target).pipe(
          Effect.map(({ entry }) =>
            entry.source === "excerpt" && entry.generationState === "not_requested"
              ? (cache.get(revision(entry)) ?? entry)
              : entry,
          ),
        ),
      { concurrency: 4 },
    );
    return { entries };
  });

  const refreshRecap = Effect.fn("ThreadRecapService.refreshRecap")(function* (
    input: RecapRefreshInput,
  ) {
    const snapshot = yield* inspect(input, true);
    const { entry } = snapshot;
    if (entry.source !== "excerpt" || entry.generationState !== "not_requested") return { entry };
    const key = revision(entry);
    const hit = !input.force && cache.get(key);
    if (hit) return { entry: hit };
    let flight = flights.get(key);
    if (!flight) {
      const fiber = yield* generate(snapshot, key).pipe(Effect.forkIn(scope));
      flight = { threadId: input.threadId, fiber };
      flights.set(key, flight);
      fiber.addObserver(() => {
        if (flights.get(key)?.fiber === fiber) flights.delete(key);
      });
    }
    return { entry: yield* Fiber.join(flight.fiber) };
  });

  return ThreadRecapService.of({ getRecaps, refreshRecap });
});

export const layer = Layer.effect(ThreadRecapService, make);
