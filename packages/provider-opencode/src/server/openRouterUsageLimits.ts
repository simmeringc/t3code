import * as NodeSqlite from "node:sqlite";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const Key = Schema.Struct({ type: Schema.Literals(["key", "api"]), key: Schema.String });
const storedKey = Schema.decodeOption(Schema.fromJsonString(Key));
const authFile = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ openrouter: Key })));
const Credits = Schema.Struct({
  data: Schema.Struct({ total_credits: Schema.Finite, total_usage: Schema.Finite }),
});
const KeyLimit = Schema.Struct({
  data: Schema.Struct({
    limit: Schema.NullOr(Schema.Finite),
    limit_remaining: Schema.NullOr(Schema.Finite),
    limit_reset: Schema.optional(Schema.NullOr(Schema.Literals(["daily", "weekly", "monthly"]))),
    usage: Schema.optional(Schema.Finite),
  }),
});

function databaseKey(databasePath: string) {
  try {
    const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout = 100");
      const row = database
        .prepare(`SELECT value FROM credential
        WHERE integration_id = 'openrouter' AND active IS NOT 0
        ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`)
        .get();
      return typeof row?.value === "string"
        ? Option.getOrUndefined(storedKey(row.value))?.key
        : undefined;
    } finally {
      database.close();
    }
  } catch {
    // Older installations only have auth.json.
    return undefined;
  }
}

const readKeys = Effect.fn("OpenRouter.readKeys")(function* (env: NodeJS.ProcessEnv) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const home = env.HOME || env.USERPROFILE || (yield* HostProcess.HomeDirectory);
  const dir = env.OPENCODE_DATA_DIR?.split(",")
    .map((entry) => entry.trim())
    .find(Boolean);
  const root = dir
    ? path.resolve(expandHomePath(dir, home))
    : path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"), "opencode");
  const file = env.OPENCODE_DB ?? "opencode.db";
  const stored =
    env.OPENCODE_AUTH_CONTENT || file === ":memory:"
      ? undefined
      : databaseKey(path.resolve(root, file));
  const contents =
    env.OPENCODE_AUTH_CONTENT ||
    (yield* fs.readFileString(path.join(root, "auth.json")).pipe(Effect.orElseSucceed(() => "{}")));
  const auth = Option.getOrUndefined(authFile(contents))?.openrouter.key;
  return [
    ...new Set(
      [stored, auth, env.OPENROUTER_API_KEY]
        .map((key) => key?.trim())
        .filter((key): key is string => Boolean(key)),
    ),
  ];
});

const sha256 = (text: string) =>
  Effect.flatMap(Digest.Digest, (digest) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(text)),
  ).pipe(Effect.map(Hex.encode), Effect.orDie);

function keyWindow(
  data: (typeof KeyLimit.Type)["data"],
  now: DateTime.Utc,
): ServerProviderUsageWindow | undefined {
  if (data.limit === null || data.limit <= 0) return;
  const limitUsd = data.limit;
  const remainingUsd = Math.max(0, data.limit_remaining ?? limitUsd - Math.max(0, data.usage ?? 0));
  const usedUsd = Math.max(0, limitUsd - remainingUsd);
  const reset = data.limit_reset;
  const next =
    reset === "daily"
      ? DateTime.add(DateTime.startOf(now, "day"), { days: 1 })
      : reset === "weekly"
        ? DateTime.add(DateTime.startOf(now, "week", { weekStartsOn: 1 }), { days: 7 })
        : reset === "monthly"
          ? DateTime.add(DateTime.startOf(now, "month"), { months: 1 })
          : undefined;
  return {
    id: "openrouter_key_limit",
    kind: reset === "weekly" || reset === "monthly" ? reset : "other",
    label: `OpenRouter ${reset ?? "key"} limit`,
    providerIds: ["openrouter"],
    usedPercent: clampPercent((usedUsd / limitUsd) * 100),
    creditBalance: { usedUsd, remainingUsd, limitUsd },
    ...(next ? { resetsAt: DateTime.formatIso(next) } : {}),
    ...(reset === "daily" || reset === "weekly"
      ? { windowDurationMins: reset === "daily" ? 1440 : 10080 }
      : {}),
  };
}

const request = Effect.fn("OpenRouter.request")(
  function* <A>(endpoint: "credits" | "key", key: string, schema: Schema.Codec<A, unknown>) {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`https://openrouter.ai/api/v1/${endpoint}`).pipe(
        HttpClientRequest.bearerToken(key),
      ),
    );
    const status = response.status;
    const body =
      status >= 200 && status < 300
        ? yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    return { status, body, timeout: false };
  },
  Effect.timeout("5 seconds"),
  Effect.catch((error) =>
    Effect.succeed({ status: 0, body: undefined, timeout: Cause.isTimeoutError(error) }),
  ),
);

const probe = Effect.fn("OpenRouter.probe")(function* (keys: readonly string[], now: DateTime.Utc) {
  const checkedAt = DateTime.formatIso(now);
  const failed = (message: string) =>
    makeUnavailableUsageLimits({ reason: "probeFailed", checkedAt, message });
  for (const key of keys) {
    const [credits, cap] = yield* Effect.all(
      [request("credits", key, Credits), request("key", key, KeyLimit)],
      { concurrency: "unbounded" },
    );
    if (credits.status === 401 && cap.status === 401) continue;
    const windows: ServerProviderUsageWindow[] = [];
    const account = credits.body?.data;
    if (account) {
      const limitUsd = Math.max(0, account.total_credits);
      const usedUsd = Math.max(0, account.total_usage);
      const remainingUsd = Math.max(0, account.total_credits - account.total_usage);
      windows.push({
        id: "openrouter_credits",
        kind: "other",
        label: "OpenRouter credits",
        providerIds: ["openrouter"],
        usedPercent: limitUsd <= 0 ? 100 : clampPercent((usedUsd / limitUsd) * 100),
        creditBalance: { usedUsd, remainingUsd, limitUsd },
      });
    }
    const limit = cap.body && keyWindow(cap.body.data, now);
    const balance = windows[0]?.creditBalance;
    if (
      limit &&
      (!balance || limit.resetsAt || limit.creditBalance!.remainingUsd < balance.remainingUsd)
    )
      windows.push(limit);
    if (windows.length) {
      return {
        ...makeUsageLimits({ checkedAt, windows }),
        credentialFingerprint: yield* sha256(`openrouter\0${key}`),
        externalUsage: { label: "OpenRouter", url: "https://openrouter.ai/settings/credits" },
      };
    }
    if (credits.status === 403 && cap.body && !limit)
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    if (credits.status === 401 || cap.status === 401) continue;
    return failed(
      credits.timeout || cap.timeout
        ? "OpenRouter credits request timed out after 5 seconds."
        : "Could not read OpenRouter credits.",
    );
  }
  return failed("OpenRouter credits request failed (HTTP 401). Check the OpenRouter API key.");
});

const cache = new Map<string, { at: number; limits: ServerProviderUsageLimits }>();
const pending = new Map<string, Deferred.Deferred<ServerProviderUsageLimits>>();

export function clearOpenRouterUsageLimitsCacheForTests() {
  cache.clear();
  pending.clear();
}

export const readOpenRouterUsageLimits = Effect.fn("readOpenRouterUsageLimits")(function* (input: {
  readonly enabled: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly serverUrl: string;
  readonly fresh?: boolean;
}) {
  const now = yield* DateTime.now;
  const unsupported = makeUnavailableUsageLimits({
    checkedAt: DateTime.formatIso(now),
    reason: "unsupported",
  });
  if (!input.enabled || input.serverUrl.trim()) return unsupported;
  const keys = yield* readKeys(input.environment);
  if (!keys.length) return unsupported;
  const id = yield* sha256(keys.map((key) => `${key.length}:${key}`).join(""));
  const at = DateTime.toEpochMillis(now);
  const cached = cache.get(id);
  if (!input.fresh && cached && at >= cached.at && at - cached.at < 5 * 60_000)
    return cached.limits;
  const flight = `${id}:${input.fresh === true}`;
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      const existing = pending.get(flight);
      if (existing) return restore(Deferred.await(existing));
      const result = Deferred.makeUnsafe<ServerProviderUsageLimits>();
      pending.set(flight, result);
      return Effect.interruptible(
        probe(keys, now).pipe(
          Effect.tap((limits) =>
            Effect.sync(() => {
              if (!limits.windows.length || (cache.get(id)?.at ?? -Infinity) > at) return;
              cache.delete(id);
              cache.set(id, { at, limits });
              if (cache.size > 16) cache.delete(cache.keys().next().value!);
            }),
          ),
        ),
      ).pipe(
        Effect.onExit((exit) => {
          if (pending.get(flight) === result) pending.delete(flight);
          return Deferred.done(result, exit);
        }),
        Effect.forkDetach,
        Effect.andThen(restore(Deferred.await(result))),
      );
    }),
  );
});

export function mergeOpenCodeUsageLimits(
  primary: ServerProviderUsageLimits,
  openRouter: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  if (!openRouter.windows.length)
    return primary.unavailable?.reason === "unsupported" &&
      openRouter.unavailable?.reason === "probeFailed"
      ? openRouter
      : primary;
  if (!primary.windows.length) return openRouter;
  return {
    ...primary,
    ...makeUsageLimits({
      checkedAt:
        primary.checkedAt < openRouter.checkedAt ? primary.checkedAt : openRouter.checkedAt,
      windows: [...primary.windows, ...openRouter.windows],
    }),
    credentialFingerprint:
      [primary.credentialFingerprint, openRouter.credentialFingerprint].filter(Boolean).join("|") ||
      undefined,
    externalUsage: primary.externalUsage ?? openRouter.externalUsage,
  };
}
