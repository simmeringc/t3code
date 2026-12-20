import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  type OrchestrationV2Subagent,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  compactContextModelLabel,
  compactionSummaryFromContextSummary,
  contextBarTone,
  partitionContextSubagents,
  resolveContextModelDisplay,
  resolvePendingHandoffPreview,
  snapshotFromContextSummary,
  summarizeThreadCompactions,
} from "./ThreadDetailsContextSection.logic";

const PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    models: [
      {
        slug: "gemini-4-neon",
        name: "Gemini 4 Neon",
        shortName: "Neon",
        capabilities: {
          optionDescriptors: [
            {
              id: "thinkingLevel",
              label: "Effort",
              type: "select",
              role: "reasoning",
              defaultValue: "high",
              options: [
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
    ],
  } as unknown as ServerProvider,
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    models: [
      {
        slug: "gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        shortName: "GPT-6.3",
      },
    ],
  } as unknown as ServerProvider,
];

function makeSubagent(
  overrides: Partial<Omit<OrchestrationV2Subagent, "id">> & { readonly id: string },
): OrchestrationV2Subagent {
  const { id, ...rest } = overrides;
  const now = DateTime.makeUnsafe("2026-12-17T10:00:00.000Z");
  return {
    id: NodeId.make(id),
    threadId: ThreadId.make("parent-thread"),
    runId: RunId.make("run-1"),
    parentNodeId: NodeId.make("root"),
    origin: "app_owned",
    createdBy: { kind: "assistant" },
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: ThreadId.make(`child-${id}`),
    nativeTaskRef: null,
    prompt: "Inspect code",
    title: rest.title ?? "Reviewer",
    model: "gpt-6.3-astra",
    status: "running",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    promptOmitted: undefined,
    resultOmitted: undefined,
    ...rest,
  } as OrchestrationV2Subagent;
}

describe("ThreadDetailsContextSection.logic", () => {
  it("resolves provider bar color, compact model label, and human effort label", () => {
    const display = resolveContextModelDisplay({
      model: "gemini-4-neon",
      modelSelection: {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
        options: [{ id: "thinkingLevel", value: "xhigh" }],
      },
      providerInstanceId: ProviderInstanceId.make("antigravity"),
      providers: PROVIDERS,
      fallbackLabel: "Context",
    });

    expect(display.shortLabel).toBe("Neon");
    expect(display.fullLabel).toBe("Gemini 4 Neon");
    expect(display.effortLabel).toBe("Extra High");
    expect(display.providerLabel).toBe("Antigravity");
    expect(display.barColor).toBe("#8c7bd1");
  });

  it("strips bare leading version numbers before codenames while preserving generic tiers", () => {
    expect(compactContextModelLabel("4 Neon")).toBe("Neon");
    expect(compactContextModelLabel("4 Carbon")).toBe("Carbon");
    expect(compactContextModelLabel("6.3 Astra")).toBe("Astra");
    expect(compactContextModelLabel("4 Flash")).toBe("4 Flash");
    expect(compactContextModelLabel("Opus 5.5")).toBe("Opus 5.5");
    expect(compactContextModelLabel("Grok 4.7")).toBe("Grok 4.7");
  });

  it("escalates bar tone at 80%, 90%, and approaching auto-compaction", () => {
    expect(contextBarTone(45, 75)).toBeNull();
    expect(contextBarTone(72, 75)).toBe("warning");
    expect(contextBarTone(80, null)).toBe("warning");
    expect(contextBarTone(90, null)).toBe("error");
    expect(contextBarTone(null, null)).toBeNull();
  });

  it("partitions active/waiting/parked subagents from settled previous subagents", () => {
    const running = makeSubagent({
      id: "a",
      status: "running",
      updatedAt: DateTime.makeUnsafe("2026-12-17T10:02:00.000Z"),
    });
    const parked = makeSubagent({
      id: "b",
      status: "idle",
      parked: true,
      updatedAt: DateTime.makeUnsafe("2026-12-17T10:01:00.000Z"),
    });
    const done = makeSubagent({
      id: "c",
      status: "completed",
      updatedAt: DateTime.makeUnsafe("2026-12-17T10:03:00.000Z"),
    });

    const { active, previous } = partitionContextSubagents({
      subagents: [parked, done, running],
      runs: [{ id: RunId.make("run-1"), status: "completed" } as never],
    });

    expect(active.map((item) => [item.subagent.id, item.displayStatus])).toEqual([
      [NodeId.make("a"), "running"],
      [NodeId.make("b"), "waiting"],
    ]);
    expect(previous.map((item) => item.subagent.id)).toEqual([NodeId.make("c")]);
  });

  it("detects resume vs fresh handoff preview from prior provider threads", () => {
    const resume = resolvePendingHandoffPreview({
      pendingHandoff: {
        from: [{ instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" }],
        to: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
      },
      providers: PROVIDERS,
      projection: {
        providerThreads: [
          {
            id: ProviderThreadId.make("pt-codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            contextUsage: { usedTokens: 38_000, maxTokens: 400_000 },
            updatedAt: DateTime.makeUnsafe("2026-12-17T09:50:00.000Z"),
          } as never,
        ],
      },
    });
    expect(resume?.kind).toBe("resume");
    expect(resume?.targetBarColor).toBe("#22d3ee");
    expect(resume?.previousUsage?.usedTokens).toBe(38_000);

    const fresh = resolvePendingHandoffPreview({
      pendingHandoff: {
        from: [{ instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" }],
        to: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
      },
      providers: PROVIDERS,
      projection: { providerThreads: [] },
    });
    expect(fresh?.kind).toBe("fresh");
    expect(fresh?.previousUsage).toBeNull();
  });

  it("converts a server ThreadContextSummaryEntry into a ContextWindowSnapshot", () => {
    const snap = snapshotFromContextSummary({
      threadId: ThreadId.make("child-1"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
      },
      contextUsage: { usedTokens: 50_000, maxTokens: 400_000 },
      updatedAt: "2026-12-17T10:00:00.000Z",
    });
    expect(snap?.usedTokens).toBe(50_000);
    expect(snap?.maxTokens).toBe(400_000);
    expect(snap?.usedPercentage).toBe(12.5);
  });

  it("counts completed compactions on the active provider thread and extracts last before/after tokens", () => {
    const activePt = ProviderThreadId.make("pt-active");
    const retiredPt = ProviderThreadId.make("pt-retired");
    const summary = summarizeThreadCompactions({
      thread: { activeProviderThreadId: activePt } as never,
      visibleTurnItems: [
        {
          item: {
            type: "compaction",
            status: "completed",
            providerThreadId: retiredPt,
            beforeTokenCount: 300_000,
            afterTokenCount: 50_000,
            completedAt: DateTime.makeUnsafe("2026-12-17T09:00:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-17T09:00:00.000Z"),
          },
        },
        {
          item: {
            type: "compaction",
            status: "completed",
            providerThreadId: activePt,
            beforeTokenCount: 700_000,
            afterTokenCount: 120_000,
            completedAt: DateTime.makeUnsafe("2026-12-17T09:30:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-17T09:30:00.000Z"),
          },
        },
        {
          item: {
            type: "compaction",
            status: "running",
            providerThreadId: activePt,
            beforeTokenCount: 820_000,
            afterTokenCount: null,
            completedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-12-17T09:45:00.000Z"),
          },
        },
        {
          item: {
            type: "compaction",
            status: "completed",
            providerThreadId: activePt,
            beforeTokenCount: 850_000,
            afterTokenCount: 140_000,
            completedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
          },
        },
      ] as never,
    });
    expect(summary.count).toBe(2);
    expect(summary.totalCount).toBe(3);
    expect(summary.latestBeforeTokens).toBe(850_000);
    expect(summary.latestAfterTokens).toBe(140_000);
    expect(summary.latestAt).toBe("2026-12-17T10:00:00.000Z");
  });

  it("maps server subthread compaction fields into a ThreadCompactionSummary", () => {
    expect(compactionSummaryFromContextSummary(undefined)).toBeNull();

    expect(
      compactionSummaryFromContextSummary({
        threadId: ThreadId.make("child-1"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
        },
        contextUsage: { usedTokens: 48_000, maxTokens: 400_000 },
        compactionCount: 0,
        updatedAt: "2026-12-17T10:00:00.000Z",
      }),
    ).toEqual({
      count: 0,
      totalCount: 0,
      latestBeforeTokens: null,
      latestAfterTokens: null,
      latestAt: null,
    });

    expect(
      compactionSummaryFromContextSummary({
        threadId: ThreadId.make("child-1"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
        },
        contextUsage: { usedTokens: 48_000, maxTokens: 400_000 },
        compactionCount: 2,
        latestCompactionBeforeTokens: 320_000,
        latestCompactionAfterTokens: 48_000,
        updatedAt: "2026-12-17T10:00:00.000Z",
      }),
    ).toEqual({
      count: 2,
      totalCount: 2,
      latestBeforeTokens: 320_000,
      latestAfterTokens: 48_000,
      latestAt: "2026-12-17T10:00:00.000Z",
    });
  });
});
