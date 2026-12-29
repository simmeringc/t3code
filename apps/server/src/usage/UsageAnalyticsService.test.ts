// oxlint-disable effecttsgo/node-builtin-import -- The scan test seeds real transcript files under a disposable provider home.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageDay, type UsageProviderKind } from "@t3tools/contracts/usage";
import { type UsageAnalyticsInput, UsageAnalyticsSummary } from "@t3tools/contracts/usageAnalytics";
import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { makeAttributionReader } from "./usageProjectAttribution.ts";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as UsageAnalyticsService from "./UsageAnalyticsService.ts";
import * as UsageService from "./UsageService.ts";

const input = {
  sinceDay: UsageDay.make("2026-03-08"),
  untilDay: UsageDay.make("2026-03-10"),
  timeZone: "America/Denver",
};

const isSummary = Schema.is(UsageAnalyticsSummary);
function entry(
  provider: UsageProviderKind,
  model: string,
  id: string,
  time: string,
  cost: number | null,
  cwd = "/workspace/main",
) {
  return {
    root: "/workspace/fixtures/" + provider,
    filePath: id,
    record: {
      provider,
      model,
      sessionId: id,
      cwd,
      timestampMs: Date.parse(time),
      reportedCostUsd: cost,
      speed: "standard" as const,
      dedupeKey: null,
      totals: {
        cachedInputTokens: 6,
        uncachedInputTokens: 3,
        cacheCreationTokens: 1,
        outputTokens: 2,
        reasoningTokens: 1,
      },
    },
  };
}

async function summarize(
  request: UsageAnalyticsInput,
  records: UsageService.AnalyticsScan["records"],
) {
  const window = UsageAnalyticsService.analyticsWindow(request);
  if (!window) throw new Error("Invalid test window");
  expect(window.sinceDay).toBe(window.days[0]);
  const scan = {
    records,
    rates: new Map(),
    priceOverrides: new Map(),
    modelAliases: new Map(),
    providerRateModels: new Map(),
    instanceProviders: new Map(),
  };
  const attribution = await makeAttributionReader()(records, [], []);
  return UsageAnalyticsService.summarize(
    request,
    window,
    scan,
    attribution,
    Date.parse("2026-03-10T08:00:00Z"),
  );
}

it("filters every breakdown except project switching, with local streaks and equal calendar comparisons across DST", async () => {
  const summary = await summarize(
    {
      ...input,
      projectKey: "/workspace/main",
      hiddenProviders: ["grok"],
    },
    [
      ...[1, 2, 3, 4].map((n) =>
        entry("antigravity", "gemini", "old", "2026-03-0" + n + "T12:00:00Z", 99),
      ),
      entry("antigravity", "gemini", "before", "2026-03-08T06:59:59Z", 2),
      entry("antigravity", "gemini", "one", "2026-03-08T07:00:00Z", 4),
      entry("antigravity", "vendor/Claude", "two", "2026-03-09T05:59:59Z", 2),
      entry("antigravity", "gemini", "one", "2026-03-09T06:00:00Z", 2),
      entry("codex", "gpt", "one", "2026-03-10T07:55:00Z", 12, "/workspace/other"),
      entry("grok", "grok", "hidden", "2026-03-10T07:56:00Z", 100),
    ],
  );

  expect(isSummary(summary)).toBe(true);
  expect(summary.projects.map((project) => project.label)).toEqual(["other", "main"]);
  expect(summary.projects[0]?.burningNow).toBe(true);
  expect(summary.projects[1]).toMatchObject({
    costShare: 0.4,
    burningNow: false,
    antigravitySplit: {
      geminiCostUsd: 6,
      geminiTokens: 24,
      claudeGptCostUsd: 2,
      claudeGptTokens: 12,
    },
  });
  expect(summary.insights).toEqual({
    totalCostUsd: 8,
    totalTokens: 36,
    activeDays: 2,
    sessions: 2,
    currentStreakDays: 3,
    longestStreakDays: 4,
    peakDay: { day: "2026-03-08", costUsd: 6, totalTokens: 24 },
    cacheHitPercent: 60,
    cacheSavingsUsd: 0,
    outputTokens: 6,
    cacheCreationTokens: 3,
    cachedInputTokens: 18,
    uncachedInputTokens: 9,
  });
  expect(summary.models[0]).toMatchObject({
    model: "gemini",
    cachedInputTokens: 12,
    uncachedInputTokens: 6,
    cacheCreationTokens: 2,
    outputTokens: 4,
    previousCostUsd: 2,
    previousTotalTokens: 12,
    costDeltaPercent: 200,
    tokensDeltaPercent: 100,
  });
  expect(summary.providerSessions).toEqual([{ provider: "antigravity", sessions: 2 }]);
  expect(summary.models[1]?.costDeltaPercent).toBeNull();
  expect(summary.heatmapDays).toHaveLength(91);
  expect(summary.heatmapDays.at(-1)).toMatchObject({
    day: input.untilDay,
    totalTokens: 0,
    topProjectKey: null,
  });
  expect(summary.heatmapDays.at(-3)).toMatchObject({
    topProjectLabel: "main",
    topProvider: "antigravity",
    topModel: "gemini",
    inputTokens: 20,
    sessions: 2,
  });
  expect(summary.sessions.map((session) => session.sessionId)).toEqual(["one", "two"]);
  expect(summary.antigravitySplit).toEqual({
    gemini: { costUsd: 6, totalTokens: 24, sessions: 1, models: ["gemini"] },
    claudeGpt: { costUsd: 2, totalTokens: 12, sessions: 1, models: ["vendor/Claude"] },
  });
});

it("uses half-open hourly bounds and ranks only the most expensive 25 distinct provider sessions", async () => {
  const summary = await summarize(
    {
      ...input,
      resolution: "hour",
      sinceTime: "2026-03-10T07:00:00Z",
      untilTime: "2026-03-10T08:00:00Z",
      heatmapRange: "53w",
    },
    [
      ...Array.from({ length: 30 }, (_, n) =>
        entry("codex", "gpt", String(n), "2026-03-10T07:00:00Z", n),
      ),
      entry("codex", "second-model", "1", "2026-03-10T07:10:00Z", null),
      entry("claude", "opus", "1", "2026-03-10T07:15:00Z", 30),
      entry("codex", "gpt", "past", "2026-03-10T06:59:59Z", 7),
      entry("codex", "gpt", "future", "2026-03-10T08:00:00Z", 999),
    ],
  );

  expect(summary.heatmapDays).toHaveLength(371);
  expect(summary.insights.sessions).toBe(31);
  expect(summary.providerSessions).toEqual([
    { provider: "codex", sessions: 30 },
    { provider: "claude", sessions: 1 },
  ]);
  expect(summary.sessions).toHaveLength(25);
  expect(summary.sessions[0]?.costUsd).toBe(30);
  expect(summary.sessions.at(-1)?.costUsd).toBe(6);
  expect(summary.models[0]?.previousCostUsd).toBe(7);
  expect(summary.models.find((row) => row.model === "second-model")).toMatchObject({
    unpriced: true,
    totalTokens: 12,
  });
});

function scanLayer(home: string) {
  const sqlite = Sqlite.layerMemory;
  return UsageAnalyticsService.layer.pipe(
    Layer.provide(UsageService.layer.pipe(Layer.provide(sqlite))),
    Layer.provideMerge(ProjectStore.layer.pipe(Layer.provide(sqlite))),
    Layer.provide(CursorUsageAccounts.layer.pipe(Layer.provide(CursorAccountReader.layer))),
    Layer.provide(AntigravityUsage.layer),
    Layer.provide(
      Layer.succeed(MuseUsageHome.MuseUsageHome, { resolve: () => Effect.succeedSome(undefined) }),
    ),
    Layer.provide(ProviderHostLive.layer),
    Layer.provide(CodexUsageHistory.layer.pipe(Layer.provide(Sqlite.layerMemory))),
    Layer.provide(
      BackgroundPolicy.layer.pipe(
        Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
      ),
    ),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerConfig.layerTest(home, NodePath.join(home, "state"))),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
    Layer.provide(Layer.succeed(HostProcess.Hostname, "test-host")),
    Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provide(Layer.succeed(HostProcess.Environment, { HOME: home })),
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            usageAccess: "allowed",
            config: { homePath: home },
          },
        },
        usageModelAliases: { original: "alias" },
        usagePriceOverrides: {
          alias: {
            inputCostPerMillionTokens: 5,
            outputCostPerMillionTokens: 10,
            cacheReadCostPerMillionTokens: 1,
          },
        },
      }),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}))),
        ),
      ),
    ),
  );
}

it.effect(
  "deduplicates real Claude transcripts across files, filters original model ids and applies override rates to aliases",
  () =>
    Effect.gen(function* () {
      const temp = yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "analytics-scan-")),
        ),
        (dir) => Effect.promise(() => dir.remove()),
      );
      const dir = NodePath.join(temp.path, "projects", "repo");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(dir, { recursive: true });
        for (const n of [1, 2]) {
          const line = JSON.stringify({
            type: "assistant",
            timestamp: "2026-03-08T12:00:00Z",
            sessionId: "s",
            cwd: dir,
            message: {
              id: "msg",
              model: "original",
              usage: { input_tokens: 10, output_tokens: n, cache_read_input_tokens: 5 },
            },
          });
          await NodeFSP.writeFile(NodePath.join(dir, n + ".jsonl"), line + "\n");
        }
      });
      yield* Effect.gen(function* () {
        const service = yield* UsageAnalyticsService.UsageAnalyticsService;
        const projectId = ProjectId.make("project-repo");
        const at = "2026-03-01T12:00:00Z";
        yield* (yield* ProjectStore.ProjectStoreV2).apply({
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: at,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          sequence: 1,
          eventId: EventId.make("event-repo"),
          type: "project.created",
          payload: {
            projectId,
            title: "Canonical project",
            workspaceRoot: dir,
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        const summary = yield* service.getSummary({
          ...input,
          modelFilter: { include: [{ model: "original" }] },
        });
        expect(summary.insights.totalTokens).toBe(17);
        expect(summary.projects[0]).toMatchObject({
          label: "Canonical project",
          projectId,
          projectKey: projectId,
        });
        expect(summary.models[0]?.model).toBe("alias");
        expect(summary.insights.totalCostUsd).toBeCloseTo(0.000075, 10);
        expect(summary.insights.cacheSavingsUsd).toBeCloseTo(0.00002, 10);
        const filtered = yield* service.getSummary({
          ...input,
          modelFilter: { include: [{ model: "alias" }] },
        });
        expect(filtered.insights.totalTokens).toBe(0);
        expect(
          yield* Effect.flip(service.getSummary({ ...input, resolution: "hour" })),
        ).toMatchObject({ reason: "invalidWindow" });
      }).pipe(Effect.provide(scanLayer(temp.path)));
    }).pipe(Effect.scoped),
);
