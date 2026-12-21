import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach } from "vite-plus/test";
import {
  clearOpenRouterUsageLimitsCacheForTests,
  mergeOpenCodeUsageLimits,
  readOpenRouterUsageLimits,
} from "./openRouterUsageLimits.ts";

beforeEach(clearOpenRouterUsageLimitsCacheForTests);
const credits = { total_credits: 10, total_usage: 0.75 };
const unlimited = { limit: null, limit_remaining: null };
const env = { OPENCODE_AUTH_CONTENT: "{}", OPENROUTER_API_KEY: "fixture" };
function harness(account: unknown = credits, cap: unknown = unlimited) {
  let requests = 0;
  const client = HttpClient.make((request) => {
    requests++;
    assert.strictEqual(request.method, "GET");
    assert.oneOf(request.url, [
      "https://openrouter.ai/api/v1/credits",
      "https://openrouter.ai/api/v1/key",
    ]);
    const reply =
      request.headers.authorization === "Bearer stale"
        ? 401
        : request.url.endsWith("/credits")
          ? account
          : cap;
    if (reply === "timeout") return Effect.never;
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        typeof reply === "number"
          ? new Response(null, { status: reply })
          : Response.json({ data: reply }),
      ),
    );
  });
  const read = (environment: NodeJS.ProcessEnv = env, fresh = false, serverUrl = "") =>
    readOpenRouterUsageLimits({ enabled: true, serverUrl, environment, fresh }).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(HostProcess.HomeDirectory, "/unused"),
    );
  return { read, count: () => requests };
}

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("OpenRouter credits", (it) => {
  it.effect("reads the selected database key before auth.json, then retries rejected keys", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(home, "opencode");
      yield* fs.makeDirectory(dir);
      const database = new NodeSqlite.DatabaseSync(path.join(dir, "opencode.db"));
      try {
        database.exec(
          "CREATE TABLE credential(id INTEGER,integration_id TEXT,active INTEGER,time_created INTEGER,value TEXT)",
        );
        const insert = database.prepare("INSERT INTO credential VALUES(?, 'openrouter', ?, ?, ?)");
        insert.run(1, 1, 1, JSON.stringify({ type: "key", key: "older" }));
        insert.run(2, 1, 2, JSON.stringify({ type: "key", key: "stale" }));
        insert.run(3, 0, 3, JSON.stringify({ type: "key", key: "inactive" }));
      } finally {
        database.close();
      }
      yield* fs.writeFileString(
        path.join(dir, "auth.json"),
        JSON.stringify({ openrouter: { type: "api", key: "current" } }),
      );
      const { read, count } = harness();
      const result = yield* read({
        HOME: home,
        OPENCODE_DATA_DIR: " , ~/opencode, ignored",
        OPENROUTER_API_KEY: "fallback",
      });
      assert.strictEqual(count(), 4);
      const file = yield* read({ OPENCODE_DB: ":memory:", XDG_DATA_HOME: home });
      assert.match(file.credentialFingerprint ?? "", /^[a-f0-9]{64}$/);
      assert.strictEqual(result.credentialFingerprint, file.credentialFingerprint);
      const inline = yield* read(
        {
          XDG_DATA_HOME: home,
          OPENCODE_AUTH_CONTENT: JSON.stringify({ openrouter: { type: "key", key: "current" } }),
        },
        true,
      );
      assert.strictEqual(inline.credentialFingerprint, file.credentialFingerprint);
      assert.strictEqual(count(), 8);
    }),
  );
  it.effect("ignores external servers and missing credentials", () =>
    Effect.gen(function* () {
      const { read, count } = harness();
      assert.strictEqual(
        (yield* read(env, false, "https://remote.invalid")).unavailable?.reason,
        "unsupported",
      );
      assert.strictEqual(
        (yield* read({ OPENCODE_AUTH_CONTENT: "{}" })).unavailable?.reason,
        "unsupported",
      );
      assert.strictEqual(count(), 0);
    }),
  );
  it.effect("shows only untimed prepaid credits for a looser lifetime key cap", () =>
    Effect.gen(function* () {
      const limits = yield* harness(credits, { limit: 250, limit_remaining: 249 }).read();
      assert.deepStrictEqual(limits.windows, [
        {
          id: "openrouter_credits",
          kind: "other",
          label: "OpenRouter credits",
          usedPercent: 7.5,
          providerIds: ["openrouter"],
          creditBalance: { usedUsd: 0.75, limitUsd: 10, remainingUsd: 9.25 },
        },
      ]);
      assert.strictEqual(limits.externalUsage?.url, "https://openrouter.ai/settings/credits");
      const tight = yield* harness(credits, { limit: 5, limit_remaining: null, usage: 2 }).read(
        env,
        true,
      );
      assert.deepStrictEqual(tight.windows[1]?.creditBalance, {
        usedUsd: 2,
        remainingUsd: 3,
        limitUsd: 5,
      });
      const restricted = yield* harness(403, { limit: 20, limit_remaining: 18 }).read(env, true);
      assert.strictEqual(restricted.windows[0]?.id, "openrouter_key_limit");
      assert.isUndefined(restricted.windows[0]?.resetsAt);
    }),
  );
  it.effect.each([
    { reset: "daily", at: "2026-12-29", kind: "other", mins: 1440 },
    { reset: "weekly", at: "2027-01-04", kind: "weekly", mins: 10080 },
    { reset: "monthly", at: "2027-01-01", kind: "monthly", mins: undefined },
  ])("keeps a $reset cap with its next UTC reset", ({ reset, at, kind, mins }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-28T18:00:00Z"));
      const result = yield* harness(credits, {
        limit: 100,
        limit_remaining: 80,
        limit_reset: reset,
        extra: true,
      }).read();
      const cap = result.windows.find((w) => w.id === "openrouter_key_limit");
      assert.strictEqual(cap?.resetsAt, `${at}T00:00:00.000Z`);
      assert.strictEqual(cap?.kind, kind);
      assert.strictEqual(cap?.windowDurationMins, mins);
      assert.strictEqual(cap?.usedPercent, 20);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  it.effect(
    "shares live probes, preserves the sample time and bypasses the cooldown on demand",
    () =>
      Effect.gen(function* () {
        const { read, count } = harness();
        const first = yield* read();
        yield* TestClock.adjust("14999 millis");
        assert.strictEqual((yield* read()).checkedAt, first.checkedAt);
        assert.strictEqual(count(), 2);
        const manual = yield* Effect.all([read(env, true), read(env, true)], {
          concurrency: "unbounded",
        });
        assert.strictEqual(count(), 4);
        assert.notStrictEqual(manual[0].checkedAt, first.checkedAt);
        yield* TestClock.adjust("15 seconds");
        yield* read();
        assert.strictEqual(count(), 6);
      }).pipe(Effect.provide(TestClock.layer())),
  );
  it.effect(
    "never caches failures or exposes credentials and tolerates restricted unlimited keys",
    () =>
      Effect.gen(function* () {
        const { read, count } = harness(401, 401);
        const failure = yield* read();
        assert.deepStrictEqual(failure.unavailable, {
          reason: "probeFailed",
          message: "OpenRouter credits request failed (HTTP 401). Check the OpenRouter API key.",
        });
        assert.notInclude(JSON.stringify(failure), env.OPENROUTER_API_KEY);
        yield* read();
        assert.strictEqual(count(), 4);
        assert.strictEqual((yield* harness(403).read()).unavailable?.reason, "unsupported");
        assert.strictEqual(
          (yield* harness({ bad: true }).read()).unavailable?.reason,
          "probeFailed",
        );
        const waiting = yield* harness("timeout", "timeout").read().pipe(Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        assert.include((yield* Fiber.join(waiting)).unavailable?.message ?? "", "timed out");
      }).pipe(Effect.provide(TestClock.layer())),
  );
  it.effect("retains valid Go and Console windows and links across partial failure", () =>
    Effect.gen(function* () {
      const router = yield* harness().read();
      const primary = {
        checkedAt: router.checkedAt,
        credentialFingerprint: "workspace:test",
        externalUsage: { label: "Console", url: "https://opencode.ai/console" },
        windows: [
          { id: "go_weekly", kind: "weekly", label: "Go weekly", usedPercent: 35 },
        ] as const,
      };
      const merged = mergeOpenCodeUsageLimits(primary, router);
      assert.deepStrictEqual(
        merged.windows.map((w) => w.id),
        ["go_weekly", "openrouter_credits"],
      );
      assert.strictEqual(merged.externalUsage, primary.externalUsage);
      assert.notStrictEqual(merged.credentialFingerprint, primary.credentialFingerprint);
      const failed = yield* harness(401, 401).read(env, true);
      const unsupported = yield* harness(403).read(env, true);
      assert.strictEqual(mergeOpenCodeUsageLimits(primary, failed), primary);
      assert.strictEqual(mergeOpenCodeUsageLimits(failed, router), router);
      assert.strictEqual(mergeOpenCodeUsageLimits(unsupported, failed), failed);
    }),
  );
  it.effect(
    "isolates caller interruption on shared in-flight probes and falls back past partial 401s",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let calls = 0;
        const client = HttpClient.make((request) =>
          Effect.gen(function* () {
            calls += 1;
            const auth = request.headers.authorization;
            if (auth === "Bearer sk-stale") {
              return HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: request.url.endsWith("/credits") ? 401 : 500 }),
              );
            }
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify(
                  request.url.endsWith("/credits")
                    ? { data: { total_credits: 10, total_usage: 2 } }
                    : { data: { limit: null, limit_remaining: null, limit_reset: null, usage: 2 } },
                ),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }),
        );
        const run = (environment: NodeJS.ProcessEnv, fresh = false) =>
          readOpenRouterUsageLimits({
            enabled: true,
            serverUrl: "",
            environment,
            fresh,
          }).pipe(
            Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.provideService(HostProcess.HomeDirectory, "/tmp"),
          );
        const first = yield* run(env, true).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const second = yield* run(env, true).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(first);
        yield* Deferred.succeed(release, undefined);
        const joined = yield* Fiber.join(second);
        assert.strictEqual(joined.windows[0]?.creditBalance?.remainingUsd, 8);
        assert.strictEqual(calls, 2);

        const fallback = yield* run({
          OPENCODE_AUTH_CONTENT: JSON.stringify({
            openrouter: { type: "api", key: "sk-stale" },
          }),
          OPENROUTER_API_KEY: "sk-good",
        });
        assert.strictEqual(fallback.windows[0]?.creditBalance?.remainingUsd, 8);
      }),
  );
});
