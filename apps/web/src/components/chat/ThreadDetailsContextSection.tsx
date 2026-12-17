import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  THREAD_CONTEXT_SUMMARY_MAX_IDS,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadContextSummaryEntry,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, ChevronDownIcon } from "lucide-react";
import { use, useEffect, useState, type ReactNode } from "react";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { usePrivacyMask } from "../../hooks/usePrivacyMask";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { openSideThread } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadProjection } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { threadContextSummariesEnvironment } from "../../state/threadContextSummaries";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { HiddenThreadContext } from "./backgroundThread";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import {
  contextBarTone,
  partitionContextSubagents,
  resolveContextModelDisplay,
  resolvePendingHandoffPreview,
  snapshotFromContextSummary,
  type ContextModelDisplay,
  type ContextSubagentItem,
  type PendingHandoffContextPreview,
} from "./ThreadDetailsContextSection.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import type { ThreadDetailsUsageInput, UsageTone } from "./ThreadDetailsUsage";

const ACTIVE_SUBAGENT_CONTEXT_POLL_MS = 4_000;

function statusDotClass(status: OrchestrationV2Subagent["status"], isActive: boolean): string {
  if (status === "failed") return "bg-error";
  if (status === "waiting") return "bg-warning";
  if (isActive) return "bg-working";
  return "bg-muted-foreground/45";
}

function formatFraction(
  usage: ContextWindowSnapshot | null,
  locale: string | undefined,
  emptyLabel: string,
): string {
  if (!usage) return emptyLabel;
  const used = formatContextWindowTokens(usage.usedTokens, locale);
  if (usage.maxTokens != null && usage.maxTokens > 0) {
    return `${used} / ${formatContextWindowTokens(usage.maxTokens, locale)}`;
  }
  return used;
}

function useActiveSubagentContextPolling(enabled: boolean, refresh: () => void) {
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the owner's timer on hide, disconnect or when active subagents finish
  useEffect(() => {
    if (!enabled) return;
    const timer = view.setInterval(refresh, ACTIVE_SUBAGENT_CONTEXT_POLL_MS);
    return () => view.clearInterval(timer);
  }, [enabled, refresh, view]);
}

function ContextTooltipBreakdown({
  usage,
  modelDisplay,
  header,
  subtitle,
  handoffPreview,
  freshSessionPending,
  footerHint,
}: {
  readonly usage: ContextWindowSnapshot | null;
  readonly modelDisplay: ContextModelDisplay;
  readonly header?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly handoffPreview?: PendingHandoffContextPreview | null;
  readonly freshSessionPending?: boolean;
  readonly footerHint?: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const maxTokens =
    usage && usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const usedPercent =
    usage && maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const usedTokens = usage ? formatContextWindowTokens(usage.usedTokens, locale) : null;
  const inputTokens = usage?.inputTokens ?? null;
  const cachedInputTokens = usage?.cachedInputTokens ?? null;
  const outputTokens = usage?.outputTokens ?? null;
  const threshold = usage?.autoCompactThreshold ?? null;
  const modelMeta = [
    modelDisplay.fullLabel,
    modelDisplay.effortLabel,
    modelDisplay.providerLabel ? `(${modelDisplay.providerLabel})` : null,
  ]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");

  return (
    <div className="flex flex-col gap-0.5 tabular-nums">
      {header ? <span className="font-medium text-foreground">{header}</span> : null}
      <span className={header ? "text-muted-foreground" : "font-medium text-foreground"}>
        {modelMeta}
      </span>
      {subtitle ? <span className="text-muted-foreground">{subtitle}</span> : null}
      {usage ? (
        <>
          <span className="text-foreground">
            {usedPercent !== null
              ? gt`Context: ${{ used: usedPercent }}% used`
              : gt`Context: ${{ usedTokens: usedTokens ?? "" }} tokens used`}
          </span>
          {maxTokens !== null ? (
            <span className="text-muted-foreground">
              {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
            </span>
          ) : null}
          {inputTokens !== null ? (
            <span className="text-muted-foreground">
              {cachedInputTokens !== null && cachedInputTokens > 0
                ? gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}, ${{ cached: cachedInputTokens.toLocaleString(locale) }} cached`
                : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}`}
            </span>
          ) : null}
          {outputTokens !== null ? (
            <span className="text-muted-foreground">
              {gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }}`}
            </span>
          ) : null}
          {threshold !== null && threshold > 0 ? (
            <span className="text-muted-foreground">
              {formatContextWindowCompactionMessage(threshold, m, locale)}
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-muted-foreground">{gt`Waiting for context usage…`}</span>
      )}
      {handoffPreview ? (
        <span className="mt-0.5 border-t border-border/60 pt-1 text-foreground">
          {handoffPreview.kind === "resume" && handoffPreview.previousUsage
            ? gt`Next message resumes ${{ provider: handoffPreview.targetProviderLabel }} (was ${{ fraction: formatFraction(handoffPreview.previousUsage, locale, "-") }} + new turns)`
            : gt`Next message hands off to ${{ provider: handoffPreview.targetProviderLabel }} (fresh context)`}
        </span>
      ) : null}
      {freshSessionPending ? (
        <span className="mt-0.5 border-t border-border/60 pt-1 text-foreground">
          {gt`Next message starts a fresh context window`}
        </span>
      ) : null}
      {footerHint ? <span className="text-muted-foreground">{footerHint}</span> : null}
    </div>
  );
}

function ContextMeterRow({
  label,
  barColor,
  usage,
  striped = false,
  dimmed = false,
  indent = false,
  statusDot,
  tooltip,
  interactiveProps,
}: {
  readonly label: string;
  readonly barColor: string;
  readonly usage: ContextWindowSnapshot | null;
  readonly striped?: boolean;
  readonly dimmed?: boolean;
  readonly indent?: boolean;
  readonly statusDot?: string | null;
  readonly tooltip: ReactNode;
  readonly interactiveProps?: Record<string, unknown> | undefined;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const maxTokens =
    usage && usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const fill =
    usage && maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage?.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const tone: UsageTone = contextBarTone(fill, tick);
  const value = formatFraction(usage, locale, "-");
  const ariaValue =
    fill !== null
      ? gt`${{ used: fill }}% used, ${{ value }}`
      : usage !== null
        ? gt`${{ value }} tokens used`
        : gt`Waiting for context usage`;
  const isInteractive = interactiveProps !== undefined;
  const rowClassName = cn(
    "col-span-3 grid h-6 grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
    isInteractive
      ? "group cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
      : "cursor-default",
  );

  const fillColorStyle = tone === null ? { color: barColor } : undefined;
  const fillToneClass =
    tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : undefined;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          isInteractive ? (
            <button
              type="button"
              aria-label={gt`${{ label }}: ${{ value: ariaValue }}`}
              className={rowClassName}
              {...interactiveProps}
            />
          ) : (
            <div
              tabIndex={0}
              aria-label={gt`${{ label }}: ${{ value: ariaValue }}`}
              className={rowClassName}
            />
          )
        }
      >
        <span
          className={cn(
            "flex min-w-0 max-w-28 items-center gap-1.5",
            indent && "ps-1.5",
            dimmed
              ? "text-muted-foreground/80 group-hover:text-foreground"
              : indent
                ? "text-muted-foreground group-hover:text-foreground"
                : "text-foreground/85 group-hover:text-foreground",
          )}
        >
          {statusDot ? (
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", statusDot)} />
          ) : null}
          <span className="truncate">{label}</span>
        </span>
        <span className="relative block h-[3px] w-full min-w-8 rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20 forced-colors:outline">
          {fill !== null && fill > 0 ? (
            <span
              aria-hidden
              className={cn(
                "absolute inset-y-0 start-0 rounded-full forced-colors:bg-[Highlight]",
                !striped && "bg-current",
                fillToneClass,
                striped ? "opacity-65" : dimmed ? "opacity-65" : "opacity-100",
              )}
              style={{
                ...fillColorStyle,
                width: `max(${fill}%, 6px)`,
                ...(striped
                  ? {
                      backgroundImage:
                        "repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 50%)",
                      backgroundSize: "7px 7px",
                    }
                  : {}),
              }}
            />
          ) : null}
          {tick !== null ? (
            <span
              aria-hidden
              className="pointer-events-none absolute -top-[3px] h-[9px] w-[1.5px] -translate-x-1/2 rounded-full bg-foreground ring-1 ring-background"
              style={{ insetInlineStart: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
            />
          ) : null}
        </span>
        <span
          className={cn(
            "text-end font-medium whitespace-nowrap tabular-nums",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : usage === null || dimmed
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ThreadDetailsContextSection({
  environmentId,
  threadId,
  usage,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly usage: ThreadDetailsUsageInput;
}) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useDocumentVisible();
  const ref = scopeThreadRef(environmentId, threadId);
  const threadScopeKey = scopedThreadKey(ref);
  const projection = useQuietThreadProjection(ref)?.projection ?? null;
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const canReadSummaries = useAtomValue(
    threadContextSummariesEnvironment.canReadAtom(environmentId),
  );
  const [expandedPreviousKey, setExpandedPreviousKey] = useState<string | null>(null);
  const previousExpanded = expandedPreviousKey === threadScopeKey;

  const { active: activeSubagents, previous: previousSubagents } =
    partitionContextSubagents(projection);

  const activeChildIds = activeSubagents
    .map((item) => item.childThreadId)
    .filter((id): id is ThreadId => id !== null);
  const previousChildIds = previousSubagents
    .map((item) => item.childThreadId)
    .filter((id): id is ThreadId => id !== null);
  const requestedChildIds = Array.from(
    new Set([...activeChildIds, ...(previousExpanded ? previousChildIds : [])]),
  ).slice(0, THREAD_CONTEXT_SUMMARY_MAX_IDS);

  const summaryAtom =
    requestedChildIds.length > 0 && canReadSummaries && connected && !hiddenThread
      ? threadContextSummariesEnvironment.summaries({
          environmentId,
          input: { threadIds: requestedChildIds },
        })
      : null;
  const summariesQuery = useEnvironmentQuery(summaryAtom);
  const summaryByThreadId = new Map<ThreadId, ThreadContextSummaryEntry>(
    (summariesQuery.data?.entries ?? []).map((entry) => [entry.threadId, entry]),
  );

  const refreshSummaries = useStableCallback(() => {
    if (summaryAtom !== null) appAtomRegistry.refresh(summaryAtom);
  });
  useActiveSubagentContextPolling(
    activeChildIds.length > 0 && canReadSummaries && connected && !hiddenThread && documentVisible,
    refreshSummaries,
  );

  const providers = usage.providers ?? [];
  const pendingHandoff = usage.pendingHandoff ?? null;
  const freshSessionPending = usage.freshSessionPending === true;
  const handoffPreview = resolvePendingHandoffPreview({
    pendingHandoff,
    providers,
    projection,
  });

  // While a provider handoff is pending (before Send), the displayed context window still belongs
  // to the outgoing provider rather than the composer's newly chosen target provider.
  const outgoingSelection = pendingHandoff?.from[0] ?? null;
  const mainProviderInstanceId =
    outgoingSelection?.instanceId ??
    usage.providerInstanceId ??
    projection?.thread.modelSelection.instanceId ??
    null;
  const mainModel =
    outgoingSelection?.model ?? usage.model ?? projection?.thread.modelSelection.model ?? null;
  const mainModelSelection =
    outgoingSelection !== null
      ? projection?.thread.modelSelection.instanceId === outgoingSelection.instanceId
        ? projection.thread.modelSelection
        : undefined
      : (usage.modelSelection ?? projection?.thread.modelSelection ?? undefined);
  const mainModelDisplay = resolveContextModelDisplay({
    model: mainModel,
    modelSelection: mainModelSelection,
    providerInstanceId: mainProviderInstanceId,
    providers,
    fallbackLabel: gt({ context: "context window row label" })`Context`,
  });

  const hasSubagents = activeSubagents.length > 0 || previousSubagents.length > 0;
  const hasMainContext = usage.contextWindow !== null;
  const isMidHandoffOrFresh =
    !hasMainContext &&
    projection !== null &&
    projection.runs.some((run) => run.status !== "rolled_back" && run.startedAt !== null);

  if (!hasMainContext && !hasSubagents && !isMidHandoffOrFresh) {
    return null;
  }

  const runningCount = activeSubagents.filter(
    (item) => item.displayStatus === "running" || item.displayStatus === "pending",
  ).length;
  const previousFailedCount = previousSubagents.filter((item) => item.isFailed).length;

  const openChildThread = (childThreadId: ThreadId, intent: SideThreadOpenIntent) => {
    openSideThread({
      threadRef: scopeThreadRef(environmentId, childThreadId),
      panelRef: ref,
      intent,
      navigate: (threadRef) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }),
    });
  };

  const renderSubagentRow = (item: ContextSubagentItem, dimmed: boolean) => {
    const summary = item.childThreadId ? summaryByThreadId.get(item.childThreadId) : undefined;
    const subagentUsage = snapshotFromContextSummary(summary);
    const subagentProviderInstanceId =
      summary?.providerInstanceId ?? item.subagent.providerInstanceId;
    const subagentModelSelection =
      summary?.modelSelection ?? item.subagent.modelSelection ?? undefined;
    const subagentModel =
      item.subagent.executedModel ??
      summary?.modelSelection.model ??
      item.subagent.model ??
      subagentModelSelection?.model ??
      null;
    const subagentModelDisplay = resolveContextModelDisplay({
      model: subagentModel,
      modelSelection: subagentModelSelection,
      providerInstanceId: subagentProviderInstanceId,
      driver: item.subagent.driver,
      providers,
      fallbackLabel: gt`Agent`,
    });
    const maskedTitle = item.childThreadId
      ? mask.thread(item.title, threadKey(scopeThreadRef(environmentId, item.childThreadId)))
      : item.title;
    const originLabel = item.subagent.origin === "app_owned" ? gt`Delegated` : gt`Subagent`;
    const statusText = `${originLabel} · ${item.displayStatus}`;
    const childId = item.childThreadId;
    const interactiveProps = childId
      ? trigger((intent) => openChildThread(childId, intent))
      : undefined;

    return (
      <ContextMeterRow
        key={item.key}
        label={subagentModelDisplay.shortLabel}
        barColor={subagentModelDisplay.barColor}
        usage={subagentUsage}
        dimmed={dimmed}
        indent
        statusDot={statusDotClass(item.displayStatus, item.isActive)}
        interactiveProps={interactiveProps}
        tooltip={
          <ContextTooltipBreakdown
            usage={subagentUsage}
            modelDisplay={subagentModelDisplay}
            header={maskedTitle}
            subtitle={statusText}
            footerHint={childId ? gt`Click to open` : null}
          />
        }
      />
    );
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={
        runningCount > 0
          ? gt`Context · ${{ runningCount }} running`
          : gt({ context: "thread details section: thread and subagent context windows" })`Context`
      }
      showHeading
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[minmax(0,auto)_minmax(2.25rem,1fr)_auto] gap-x-2.5 text-xs">
        <ContextMeterRow
          label={mainModelDisplay.shortLabel}
          barColor={mainModelDisplay.barColor}
          usage={usage.contextWindow}
          striped={pendingHandoff !== null || freshSessionPending}
          tooltip={
            <ContextTooltipBreakdown
              usage={usage.contextWindow}
              modelDisplay={mainModelDisplay}
              handoffPreview={handoffPreview}
              freshSessionPending={freshSessionPending}
            />
          }
        />
        {activeSubagents.map((item) => renderSubagentRow(item, false))}
      </div>
      {previousSubagents.length > 0 ? (
        <div className="mt-0.5">
          <ThreadDetailsControl
            aria-expanded={previousExpanded}
            onClick={() => setExpandedPreviousKey(previousExpanded ? null : threadScopeKey)}
          >
            <BotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
              {gt`Previous agents`}
            </span>
            {previousFailedCount > 0 ? (
              <SectionHeaderStatus>
                <T>
                  <Var>{previousFailedCount}</Var> failed
                </T>
              </SectionHeaderStatus>
            ) : null}
            {previousExpanded ? null : (
              <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                {previousSubagents.length}
              </span>
            )}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                "transition-transform",
                !previousExpanded && "-rotate-90",
              )}
            />
          </ThreadDetailsControl>
          {previousExpanded ? (
            <div className="grid grid-cols-[minmax(0,auto)_minmax(2.25rem,1fr)_auto] gap-x-2.5 text-xs">
              {previousSubagents.map((item) => renderSubagentRow(item, true))}
            </div>
          ) : null}
        </div>
      ) : null}
    </ThreadDetailsSection>
  );
}
