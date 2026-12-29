import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { canDetachThreadProviderSession } from "@t3tools/client-runtime/state/thread-workflows";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import {
  THREAD_CONTEXT_SUMMARY_MAX_IDS,
  type ThreadContextSummaryEntry,
} from "@t3tools/contracts/threadContext";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SquareIcon,
  UnplugIcon,
} from "lucide-react";
import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { openSideThread } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadProjection } from "../../state/entities";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { threadContextSummariesEnvironment } from "../../state/threadContextSummaries";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentElapsed } from "./AgentElapsed";
import { HiddenThreadContext } from "./backgroundThread";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  compactionSummaryFromContextSummary,
  partitionContextSubagents,
  resolveContextMeter,
  resolveContextModelDisplay,
  resolvePendingHandoffPreview,
  snapshotFromContextSummary,
  summarizeThreadCompactions,
  type ContextModelDisplay,
  type ContextSubagentItem,
  type PendingHandoffContextPreview,
  type ThreadCompactionSummary,
} from "./ThreadDetailsContextSection.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import type { ThreadDetailsUsageInput, UsageTone } from "./ThreadDetailsUsage";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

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
  const { limitTokens } = resolveContextMeter(usage);
  return limitTokens === null
    ? used
    : `${used} / ${formatContextWindowTokens(limitTokens, locale)}`;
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

function CompactionCountBadge({ count }: { readonly count: number }) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-semibold tabular-nums text-error-foreground"
    >
      <RotateCcwIcon className="size-2.5 shrink-0" />
      {count}
    </span>
  );
}

function ContextTooltipBreakdown({
  usage,
  modelDisplay,
  header,
  subtitle,
  elapsed,
  compactions,
  handoffPreview,
  freshSessionPending,
  footerHint,
}: {
  readonly usage: ContextWindowSnapshot | null;
  readonly modelDisplay: ContextModelDisplay;
  readonly header?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly elapsed?: ReactNode;
  readonly compactions?: ThreadCompactionSummary | null;
  readonly handoffPreview?: PendingHandoffContextPreview | null;
  readonly freshSessionPending?: boolean;
  readonly footerHint?: string | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { limitTokens, maxTokens, compactsAt, usedPercentOfLimit } = resolveContextMeter(usage);
  const usedTokens = usage ? formatContextWindowTokens(usage.usedTokens, locale) : null;
  const inputTokens = usage?.inputTokens ?? null;
  const cachedInputTokens = usage?.cachedInputTokens ?? null;
  const cacheHitPercent =
    inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null && cachedInputTokens > 0
      ? Math.round(Math.min(100, (cachedInputTokens / inputTokens) * 100))
      : null;
  const outputTokens = usage?.outputTokens ?? null;
  const reasoningOutputTokens = usage?.reasoningOutputTokens ?? null;
  const totalProcessedTokens = usage?.totalProcessedTokens ?? null;
  const tokensUntilCompact = usage && compactsAt !== null ? compactsAt - usage.usedTokens : null;
  const canRaiseLimit =
    modelDisplay.driver === "claudeAgent" &&
    compactsAt !== null &&
    maxTokens !== null &&
    compactsAt < maxTokens * 0.9;
  const modelTitle = [modelDisplay.fullLabel, modelDisplay.effortLabel]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");
  const modelMeta = modelDisplay.providerLabel
    ? `${modelTitle} (${modelDisplay.providerLabel})`
    : modelTitle;

  return (
    <div className="flex flex-col gap-0.5 tabular-nums">
      {header ? <span className="font-medium text-foreground">{header}</span> : null}
      <span className={header ? "text-muted-foreground" : "font-medium text-foreground"}>
        {modelMeta}
      </span>
      {subtitle || elapsed ? (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          {subtitle}
          {subtitle && elapsed ? <span aria-hidden>·</span> : null}
          {elapsed}
        </span>
      ) : null}
      <div
        className={
          header
            ? "mt-1 flex flex-col gap-0.5 border-t border-border/60 pt-1"
            : "flex flex-col gap-0.5"
        }
      >
        {usage ? (
          <>
            <span className="text-foreground">
              {usedPercentOfLimit !== null
                ? gt`Context: ${{ used: usedPercentOfLimit }}% used`
                : gt`Context: ${{ usedTokens: usedTokens ?? "" }} tokens used`}
            </span>
            {limitTokens !== null ? (
              <span className="text-muted-foreground">
                {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: limitTokens.toLocaleString(locale) }} tokens`}
              </span>
            ) : null}
            {compactsAt !== null ? (
              <span className="text-muted-foreground">
                {tokensUntilCompact !== null && tokensUntilCompact > 0
                  ? gt`Compacts at about ${{ limit: formatContextWindowTokens(compactsAt, locale) }} (${{ left: formatContextWindowTokens(tokensUntilCompact, locale) }} left)`
                  : gt`Compacts at about ${{ limit: formatContextWindowTokens(compactsAt, locale) }}`}
              </span>
            ) : null}
            {compactsAt !== null && maxTokens !== null ? (
              <span className="text-muted-foreground">
                {canRaiseLimit
                  ? gt`Model max: ${{ max: formatContextWindowTokens(maxTokens, locale) }} (raise with /autocompact)`
                  : gt`Model max: ${{ max: formatContextWindowTokens(maxTokens, locale) }}`}
              </span>
            ) : null}
            {inputTokens !== null ? (
              <span className="text-muted-foreground">
                {cachedInputTokens !== null && cachedInputTokens > 0
                  ? cacheHitPercent !== null
                    ? gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }} (${{ percent: cacheHitPercent }}% cached)`
                    : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}, ${{ cached: cachedInputTokens.toLocaleString(locale) }} cached`
                  : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}`}
              </span>
            ) : null}
            {outputTokens !== null ? (
              <span className="text-muted-foreground">
                {reasoningOutputTokens !== null && reasoningOutputTokens > 0
                  ? gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }} (${{ reasoning: reasoningOutputTokens.toLocaleString(locale) }} reasoning)`
                  : gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }}`}
              </span>
            ) : null}
            {totalProcessedTokens !== null && totalProcessedTokens > usage.usedTokens ? (
              <span className="text-muted-foreground">
                {gt`Total processed: ${{ tokens: formatContextWindowTokens(totalProcessedTokens, locale) }}`}
              </span>
            ) : null}
          </>
        ) : (
          <span className="text-muted-foreground">{gt`Waiting for context usage…`}</span>
        )}
      </div>
      {compactions ? (
        <span
          className={cn(
            "mt-0.5 border-t border-border/60 pt-1",
            compactions.count > 0 ? "font-medium text-error-foreground" : "text-muted-foreground",
          )}
        >
          {compactions.count === 0
            ? gt`Compactions: 0`
            : compactions.latestBeforeTokens !== null && compactions.latestAfterTokens !== null
              ? compactions.count === 1
                ? gt`Compacted once (${{ before: formatContextWindowTokens(compactions.latestBeforeTokens, locale) }} -> ${{ after: formatContextWindowTokens(compactions.latestAfterTokens, locale) }})`
                : gt`Compacted ${{ count: compactions.count }} times (last: ${{ before: formatContextWindowTokens(compactions.latestBeforeTokens, locale) }} -> ${{ after: formatContextWindowTokens(compactions.latestAfterTokens, locale) }})`
              : compactions.count === 1
                ? gt`Compacted once`
                : gt`Compacted ${{ count: compactions.count }} times`}
        </span>
      ) : null}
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

function ContextBarTrack({
  fill,
  tick,
  tone,
  barColor,
  striped = false,
  dimmed = false,
}: {
  readonly fill: number | null;
  readonly tick: number | null;
  readonly tone: UsageTone;
  readonly barColor: string;
  readonly striped?: boolean;
  readonly dimmed?: boolean;
}) {
  const fillColorStyle = tone === null ? { color: barColor } : undefined;
  const fillToneClass =
    tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : undefined;

  return (
    <span
      className={cn(
        "relative block h-[3px] w-full min-w-8 rounded-full forced-colors:outline",
        tick === null
          ? "bg-muted-foreground/30 dark:bg-muted-foreground/20"
          : "bg-muted-foreground/12 dark:bg-muted-foreground/8",
      )}
    >
      {tick !== null ? (
        <span
          aria-hidden
          className="absolute inset-y-0 start-0 rounded-s-full bg-muted-foreground/30 dark:bg-muted-foreground/25"
          style={{ width: `${tick}%` }}
        />
      ) : null}
      {fill !== null && fill > 0 ? (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-0 start-0 rounded-full forced-colors:bg-[Highlight]",
            !striped && "bg-current",
            fillToneClass,
            striped ? "opacity-65" : dimmed ? "opacity-60" : "opacity-100",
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
  );
}

function MainContextRow({
  modelDisplay,
  usage,
  compactionCount = 0,
  compacting = false,
  striped = false,
  tooltip,
}: {
  readonly modelDisplay: ContextModelDisplay;
  readonly usage: ContextWindowSnapshot | null;
  readonly compactionCount?: number;
  readonly compacting?: boolean;
  readonly striped?: boolean;
  readonly tooltip: ReactNode;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { fill, tick, tone: usageTone, usedPercentOfLimit } = resolveContextMeter(usage);
  const tone = compacting ? null : usageTone;
  const value = compacting ? gt`Compacting…` : formatFraction(usage, locale, "-");
  const baseAriaValue =
    usedPercentOfLimit !== null
      ? gt`${{ used: usedPercentOfLimit }}% used, ${{ value }}`
      : usage !== null
        ? gt`${{ value }} tokens used`
        : gt`Waiting for context usage`;
  const ariaValue =
    compactionCount > 0
      ? gt`${{ value: baseAriaValue }}, compacted ${{ count: compactionCount }} times`
      : baseAriaValue;
  const label = modelDisplay.shortLabel;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            aria-label={gt`${{ label }}: ${{ value: ariaValue }}`}
            className="grid h-6.5 cursor-default grid-cols-[4.75rem_minmax(2.5rem,1fr)_auto] items-center gap-x-2 rounded-lg px-2.5 text-xs outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {modelDisplay.driver ? (
            <ProviderInstanceIcon
              driverKind={modelDisplay.driver}
              displayName={modelDisplay.providerLabel ?? modelDisplay.driver}
              iconClassName="size-3.5 shrink-0"
            />
          ) : null}
          <span className="truncate font-medium text-foreground/90">{label}</span>
        </span>
        <ContextBarTrack
          fill={fill}
          tick={tick}
          tone={tone}
          barColor={modelDisplay.barColor}
          striped={striped}
        />
        <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
          <CompactionCountBadge count={compactionCount} />
          <span
            className={cn(
              "text-end font-medium",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : usage === null || striped || compacting
                    ? "text-muted-foreground"
                    : "text-foreground/80",
            )}
          >
            {value}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

function SubagentContextRow({
  parentRef,
  environmentId,
  item,
  title,
  modelDisplay,
  usage,
  compactions,
  dimmed,
  stopping,
  stopDisabled,
  onStop,
  interactiveProps,
}: {
  readonly parentRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly item: ContextSubagentItem;
  readonly title: string;
  readonly modelDisplay: ContextModelDisplay;
  readonly usage: ContextWindowSnapshot | null;
  readonly compactions: ThreadCompactionSummary | null;
  readonly dimmed: boolean;
  readonly stopping: boolean;
  readonly stopDisabled: boolean;
  readonly onStop?: (() => void) | undefined;
  readonly interactiveProps?: Record<string, unknown> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const sideThreadTrigger = useSideThreadTrigger();
  const linkedOpener = useLinkedThreadOpener(parentRef, item.subagent.remoteChild, title);
  const effectiveInteractiveProps =
    interactiveProps ??
    (linkedOpener
      ? sideThreadTrigger(linkedOpener.open, { panel: linkedOpener.mode === "linked" })
      : undefined);
  const compactionCount = compactions?.count ?? 0;
  const compacting = item.isActive && compactions?.compacting === true;
  const { fill, tick, tone: usageTone, usedPercentOfLimit } = resolveContextMeter(usage);
  const tone = compacting ? null : usageTone;
  const value = compacting ? gt`Compacting…` : formatFraction(usage, locale, "-");
  const hasElapsed =
    !item.isFailed && !item.parked && deriveSubagentElapsedMs(item.timing, 0) !== null;
  const statusLabel = threadRelationshipStatusLabel(item.displayStatus, m);
  const originLabel = item.subagent.origin === "app_owned" ? gt`Delegated` : gt`Subagent`;
  const trailingVisibilityClass = onStop
    ? "group-hover/ctx-agent:opacity-0 group-focus-within/ctx-agent:opacity-0 pointer-coarse:opacity-0 [@media(hover:none)]:opacity-0"
    : "";
  const baseAriaValue =
    usedPercentOfLimit !== null
      ? gt`${{ used: usedPercentOfLimit }}% used, ${{ value }}`
      : usage !== null
        ? gt`${{ value }} tokens used`
        : gt`Waiting for context usage`;
  const ariaValue =
    compactionCount > 0
      ? gt`${{ value: baseAriaValue }}, compacted ${{ count: compactionCount }} times`
      : baseAriaValue;
  const isInteractive = effectiveInteractiveProps !== undefined;
  const triggerClassName = cn(
    "flex w-full flex-col gap-1 rounded-lg px-2.5 py-1.5 text-left outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
    isInteractive
      ? "cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
      : "cursor-default",
    dimmed && "opacity-80 hover:opacity-100",
  );

  return (
    <div className="group/ctx-agent relative rounded-lg">
      <Tooltip>
        <TooltipTrigger
          render={
            isInteractive ? (
              <button
                type="button"
                aria-label={gt`${{ label: title }} (${{ model: modelDisplay.shortLabel }}): ${{ value: ariaValue }}`}
                className={triggerClassName}
                {...effectiveInteractiveProps}
              />
            ) : (
              <div
                tabIndex={0}
                aria-label={gt`${{ label: title }} (${{ model: modelDisplay.shortLabel }}): ${{ value: ariaValue }}`}
                className={triggerClassName}
              />
            )
          }
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                statusDotClass(item.displayStatus, item.isActive),
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs leading-4",
                dimmed ? "font-normal text-foreground/75" : "font-medium text-foreground/88",
              )}
            >
              {title}
            </span>
            <span
              className={cn(
                "shrink-0 text-2xs tabular-nums",
                item.isFailed ? "text-destructive" : "text-muted-foreground",
                trailingVisibilityClass,
              )}
            >
              {hasElapsed ? (
                <AgentElapsed environmentId={environmentId} agent={item.timing} compact />
              ) : (
                statusLabel
              )}
            </span>
          </div>
          <div className="grid grid-cols-[4rem_minmax(2.5rem,1fr)_auto] items-center gap-x-2 ps-3 text-2xs">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              {modelDisplay.driver ? (
                <ProviderInstanceIcon
                  driverKind={modelDisplay.driver}
                  displayName={modelDisplay.providerLabel ?? modelDisplay.driver}
                  iconClassName="size-3 shrink-0 opacity-85"
                />
              ) : null}
              <span className="truncate">{modelDisplay.shortLabel}</span>
            </span>
            <ContextBarTrack
              fill={fill}
              tick={tick}
              tone={tone}
              barColor={modelDisplay.barColor}
              dimmed={dimmed}
            />
            <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap tabular-nums">
              <CompactionCountBadge count={compactionCount} />
              <span
                className={cn(
                  "text-end font-medium",
                  tone === "error"
                    ? "text-error-foreground"
                    : tone === "warning"
                      ? "text-warning-foreground"
                      : usage === null || dimmed || compacting
                        ? "text-muted-foreground"
                        : "text-foreground/80",
                )}
              >
                {value}
              </span>
            </span>
          </div>
        </TooltipTrigger>
        <TooltipPopup side="left" sideOffset={16}>
          <ContextTooltipBreakdown
            usage={usage}
            modelDisplay={modelDisplay}
            header={title}
            subtitle={`${originLabel} · ${statusLabel}`}
            elapsed={
              hasElapsed ? <AgentElapsed environmentId={environmentId} agent={item.timing} /> : null
            }
            compactions={compactions}
            footerHint={isInteractive ? gt`Click to open` : null}
          />
        </TooltipPopup>
      </Tooltip>
      {onStop ? (
        <div className="pointer-events-none absolute top-1 end-1.5 flex items-center opacity-0 transition-opacity group-hover/ctx-agent:pointer-events-auto group-hover/ctx-agent:opacity-100 group-focus-within/ctx-agent:pointer-events-auto group-focus-within/ctx-agent:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                tone="destructive"
                aria-label={gt`Stop ${{ title }}`}
                disabled={stopDisabled}
                onClick={(event) => {
                  event.stopPropagation();
                  onStop();
                }}
              />
            }
            label={gt`Stop subagent`}
            side="left"
          >
            {stopping ? (
              <Spinner aria-hidden size="xs" />
            ) : (
              <SquareIcon aria-hidden className="size-2.5 fill-current" />
            )}
          </SharedTooltipTrigger>
        </div>
      ) : null}
    </div>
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
  const navigate = useNavigate();
  const view = useOwnerWindow();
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
  const stopSession = useAtomCommand(threadEnvironment.stopSession);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const detachErrorToastId = useRef<string | null>(null);
  const [detaching, setDetaching] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [expandedPreviousKey, setExpandedPreviousKey] = useState<string | null>(null);
  const previousExpanded = expandedPreviousKey === threadScopeKey;

  const subagentsOpen = useRightPanelStore((state) => {
    const stored = selectThreadRightPanelState(state.byThreadKey, rightPanelHostRef(ref));
    const panel = view !== window ? withoutConversationSurfaces(stored) : stored;
    return panel.isOpen && panel.activeSurfaceId === "subagents";
  });
  const onToggleSubagents = useStableCallback(() => {
    const panels = useRightPanelStore.getState();
    if (subagentsOpen) {
      panels.setMaximized(rightPanelHostRef(ref), false);
      panels.close(ref);
      requestWorkspaceFocus(
        {
          area: "details",
          selector: '[data-thread-details-panel="inline"] [data-lineage-subagents]',
        },
        view.document,
      );
    } else {
      panels.open(ref, "subagents");
    }
  });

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

  const canDetach = projection ? canDetachThreadProviderSession(projection) : false;
  const hasSubagents = activeSubagents.length > 0 || previousSubagents.length > 0;
  const hasMainContext = usage.contextWindow !== null;
  const isMidHandoffOrFresh =
    !hasMainContext &&
    projection !== null &&
    projection.runs.some((run) => run.status !== "rolled_back" && run.startedAt !== null);

  if (!hasMainContext && !hasSubagents && !isMidHandoffOrFresh && !canDetach) {
    return null;
  }

  const compactions = summarizeThreadCompactions(projection);
  const runningCount = activeSubagents.filter(
    (item) => item.displayStatus === "running" || item.displayStatus === "pending",
  ).length;
  const previousFailedCount = previousSubagents.filter((item) => item.isFailed).length;
  const panelLabel = subagentsOpen ? gt`Close right panel` : gt`Open subagents in panel`;
  const sectionTitle =
    runningCount > 0
      ? gt`Context · ${{ runningCount }} running`
      : gt({ context: "thread details section: thread and subagent context windows" })`Context`;

  const detach = async () => {
    if (!canDetach || detaching) return;
    if (detachErrorToastId.current !== null) {
      toastManager.close(detachErrorToastId.current);
      detachErrorToastId.current = null;
    }
    setDetaching(true);
    const result = await stopSession({
      environmentId,
      input: { threadId },
    });
    setDetaching(false);
    if (result._tag === "Failure") {
      detachErrorToastId.current = toastManager.add({
        type: "error",
        title: gt`Could not disconnect agent session`,
      });
    }
  };

  const stopSubagent = async (item: ContextSubagentItem) => {
    if (stoppingId !== null) return;
    setStoppingId(item.key);
    const result = await interruptTurn({
      environmentId,
      input: { threadId: item.subagent.threadId, subagentId: item.subagent.id },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop subagent` });
    }
  };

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

  const renderSubagent = (item: ContextSubagentItem, dimmed: boolean) => {
    const summary = item.childThreadId ? summaryByThreadId.get(item.childThreadId) : undefined;
    const subagentUsage = snapshotFromContextSummary(summary);
    const subagentCompactions = compactionSummaryFromContextSummary(summary);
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
    const childId = item.childThreadId;
    const interactiveProps = childId
      ? trigger((intent) => openChildThread(childId, intent))
      : undefined;

    return (
      <SubagentContextRow
        key={item.key}
        parentRef={ref}
        environmentId={environmentId}
        item={item}
        title={item.title}
        modelDisplay={subagentModelDisplay}
        usage={subagentUsage}
        compactions={subagentCompactions}
        dimmed={dimmed}
        stopping={stoppingId === item.key}
        stopDisabled={stoppingId !== null}
        onStop={item.canStop ? () => void stopSubagent(item) : undefined}
        interactiveProps={interactiveProps}
      />
    );
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={sectionTitle}
      showHeading
      data-thread-details-compact-rows
      actions={
        hasSubagents || canDetach ? (
          <div className="flex items-center gap-0.5">
            {hasSubagents ? (
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    data-lineage-subagents
                    aria-label={panelLabel}
                    aria-expanded={subagentsOpen}
                    onClick={onToggleSubagents}
                  />
                }
                label={panelLabel}
                side="left"
              >
                <PanelRightIcon className="size-3.5" />
              </SharedTooltipTrigger>
            ) : null}
            {canDetach ? (
              <Menu>
                <MenuTrigger
                  render={
                    <ThreadDetailsControl
                      size="icon-xs"
                      variant="ghost"
                      part="icon"
                      aria-label={gt`More thread actions`}
                      disabled={detaching}
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end" className="min-w-60 max-w-(--available-width)">
                  <MenuItem onClick={() => void detach()}>
                    <UnplugIcon className="size-3.5" />
                    <T>Disconnect agent session</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        ) : null
      }
    >
      <div className="flex flex-col gap-0.5">
        <MainContextRow
          modelDisplay={mainModelDisplay}
          usage={usage.contextWindow}
          compactionCount={compactions.count}
          compacting={compactions.compacting}
          striped={pendingHandoff !== null || freshSessionPending}
          tooltip={
            <ContextTooltipBreakdown
              usage={usage.contextWindow}
              modelDisplay={mainModelDisplay}
              compactions={compactions}
              handoffPreview={handoffPreview}
              freshSessionPending={freshSessionPending}
            />
          }
        />
        {activeSubagents.length > 0 ? (
          <div className="mt-0.5 flex flex-col gap-0.5">
            {activeSubagents.map((item) => renderSubagent(item, false))}
          </div>
        ) : null}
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
              <div className="mt-0.5 flex flex-col gap-0.5">
                {previousSubagents.map((item) => renderSubagent(item, true))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
