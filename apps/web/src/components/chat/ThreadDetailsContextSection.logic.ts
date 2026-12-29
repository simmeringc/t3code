import type { HandoffEndpoints } from "@t3tools/client-runtime/handoff";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { readSelectedEffortValue } from "@t3tools/client-runtime/state/thread-execution";
import { selectLatestSubagentsByChildThread } from "@t3tools/client-runtime/state/thread-relationships";
import { partitionProjectionSubagents } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ThreadContextSummaryEntry } from "@t3tools/contracts/threadContext";
import {
  formatModelSlugName,
  getProviderOptionCurrentValue,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import { barColor } from "../usage/UsageLimits";
import type { UsageTone } from "./ThreadDetailsUsage";

export interface ContextModelDisplay {
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly effortLabel: string | null;
  readonly providerLabel: string | null;
  readonly driver: ProviderDriverKind | null;
  readonly barColor: string;
}

export interface ContextSubagentTiming {
  readonly status: OrchestrationV2Subagent["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface ContextSubagentItem {
  readonly key: string;
  readonly subagent: OrchestrationV2Subagent;
  readonly childThreadId: ThreadId | null;
  readonly title: string;
  readonly displayStatus: OrchestrationV2Subagent["status"];
  readonly parked: boolean;
  readonly isActive: boolean;
  readonly isFailed: boolean;
  readonly canStop: boolean;
  readonly timing: ContextSubagentTiming;
}

export interface PendingHandoffContextPreview {
  readonly kind: "fresh" | "resume";
  readonly targetProviderLabel: string;
  readonly targetDriver: ProviderDriverKind | null;
  readonly targetBarColor: string;
  readonly previousUsage: ContextWindowSnapshot | null;
}

export interface ThreadCompactionSummary {
  readonly count: number;
  readonly totalCount: number;
  readonly compacting: boolean;
  readonly latestBeforeTokens: number | null;
  readonly latestAfterTokens: number | null;
  readonly latestAt: string | null;
}

const FINISHED_STATUSES = new Set<string>([
  "completed",
  "failed",
  "error",
  "cancelled",
  "interrupted",
  "idle",
]);

export function isFinishedContextAgentStatus(status: string | null | undefined): boolean {
  return FINISHED_STATUSES.has(status ?? "");
}

export interface ContextMeter {
  /** Where the context stops growing: the compaction point, or the model window without one. */
  readonly limitTokens: number | null;
  readonly maxTokens: number | null;
  readonly compactsAt: number | null;
  readonly usedPercentOfLimit: number | null;
  /** Bar positions on the model's full window, or on the compaction point when that is unknown. */
  readonly fill: number | null;
  readonly tick: number | null;
  readonly tone: UsageTone;
}

export function resolveContextMeter(
  usage: Pick<ContextWindowSnapshot, "usedTokens" | "maxTokens" | "autoCompactThreshold"> | null,
): ContextMeter {
  const maxTokens = usage?.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const threshold = usage?.autoCompactThreshold ?? null;
  const compactsAt =
    threshold !== null && threshold > 0 && (maxTokens === null || threshold < maxTokens)
      ? threshold
      : null;
  const limitTokens = compactsAt ?? maxTokens;
  if (usage === null || limitTokens === null) {
    return {
      limitTokens,
      maxTokens,
      compactsAt,
      usedPercentOfLimit: null,
      fill: null,
      tick: null,
      tone: null,
    };
  }
  const percentOf = (total: number) => Math.max(0, Math.min(100, (usage.usedTokens / total) * 100));
  const usedPercentOfLimit = percentOf(limitTokens);
  return {
    limitTokens,
    maxTokens,
    compactsAt,
    usedPercentOfLimit: Math.round(usedPercentOfLimit),
    fill: percentOf(maxTokens ?? limitTokens),
    tick: compactsAt !== null && maxTokens !== null ? (compactsAt / maxTokens) * 100 : null,
    tone: usedPercentOfLimit >= 90 ? "error" : usedPercentOfLimit >= 80 ? "warning" : null,
  };
}

const GENERIC_MODEL_TIERS = new Set([
  "pro",
  "flash",
  "mini",
  "nano",
  "lite",
  "turbo",
  "max",
  "fast",
  "ultra",
  "plus",
  "spark",
]);

export function compactContextModelLabel(label: string): string {
  const trimmed = label.trim();
  const match = /^\d+(?:\.\d+)?\s+([A-Z][a-z]+)$/u.exec(trimmed);
  if (match && !GENERIC_MODEL_TIERS.has(match[1]!.toLowerCase())) {
    return match[1]!;
  }
  return trimmed;
}

export function resolveContextModelDisplay(input: {
  readonly model: string | null | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
  readonly driver?: ProviderDriverKind | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly fallbackLabel: string;
}): ContextModelDisplay {
  const provider =
    (input.providerInstanceId
      ? input.providers.find((entry) => entry.instanceId === input.providerInstanceId)
      : undefined) ??
    (input.driver ? input.providers.find((entry) => entry.driver === input.driver) : undefined);
  const driver = provider?.driver ?? input.driver ?? null;
  const rawModel = input.model?.trim() || input.modelSelection?.model.trim() || null;
  const resolvedSlug =
    provider && rawModel
      ? (resolveSelectableModel(provider.driver, rawModel, provider.models) ?? rawModel)
      : rawModel;
  const catalogModel =
    provider && resolvedSlug
      ? provider.models.find((candidate) => candidate.slug === resolvedSlug)
      : undefined;

  const rawShortLabel =
    (catalogModel
      ? (resolveModelShortName(catalogModel, provider?.driver) ?? catalogModel.name)
      : rawModel
        ? formatModelSlugName(rawModel)
        : null) ?? input.fallbackLabel;
  const shortLabel = compactContextModelLabel(rawShortLabel);
  const fullLabel = catalogModel?.name ?? shortLabel;

  let effortLabel: string | null = null;
  const descriptors = catalogModel?.capabilities?.optionDescriptors ?? [];
  const selection = input.modelSelection ?? undefined;
  const rawEffort = readSelectedEffortValue(selection, descriptors);
  const reasoningDescriptor = descriptors.find(
    (descriptor) => descriptor.type === "select" && descriptor.role === "reasoning",
  );
  if (rawEffort !== null) {
    effortLabel =
      reasoningDescriptor?.type === "select"
        ? (reasoningDescriptor.options.find((option) => option.id === rawEffort)?.label ??
          rawEffort)
        : rawEffort;
  } else if (reasoningDescriptor?.type === "select" && selection) {
    const current = getProviderOptionCurrentValue(reasoningDescriptor, selection);
    if (typeof current === "string") {
      effortLabel =
        reasoningDescriptor.options.find((option) => option.id === current)?.label ?? null;
    }
  }

  return {
    shortLabel,
    fullLabel,
    effortLabel,
    providerLabel: provider?.displayName ?? null,
    driver,
    barColor: driver ? barColor(driver) : "var(--foreground)",
  };
}

export function snapshotFromContextSummary(
  entry: ThreadContextSummaryEntry | undefined,
): ContextWindowSnapshot | null {
  const usage = entry?.contextUsage;
  if (!entry || !usage) return null;
  const maxTokens =
    typeof usage.maxTokens === "number" && Number.isFinite(usage.maxTokens) && usage.maxTokens > 0
      ? usage.maxTokens
      : null;
  const usedTokens = Math.max(0, usage.usedTokens);
  const usedPercentage =
    maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
  return {
    usedTokens,
    totalProcessedTokens: usage.totalProcessedTokens ?? null,
    maxTokens,
    remainingTokens: maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null,
    usedPercentage,
    remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
    inputTokens: usage.inputTokens ?? null,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    reasoningOutputTokens: usage.reasoningOutputTokens ?? null,
    lastUsedTokens: usage.lastUsedTokens ?? null,
    lastInputTokens: usage.lastInputTokens ?? null,
    lastCachedInputTokens: usage.lastCachedInputTokens ?? null,
    lastOutputTokens: usage.lastOutputTokens ?? null,
    lastReasoningOutputTokens: usage.lastReasoningOutputTokens ?? null,
    toolUses: usage.toolUses ?? null,
    durationMs: usage.durationMs ?? null,
    compactsAutomatically: usage.compactsAutomatically ?? null,
    autoCompactThreshold: usage.autoCompactThreshold ?? null,
    cost: usage.cost ?? null,
    updatedAt: entry.updatedAt,
  };
}

export function partitionContextSubagents(
  projection: Pick<ThreadStructure, "subagents" | "runs"> | null | undefined,
): {
  readonly active: ReadonlyArray<ContextSubagentItem>;
  readonly previous: ReadonlyArray<ContextSubagentItem>;
} {
  if (!projection || projection.subagents.length === 0) {
    return { active: [], previous: [] };
  }
  const { eligible } = partitionProjectionSubagents(projection);
  if (eligible.length === 0) {
    return { active: [], previous: [] };
  }

  const latestByChildThread = selectLatestSubagentsByChildThread(eligible);
  const deduped: Array<OrchestrationV2Subagent> = [];
  const seenIds = new Set<string>();
  for (const agent of latestByChildThread.values()) {
    deduped.push(agent);
    seenIds.add(agent.id);
  }
  for (const agent of eligible) {
    if (agent.childThreadId !== null || seenIds.has(agent.id)) continue;
    deduped.push(agent);
    seenIds.add(agent.id);
  }

  const active: Array<ContextSubagentItem> = [];
  const previous: Array<ContextSubagentItem> = [];
  for (const subagent of deduped) {
    const parked = subagent.status === "idle" && subagent.parked === true;
    const displayStatus = parked ? "waiting" : subagent.status;
    const isActive = !isFinishedContextAgentStatus(displayStatus);
    const canStop =
      (subagent.origin === "app_owned" ||
        (subagent.origin === "provider_native" &&
          subagent.driver === "claudeAgent" &&
          subagent.runId != null &&
          subagent.nativeTaskRef?.strength === "strong" &&
          subagent.nativeTaskRef.nativeId !== null &&
          ["pending", "running", "waiting"].includes(subagent.status))) &&
      subagent.startedAt !== null &&
      ["pending", "running", "waiting"].includes(displayStatus);
    const item: ContextSubagentItem = {
      key: subagent.childThreadId ?? subagent.id,
      subagent,
      childThreadId: subagent.childThreadId,
      title: formatSubagentDisplayTitle(subagent.title?.trim() || subagent.id),
      displayStatus,
      parked,
      isActive,
      isFailed: displayStatus === "failed",
      canStop,
      timing: {
        status: displayStatus,
        startedAt: subagent.startedAt ? DateTime.formatIso(subagent.startedAt) : null,
        completedAt: subagent.completedAt ? DateTime.formatIso(subagent.completedAt) : null,
      },
    };
    if (isActive) active.push(item);
    else previous.push(item);
  }

  const byRecent = (left: ContextSubagentItem, right: ContextSubagentItem) =>
    DateTime.toEpochMillis(right.subagent.updatedAt) -
    DateTime.toEpochMillis(left.subagent.updatedAt);

  active.sort(byRecent);
  previous.sort(byRecent);
  return { active, previous };
}

export function resolvePendingHandoffPreview(input: {
  readonly pendingHandoff: HandoffEndpoints | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projection: Pick<ThreadStructure, "providerThreads"> | null | undefined;
}): PendingHandoffContextPreview | null {
  const { pendingHandoff, providers, projection } = input;
  if (!pendingHandoff) return null;
  const targetProvider = providers.find(
    (entry) => entry.instanceId === pendingHandoff.to.instanceId,
  );
  const targetDriver = targetProvider?.driver ?? null;
  const targetProviderLabel = targetProvider?.displayName ?? pendingHandoff.to.instanceId;
  const targetBarColor = targetDriver ? barColor(targetDriver) : "var(--foreground)";

  const previousTargetThread = projection?.providerThreads
    .filter(
      (thread) =>
        thread.providerInstanceId === pendingHandoff.to.instanceId && thread.contextUsage != null,
    )
    .reduce<ThreadStructure["providerThreads"][number] | undefined>(
      (latest, candidate) =>
        latest === undefined ||
        DateTime.toEpochMillis(candidate.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
          ? candidate
          : latest,
      undefined,
    );

  if (previousTargetThread?.contextUsage) {
    const usage = previousTargetThread.contextUsage;
    const maxTokens =
      typeof usage.maxTokens === "number" && usage.maxTokens > 0 ? usage.maxTokens : null;
    const usedTokens = Math.max(0, usage.usedTokens);
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    return {
      kind: "resume",
      targetProviderLabel,
      targetDriver,
      targetBarColor,
      previousUsage: {
        usedTokens,
        totalProcessedTokens: usage.totalProcessedTokens ?? null,
        maxTokens,
        remainingTokens:
          maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null,
        usedPercentage,
        remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
        inputTokens: usage.inputTokens ?? null,
        cachedInputTokens: usage.cachedInputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        reasoningOutputTokens: usage.reasoningOutputTokens ?? null,
        lastUsedTokens: usage.lastUsedTokens ?? null,
        lastInputTokens: usage.lastInputTokens ?? null,
        lastCachedInputTokens: usage.lastCachedInputTokens ?? null,
        lastOutputTokens: usage.lastOutputTokens ?? null,
        lastReasoningOutputTokens: usage.lastReasoningOutputTokens ?? null,
        toolUses: usage.toolUses ?? null,
        durationMs: usage.durationMs ?? null,
        compactsAutomatically: usage.compactsAutomatically ?? null,
        autoCompactThreshold: usage.autoCompactThreshold ?? null,
        cost: usage.cost ?? null,
        updatedAt: DateTime.formatIso(previousTargetThread.updatedAt),
      },
    };
  }

  return {
    kind: "fresh",
    targetProviderLabel,
    targetDriver,
    targetBarColor,
    previousUsage: null,
  };
}

export function summarizeThreadCompactions(
  projection: Pick<ThreadStructure, "thread" | "visibleTurnItems" | "runs"> | null | undefined,
): ThreadCompactionSummary {
  if (!projection || projection.visibleTurnItems.length === 0) {
    return {
      count: 0,
      totalCount: 0,
      compacting: false,
      latestBeforeTokens: null,
      latestAfterTokens: null,
      latestAt: null,
    };
  }
  const activeProviderThreadId = projection.thread.activeProviderThreadId;
  let count = 0;
  let totalCount = 0;
  let runningCompactionRunId: string | null = null;
  let latestBeforeTokens: number | null = null;
  let latestAfterTokens: number | null = null;
  let latestAt: string | null = null;

  for (const { item } of projection.visibleTurnItems) {
    if (item.type !== "compaction") continue;
    const onActiveProviderThread =
      activeProviderThreadId === null ||
      item.providerThreadId == null ||
      item.providerThreadId === activeProviderThreadId;
    if (onActiveProviderThread) {
      runningCompactionRunId = item.status === "running" ? item.runId : null;
    }
    if (item.status !== "completed") continue;
    totalCount += 1;
    if (!onActiveProviderThread) continue;
    count += 1;
    latestBeforeTokens =
      typeof item.beforeTokenCount === "number" && Number.isFinite(item.beforeTokenCount)
        ? item.beforeTokenCount
        : null;
    latestAfterTokens =
      typeof item.afterTokenCount === "number" && Number.isFinite(item.afterTokenCount)
        ? item.afterTokenCount
        : null;
    latestAt = DateTime.formatIso(item.completedAt ?? item.updatedAt);
  }

  return {
    count,
    totalCount,
    // An item left running by a crashed session does not count once its run ended.
    compacting:
      runningCompactionRunId !== null &&
      projection.runs.some(
        (run) => run.id === runningCompactionRunId && !isFinishedContextAgentStatus(run.status),
      ),
    latestBeforeTokens,
    latestAfterTokens,
    latestAt,
  };
}

export function compactionSummaryFromContextSummary(
  entry: ThreadContextSummaryEntry | undefined,
): ThreadCompactionSummary | null {
  if (!entry) return null;
  const count = entry.compactionCount ?? 0;
  return {
    count,
    totalCount: count,
    compacting: entry.compacting === true,
    latestBeforeTokens: entry.latestCompactionBeforeTokens ?? null,
    latestAfterTokens: entry.latestCompactionAfterTokens ?? null,
    latestAt: count > 0 ? entry.updatedAt : null,
  };
}
