import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  collectAllProviderLimitPools,
  forecastLimitPools,
  sortAntigravityLimitWindows,
} from "./ThreadDetailsAllProvidersUsage.logic";

const checkedAt = "2026-05-01T12:00:00Z";
const now = Date.parse(checkedAt);
const session = {
  id: "gemini-5h",
  kind: "session",
  label: "5h",
  usedPercent: 40,
  resetsAt: "2026-05-01T15:00:00Z",
} as const;
const weekly = {
  id: "gemini-weekly",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 35,
  resetsAt: "2026-05-07T12:00:00Z",
} as const;
const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("primary"),
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt,
    windows: [
      session,
      weekly,
      { id: "3p-5h", kind: "session", label: "5h", usedPercent: 0 },
      { ...weekly, id: "3p-weekly", usedPercent: 5 },
    ],
  },
};
const input = {
  environmentId: EnvironmentId.make("local"),
  providers: [provider],
  sources: [],
  providerInstanceId: provider.instanceId,
  model: "gpt-5",
};

describe("all-provider pools", () => {
  it("retains prepaid balances without inventing an active hours target", () => {
    const creditBalance = { usedUsd: 0.75, remainingUsd: 9.25, limitUsd: 10 };
    const pools = collectAllProviderLimitPools(
      {
        ...input,
        providers: [
          {
            ...provider,
            driver: ProviderDriverKind.make("opencode"),
            usageLimits: {
              checkedAt,
              windows: [
                {
                  id: "openrouter_credits",
                  label: "OpenRouter credits",
                  kind: "other",
                  usedPercent: 7.5,
                  creditBalance,
                },
              ],
            },
          },
        ],
      },
      now,
    );
    const [row] = forecastLimitPools(pools, now, new Map(), "UTC");
    expect(row?.primary.window.creditBalance).toEqual(creditBalance);
    expect(row?.primary.forecast).toMatchObject({ status: "insufficient", elapsedPercent: null });
  });
  it("keeps one row per provider by default with Weekly primary and 5h plus submodels expandable on click", () => {
    const codex: ServerProvider = {
      ...provider,
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt,
        windows: [
          { id: "primary", kind: "session", label: "Session", usedPercent: 45 },
          { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 10 },
        ],
      },
    };
    const grok: ServerProvider = {
      ...provider,
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      displayName: "Grok Build",
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "totalPercentUsed",
            kind: "monthly",
            label: "Overall",
            usedPercent: 9,
            resetsAt: weekly.resetsAt,
          },
          {
            id: "autoPercentUsed",
            kind: "monthly",
            label: "Cursor Models",
            usedPercent: 9,
            resetsAt: weekly.resetsAt,
          },
        ],
      },
    };
    const claude: ServerProvider = {
      ...provider,
      instanceId: ProviderInstanceId.make("claude"),
      driver: ProviderDriverKind.make("claudeAgent"),
      usageLimits: {
        checkedAt,
        windows: [
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 10 },
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 20 },
          { id: "seven_day_sonnet", kind: "weekly", label: "Sonnet", usedPercent: 55 },
        ],
      },
    };
    const pools = collectAllProviderLimitPools(
      { ...input, providers: [grok, codex, provider, claude] },
      now,
    );
    expect(pools.map((pool) => pool.label)).toEqual(["AGY", "Claude", "Codex", "Grok"]);
    expect(pools[0]?.windows.map((window) => window.id).toSorted()).toEqual([
      "3p-5h",
      "3p-weekly",
      "gemini-5h",
      "gemini-weekly",
    ]);
    expect(pools[1]?.windows.map((window) => window.id)).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_sonnet",
    ]);
    expect(pools[3]?.windows.map((window) => window.id)).toEqual(["autoPercentUsed"]);

    const forecasted = forecastLimitPools(pools, now, new Map(), "UTC");
    const agyRow = forecasted.find((row) => row.label === "AGY")!;
    const claudeRow = forecasted.find((row) => row.label === "Claude")!;
    const codexRow = forecasted.find((row) => row.label === "Codex")!;
    expect(agyRow.primary.window.id).toBe("gemini-weekly");
    expect(agyRow.expandedWindows.map((row) => row.window.id)).toEqual([
      "gemini-5h",
      "3p-weekly",
      "3p-5h",
    ]);
    expect(claudeRow.primary.window.id).toBe("seven_day");
    expect(claudeRow.expandedWindows.map((row) => row.window.id)).toEqual([
      "five_hour",
      "seven_day_sonnet",
    ]);
    expect(codexRow.primary.window.id).toBe("secondary");
    expect(codexRow.expandedWindows.map((row) => row.window.id)).toEqual(["primary"]);
  });

  it("splits Antigravity families with Gemini first when showSubPools is enabled", () => {
    const pools = collectAllProviderLimitPools({ ...input, showSubPools: true }, now);
    expect(pools.map((pool) => pool.label)).toEqual(["AGY · Gemini", "AGY · Claude & GPT"]);
    const claude = pools.find((pool) => pool.label === "AGY · Claude & GPT")!;
    const gemini = pools.find((pool) => pool.label === "AGY · Gemini")!;
    expect(gemini.active).toBe(false);
    expect(claude.active).toBe(true);
    expect(claude.windows.map((window) => window.id).sort()).toEqual(["3p-5h", "3p-weekly"]);
    const [row] = forecastLimitPools([gemini], now, new Map(), "UTC");
    expect(row?.tightest.window.id).toBe("gemini-weekly");
    expect(row?.tightest.runsOutAt).toBeLessThan(Date.parse(weekly.resetsAt));
    const sessionKey = gemini.windows.find((window) => window.id === session.id)!.sampleKey;
    const recent = new Map([
      [
        sessionKey,
        [
          { atMs: now - 20 * 60_000, usedPercent: 20 },
          { atMs: now, usedPercent: 40 },
        ],
      ],
    ]);
    const [burning] = forecastLimitPools([gemini], now, recent, "UTC");
    expect(burning?.tightest.window.id).toBe(session.id);
    expect(burning?.tightest.runsOutAt).toBe(now + 60 * 60_000);
    const changed = collectAllProviderLimitPools(
      { ...input, model: "gemini-pro", showSubPools: true },
      now,
    );
    expect(changed.filter((pool) => pool.active).map((pool) => pool.label)).toEqual([
      "AGY · Gemini",
    ]);
  });

  it("isolates eligible instances, environments and successive resets", () => {
    const codex = {
      ...provider,
      driver: ProviderDriverKind.make("codex"),
      usageLimits: { checkedAt, windows: [session] },
    };
    const providers: ServerProvider[] = [
      codex,
      { ...codex, instanceId: ProviderInstanceId.make("second") },
      { ...codex, enabled: false },
      { ...codex, installed: false },
      { ...codex, availability: "unavailable" },
      { ...codex, auth: { status: "unauthenticated" } },
    ];
    const pools = collectAllProviderLimitPools({ ...input, providers }, now);
    expect(pools.map((pool) => pool.active)).toEqual([true, false]);
    const remote = collectAllProviderLimitPools(
      { ...input, providers: [codex], environmentId: EnvironmentId.make("remote") },
      now,
    );
    const reset = collectAllProviderLimitPools(
      {
        ...input,
        providers: [
          {
            ...codex,
            usageLimits: { checkedAt, windows: [{ ...session, resetsAt: "2026-05-01T20:00:00Z" }] },
          },
        ],
      },
      now,
    );
    expect(
      new Set([...pools, ...remote, ...reset].map((pool) => pool.windows[0]?.sampleKey)).size,
    ).toBe(4);
    const jittered = collectAllProviderLimitPools(
      {
        ...input,
        providers: [
          {
            ...codex,
            usageLimits: {
              checkedAt,
              windows: [{ ...session, resetsAt: "2026-05-01T15:00:01.420Z" }],
            },
          },
        ],
      },
      now,
    );
    expect(jittered[0]?.windows[0]?.sampleKey).toBe(pools[0]?.windows[0]?.sampleKey);
    expect(jittered[0]?.windows[0]?.windowKey).toBe(pools[0]?.windows[0]?.windowKey);
    expect(reset[0]?.windows[0]?.windowKey).toBe(pools[0]?.windows[0]?.windowKey);
  });

  it("prioritizes red ceilings over amber projections and resolves Antigravity model aliases", () => {
    const aliasedProvider: ServerProvider = {
      ...provider,
      models: [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          aliases: ["antigravity-default"],
          isCustom: false,
          capabilities: null,
        },
      ],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "5h",
            usedPercent: 92,
            resetsAt: "2026-05-01T12:10:00Z",
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 15,
            resetsAt: "2026-05-08T11:00:00Z",
          },
          { id: "3p-weekly", kind: "weekly", label: "Weekly", usedPercent: 5 },
        ],
      },
    };
    const pools = collectAllProviderLimitPools(
      { ...input, providers: [aliasedProvider], model: "antigravity-default", showSubPools: true },
      now,
    );
    expect(pools.find((pool) => pool.label === "AGY · Claude & GPT")?.active).toBe(true);
    expect(pools.find((pool) => pool.label === "AGY · Gemini")?.active).toBe(false);
    const [gemini] = forecastLimitPools(
      pools.filter((pool) => pool.label === "AGY · Gemini"),
      now,
      new Map(),
      "UTC",
    );
    expect(gemini?.tightest.window.id).toBe("gemini-5h");
    expect(gemini?.tightest.forecast.tone).toBe("red");
  });

  it("orders Antigravity Gemini session and weekly windows ahead of Claude & GPT", () => {
    const ordered = sortAntigravityLimitWindows([
      { id: "3p-weekly", kind: "weekly", label: "Weekly" },
      { id: "3p-5h", kind: "session", label: "5h" },
      { id: "gemini-weekly", kind: "weekly", label: "Weekly" },
      { id: "gemini-5h", kind: "session", label: "5h" },
    ]);
    expect(ordered.map((window) => window.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
      "3p-5h",
      "3p-weekly",
    ]);
  });
});
