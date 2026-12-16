import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  RunId,
  TextGenerationError,
  ThreadId,
  ThreadRecapEntry,
} from "@t3tools/contracts";
import type { ThreadRecapGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import type { ProjectionRecords } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Recaps from "./ThreadRecapService.ts";

const runId = RunId.make("run");
const target = (id: string) => ({ threadId: ThreadId.make(id), runId });
const first = target("first");
const second = target("second");
const generated = {
  headline: "Ready",
  highlights: ["Passed"],
  askSummary: null,
  needsDecision: false,
};
const cacheSchema = Schema.fromJsonString(Schema.Array(ThreadRecapEntry));
const decode = Schema.decodeEffect(cacheSchema);
const encode = Schema.encodeEffect(cacheSchema);

const harness = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-recap-" });
  const file = path.join(baseDir, "recap-cache-v1.json");
  const events = yield* Queue.unbounded<{
    event: OrchestrationV2DomainEvent;
    done: Deferred.Deferred<void>;
  }>();
  const calls: ThreadRecapGenerationInput[] = [];
  const state = {
    text: "x".repeat(241),
    messageId: MessageId.make("reply"),
    updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
    streaming: false,
    superseded: false,
    generate: (() =>
      Effect.succeed(generated)) as TextGeneration.TextGeneration["Service"]["generateThreadRecap"],
  };
  const threads: Partial<ThreadManagement.ThreadManagementService["Service"]> = {
    streamDomainEvents: Stream.fromQueue(events).pipe(
      Stream.flatMap(({ event, done }) =>
        Stream.make(event).pipe(
          Stream.concat(Stream.drain(Stream.fromEffect(Deferred.succeed(done, undefined)))),
        ),
      ),
    ),
    getThreadRecords: (threadId, fields, filter) =>
      Effect.sync(() => {
        if (threadId === "broken") throw new Error("private data");
        expect(fields).toEqual(["runs", "messages"]);
        expect(filter).toEqual({
          messageRoles: ["assistant"],
          messageRunIds: [runId],
          recentMessageLimit: 4,
        });
        const message = {
          threadId,
          runId,
          id: state.messageId,
          updatedAt: state.updatedAt,
          text: state.text,
          role: "assistant",
          streaming: state.streaming,
          attachments: [{ name: "private attachment" }],
        };
        return {
          thread: {
            id: threadId,
            projectId: ProjectId.make("project"),
            deletedAt: null,
            archivedAt: null,
          },
          runs:
            threadId === "missing"
              ? []
              : [
                  { id: runId, status: "completed", ordinal: 1 },
                  ...(state.superseded ? [{ id: "later", status: "completed", ordinal: 2 }] : []),
                ],
          messages: [
            message,
            { ...message, role: "user", text: "request_secret" },
            { ...message, streaming: true, text: "stream" },
          ],
        } as unknown as ProjectionRecords<(typeof fields)[number]>;
      }),
  };
  const load = Effect.gen(function* () {
    const context = yield* Layer.build(
      Recaps.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              ThreadManagement.ThreadManagementService,
              threads as ThreadManagement.ThreadManagementService["Service"],
            ),
            ServerConfig.layerTest(baseDir, baseDir),
            ServerSettings.layerTest(),
            Layer.succeed(TextGeneration.TextGeneration, {
              generateThreadRecap: (input) => {
                calls.push(input);
                return state.generate(input);
              },
            } as TextGeneration.TextGeneration["Service"]),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
    );
    return Context.get(context, Recaps.ThreadRecapService);
  });
  const evict = Effect.fnUntraced(function* (
    threadId: ThreadId,
    type: "thread.archived" | "thread.deleted",
  ) {
    const done = yield* Deferred.make<void>();
    yield* Queue.offer(events, { event: { threadId, type } as OrchestrationV2DomainEvent, done });
    yield* Deferred.await(done);
  });
  return {
    fs,
    file,
    baseDir,
    load,
    calls,
    state,
    evict,
    disk: fs.readFileString(file).pipe(Effect.flatMap(decode)),
  };
}, Effect.provide(NodeServices.layer));

it.effect("keeps reads and short replies model-free and sends only bounded finalized text", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    const get = service.getRecaps({ targets: [first] });
    h.state.text = "  " + "x".repeat(240) + "  ";
    expect((yield* get).entries[0]).toMatchObject({ source: "excerpt", generationState: "ready" });
    expect((yield* service.refreshRecap({ ...first, force: true })).entry.source).toBe("excerpt");
    h.state.text = "## **Done**\n- [Read](https://example.test)  now";
    expect((yield* get).entries[0]?.excerpt).toBe("Done Read now");
    h.state.text = "x".repeat(241);
    expect((yield* get).entries[0]).toMatchObject({
      source: "excerpt",
      generationState: "not_requested",
    });
    expect(h.calls).toHaveLength(0);
    expect((yield* service.refreshRecap(first)).entry.source).toBe("ai");
    expect(h.calls[0]).toMatchObject({
      assistantReply: h.state.text,
      responseTimeout: "15 seconds",
      modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
    });
    h.state.text = "x".repeat(279) + "😀" + "y".repeat(3718) + "😀more";
    const { entry } = yield* service.refreshRecap({ ...first, force: true });
    expect(entry.excerpt).toBe("x".repeat(279));
    expect(h.calls[1]?.assistantReply).toBe(h.state.text.slice(0, 3999));
    h.state.text = [
      "token=private-value",
      "request_secret hidden",
      "t3_environment_link hidden",
      "```diff",
      "+hidden",
      "```",
      "z".repeat(250),
    ].join("\n");
    yield* service.refreshRecap({ ...first, force: true });
    expect(h.calls[2]?.assistantReply).toBe(
      "[redacted]\n[omitted]\n[omitted]\n[omitted]\n" + "z".repeat(250),
    );
  }),
);

it.effect("isolates missing, superseded, streaming and unreadable replies", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    const { entries } = yield* service.getRecaps({
      targets: [target("broken"), target("missing"), first],
    });
    expect(entries.map((entry) => entry.generationState)).toEqual([
      "failed",
      "stale_run",
      "not_requested",
    ]);
    expect(entries[0]?.errorDetail).toBe("Could not read this reply.");
    h.state.streaming = true;
    expect((yield* service.refreshRecap(first)).entry).toMatchObject({
      source: "empty",
      excerpt: "",
      headline: null,
      highlights: [],
      askSummary: null,
      needsDecision: false,
    });
    h.state.streaming = false;
    h.state.superseded = true;
    expect((yield* service.refreshRecap(first)).entry.generationState).toBe("stale_run");
    expect(h.calls).toHaveLength(0);
  }),
);

it.effect(
  "persists private atomic replacements, reloads matching revisions and invalidates either revision field",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const service = yield* h.load;
      const { entry } = yield* service.refreshRecap(first);
      const before = yield* h.fs.stat(h.file);
      expect(before.mode & 0o777).toBe(0o600);
      expect(yield* h.disk).toEqual([entry]);
      const restarted = yield* h.load;
      const get = restarted.getRecaps({ targets: [first] });
      expect((yield* get).entries).toEqual([entry]);
      yield* restarted.refreshRecap(first);
      expect(h.calls).toHaveLength(1);
      h.state.messageId = MessageId.make("replacement");
      expect((yield* get).entries[0]?.source).toBe("excerpt");
      yield* restarted.refreshRecap(first);
      expect((yield* h.fs.stat(h.file)).ino).not.toEqual(before.ino);
      h.state.updatedAt = DateTime.makeUnsafe("2026-01-02T00:00:00Z");
      expect((yield* get).entries[0]?.source).toBe("excerpt");
      yield* restarted.refreshRecap(first);
      yield* restarted.refreshRecap({ ...first, force: true });
      expect(h.calls).toHaveLength(4);
      expect(
        (yield* h.fs.readDirectory(h.baseDir)).filter((name) => name.startsWith("recap-")),
      ).toEqual(["recap-cache-v1.json"]);
    }),
);

it.effect(
  "resets corrupt and oversized caches, promotes hits and evicts the oldest of 301 revisions",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      for (const invalid of ["{", "x".repeat(2 * 1024 * 1024 + 1)]) {
        yield* h.fs.writeFileString(h.file, invalid);
        yield* h.load;
        expect(yield* h.disk).toEqual([]);
      }
      const seed = (yield* (yield* h.load).refreshRecap(first)).entry;
      const entries = Array.from({ length: 300 }, (_, index) => ({
        ...seed,
        ...target(String(index)),
      }));
      yield* h.fs.writeFileString(h.file, yield* encode(entries));
      const service = yield* h.load;
      yield* service.getRecaps({ targets: [target("0")] });
      yield* service.refreshRecap(first);
      const ids = (yield* h.disk).map((entry) => entry.threadId);
      expect(ids).toHaveLength(300);
      expect(ids.slice(-2)).toEqual(["0", "first"]);
      expect(ids).not.toContain("1");
    }),
);

it.effect("prunes by serialized bytes before hitting the entry limit", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    const large = "界".repeat(360_000);
    yield* service.refreshRecap(target(large));
    yield* service.refreshRecap(target(large + "2"));
    const saved = yield* h.disk;
    expect(saved).toHaveLength(1);
    expect(saved[0]?.threadId.endsWith("2")).toBe(true);
    expect(Number((yield* h.fs.stat(h.file)).size)).toBeLessThanOrEqual(2 * 1024 * 1024);
  }),
);

it.effect("discards late generations after supersession or archive", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    for (const change of ["archive", "supersede"]) {
      const release = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      h.state.generate = () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(generated),
        );
      const request = yield* service.refreshRecap(first).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      if (change === "archive") yield* h.evict(first.threadId, "thread.archived");
      else h.state.superseded = true;
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(request)).entry.generationState).toBe("stale_run");
      expect(yield* h.fs.exists(h.file)).toBe(false);
    }
  }),
);

it.effect("evicts just the archived or deleted thread from memory and disk", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    yield* service.refreshRecap(first);
    yield* service.refreshRecap(second);
    yield* h.evict(first.threadId, "thread.archived");
    expect((yield* h.disk).map((entry) => entry.threadId)).toEqual([second.threadId]);
    yield* h.evict(second.threadId, "thread.deleted");
    expect(yield* h.disk).toEqual([]);
    expect(
      (yield* service.getRecaps({ targets: [first, second] })).entries.map((entry) => entry.source),
    ).toEqual(["excerpt", "excerpt"]);
  }),
);

it.effect("shares in-flight work, bounds generation to two and persists concurrent writes", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const service = yield* h.load;
    const release = yield* Deferred.make<void>();
    const started = yield* Deferred.make<void>();
    let active = 0;
    let peak = 0;
    h.state.generate = () =>
      Effect.gen(function* () {
        peak = Math.max(peak, ++active);
        if (active === 2) yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
        active--;
        return generated;
      });
    const requests = [first, first, { ...first, force: true }, second, target("third")];
    const all = yield* Effect.forEach(requests, (item) => service.refreshRecap(item), {
      concurrency: "unbounded",
    }).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(all)).map(({ entry }) => entry.source)).toEqual(
      requests.map(() => "ai"),
    );
    expect(h.calls).toHaveLength(3);
    expect(peak).toBe(2);
    expect(yield* h.disk).toHaveLength(3);
  }),
);

it.effect(
  "times out after 15 seconds and returns safe excerpts for unsupported, invalid or failed generation",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const service = yield* h.load;
      const started = yield* Deferred.make<void>();
      h.state.generate = () =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
      const fiber = yield* service.refreshRecap(first).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("15 seconds");
      expect((yield* Fiber.join(fiber)).entry).toMatchObject({
        source: "excerpt",
        generationState: "failed",
        errorDetail: "Highlight generation timed out.",
      });
      for (const [detail, expected] of [
        ["Kiro does not provide application text generation.", "unsupported"],
        ["private-value", "failed"],
      ] as const) {
        h.state.generate = () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadRecap",
              detail,
              cause: new Error("private-value"),
            }),
          );
        const { entry } = yield* service.refreshRecap(first);
        expect(entry).toMatchObject({ source: "excerpt", generationState: expected });
        expect(entry.errorDetail).not.toContain("private-value");
      }
      h.state.generate = () => Effect.succeed({ ...generated, headline: "x".repeat(111) });
      expect((yield* service.refreshRecap(first)).entry.generationState).toBe("failed");
      expect(yield* h.fs.exists(h.file)).toBe(false);
    }),
);
