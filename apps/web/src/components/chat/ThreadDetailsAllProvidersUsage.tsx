import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import {
  formatCreditBalanceSummary,
  formatCreditUsd,
  formatDuration,
} from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import {
  updateClientSettings,
  useClientSettings,
  usePrimarySettings,
} from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { formatFullTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  useAmbientUsageLimitsPolling,
  useUsageRefreshSchedule,
  useUsageBurstSamples,
} from "../usage/useAmbientUsageLimitsPolling";
import { barColor } from "../usage/UsageLimits";
import { UsageForecastFill } from "../usage/UsageForecastFill";
import { UsageRefreshTimer } from "../usage/UsageRefreshTimer";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  collectAllProviderLimitPools,
  forecastLimitPools,
} from "./ThreadDetailsAllProvidersUsage.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

type Pool = ReturnType<typeof forecastLimitPools>[number];
type Reading = Pool["tightest"];

function openUsageLimits() {
  saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
}

export function UsageScopeToggle({ showAll }: { showAll: boolean }) {
  const gt = useGT();
  return (
    <Button
      size="micro"
      variant="ghost-muted"
      aria-label={
        showAll ? gt`Show limits for this thread only` : gt`Show limits for all providers`
      }
      onClick={() => void updateClientSettings({ threadDetailsUsageShowAllProviders: !showAll })}
    >
      {showAll ? gt`This thread` : gt`All providers`}
    </Button>
  );
}

function WindowGauge({
  reading,
  showUsed,
  now,
  providerColor,
}: {
  reading: Reading;
  showUsed: boolean;
  now: number;
  providerColor: string;
}) {
  const { window, forecast } = reading;
  const { tone, remainingPercent, elapsedPercent } = forecast;
  const m = useMessages();
  const locale = useFormattingLocale();
  const fill = usageLimitDisplayPercent(remainingPercent, showUsed);
  const tick = elapsedPercent === null ? null : showUsed ? elapsedPercent : 100 - elapsedPercent;
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : 0;
  return (
    <>
      <span
        aria-hidden
        className="relative block h-[3px] w-full min-w-8 rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20 forced-colors:outline"
      >
        <UsageForecastFill forecast={forecast} showUsed={showUsed} providerColor={providerColor} />
        {tick !== null && (
          <span
            className="pointer-events-none absolute -top-[3px] h-[9px] w-[1.5px] -translate-x-1/2 rounded-full bg-foreground ring-1 ring-background"
            style={{ insetInlineStart: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
          />
        )}
      </span>
      <span
        className={cn(
          "text-end font-medium tabular-nums",
          tone === "red"
            ? "text-error-foreground"
            : tone === "amber"
              ? "text-warning-foreground"
              : "text-foreground/75",
        )}
      >
        {Math.round(fill)}%
      </span>
      <span className="text-end text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        {reset > now
          ? formatDuration(reset - now, m)
          : !window.resetsAt && window.creditBalance
            ? formatCreditUsd(
                showUsed ? window.creditBalance.usedUsd : window.creditBalance.remainingUsd,
                locale,
              )
            : ""}
      </span>
    </>
  );
}

function expandedWindowLabel(
  pool: Pick<Pool, "driver" | "label">,
  window: Reading["window"],
  gt: ReturnType<typeof useGT>,
): string {
  const isSplitAntigravity = pool.driver === "antigravity" && pool.label.includes("·");
  if (pool.driver === "antigravity") {
    if (window.id === "gemini-5h") return gt`5h`;
    if (window.id === "gemini-weekly") return gt`Weekly`;
    if (window.id === "3p-weekly") return isSplitAntigravity ? gt`Weekly` : gt`Claude/GPT`;
    if (window.id === "3p-5h") return isSplitAntigravity ? gt`5h` : gt`Claude/GPT 5h`;
  }
  if (window.id === "five_hour" || (window.kind === "session" && window.label === "Session")) {
    return gt`5h`;
  }
  if (window.id === "seven_day") return gt`Weekly`;
  return window.label;
}

function PoolReading({
  pool,
  reading,
  now,
  showUsed,
  is24HourPace,
  formatTime,
  isPrimaryRow,
  expanded,
  onToggle,
}: {
  pool: Pool;
  reading: Reading;
  now: number;
  showUsed: boolean;
  is24HourPace: boolean;
  formatTime: (at: number) => string;
  isPrimaryRow: boolean;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, forecast } = reading;
  const { burst, projectedRunOutAtMs } = forecast;
  const label = expandedWindowLabel(pool, window, gt);
  const value = showUsed
    ? gt`${{ used: Math.round(forecast.usedPercent) }}% used`
    : gt`${{ left: Math.round(forecast.remainingPercent) }}% left`;
  const active = pool.active ? gt`Current thread` : null;
  const description = [pool.label, label, value, active].filter(Boolean).join(", ");
  const rowClassName = isPrimaryRow
    ? "col-span-5 grid h-6 w-full cursor-pointer grid-cols-subgrid items-center rounded-lg px-2 text-start text-xs font-medium text-foreground/80 outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-black/[0.06] data-popup-open:bg-black/[0.035] pointer-coarse:h-8 dark:hover:bg-white/[0.08] dark:active:bg-white/[0.12] dark:data-popup-open:bg-white/[0.08]"
    : "col-span-5 grid h-[22px] w-full cursor-pointer grid-cols-subgrid items-center rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]";
  const m = useMessages();
  const locale = useFormattingLocale();
  const collapsedChildren =
    isPrimaryRow && !expanded && pool.expandedWindows.length > 0 ? pool.expandedWindows : [];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          onToggle ? (
            <button
              type="button"
              className={rowClassName}
              aria-expanded={expanded}
              aria-label={description}
              onClick={onToggle}
            />
          ) : (
            <Link
              to="/usage"
              onClick={openUsageLimits}
              aria-label={description}
              className={rowClassName}
            />
          )
        }
      >
        <span className={cn("flex min-w-0 max-w-32 items-center gap-1.5", !isPrimaryRow && "ps-5")}>
          {isPrimaryRow && (
            <span className="relative inline-flex shrink-0">
              <ProviderInstanceIcon
                driverKind={pool.driver}
                displayName={pool.label}
                iconClassName="size-3.5"
              />
              {pool.active && (
                <span
                  aria-hidden
                  className="absolute -end-0.5 -bottom-0.5 z-40 size-1.5 rounded-full bg-primary ring-1 ring-background"
                />
              )}
            </span>
          )}
          <span className="truncate">{isPrimaryRow ? pool.label : label}</span>
        </span>
        <WindowGauge
          reading={reading}
          showUsed={showUsed}
          now={now}
          providerColor={barColor(pool.driver)}
        />
        {onToggle ? (
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 text-muted-foreground", !expanded && "-rotate-90 rtl:rotate-90")}
          />
        ) : (
          <span aria-hidden />
        )}
      </TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5 tabular-nums">
          <span className="font-medium text-foreground">{description}</span>
          {window.creditBalance && (
            <span>{formatCreditBalanceSummary(window.creditBalance, showUsed, m, locale)}</span>
          )}
          {window.resetsAt && (
            <span className="text-muted-foreground">
              {gt`Resets ${{ time: formatFullTimestamp(window.resetsAt, timestampFormat) }}`}
            </span>
          )}
          <span className="text-muted-foreground">
            {forecast.status === "exhausted"
              ? gt`Limit reached`
              : projectedRunOutAtMs !== null
                ? is24HourPace
                  ? gt`Runs out ${{ time: formatTime(projectedRunOutAtMs) }} at 24h pace`
                  : gt`Runs out ${{ time: formatTime(projectedRunOutAtMs) }} at the active-hours pace`
                : forecast.status === "insufficient"
                  ? window.creditBalance
                    ? null
                    : gt`Waiting for a timed window`
                  : is24HourPace
                    ? gt`Will last at 24h pace`
                    : gt`Will last at the active-hours pace`}
          </span>
          {burst.active && burst.runsOutAtMs !== null && (
            <span className="text-warning-foreground">
              {gt`90m burst · runs out ${{ time: formatTime(burst.runsOutAtMs) }} at this rate`}
            </span>
          )}
          {collapsedChildren.length > 0 && (
            <div className="mt-1 flex flex-col gap-0.5 border-t border-border/60 pt-1">
              {collapsedChildren.map((child) => {
                const childLabel = expandedWindowLabel(pool, child.window, gt);
                const childPercent = Math.round(
                  showUsed ? child.forecast.usedPercent : child.forecast.remainingPercent,
                );
                const childReset = child.window.resetsAt ? Date.parse(child.window.resetsAt) : 0;
                const childDuration =
                  childReset > now ? ` · ${formatDuration(childReset - now, m)}` : "";
                return (
                  <span
                    key={child.window.windowKey}
                    className={cn(
                      child.forecast.tone === "red"
                        ? "font-medium text-error-foreground"
                        : child.forecast.tone === "amber"
                          ? "text-warning-foreground"
                          : "text-muted-foreground",
                    )}
                  >
                    {showUsed
                      ? gt`${{ label: childLabel }}: ${{ percent: childPercent }}% used${{ reset: childDuration }}`
                      : gt`${{ label: childLabel }}: ${{ percent: childPercent }}% left${{ reset: childDuration }}`}
                  </span>
                );
              })}
            </div>
          )}
          <span className="text-muted-foreground">
            {onToggle ? (expanded ? gt`Click to collapse` : gt`Click to expand`) : gt`Open usage`}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function PoolRow(props: {
  pool: Pool;
  now: number;
  showUsed: boolean;
  is24HourPace: boolean;
  formatTime: (at: number) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const expandable = props.pool.expandedWindows.length > 0;
  return (
    <>
      <PoolReading
        {...props}
        reading={props.pool.primary}
        isPrimaryRow
        {...(expandable ? { expanded, onToggle: () => setExpanded(!expanded) } : {})}
      />
      {expandable &&
        expanded &&
        props.pool.expandedWindows.map((reading) => (
          <PoolReading
            {...props}
            key={reading.window.windowKey}
            reading={reading}
            isPrimaryRow={false}
          />
        ))}
    </>
  );
}

export function ThreadDetailsAllProvidersUsage(
  props: Omit<ThreadDetailsUsageInput, "contextWindow"> & {
    environmentId: EnvironmentId;
    access: ReactNode;
  },
) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const formatter = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    ...(timestampFormat === "locale" ? {} : { hour12: timestampFormat === "12-hour" }),
  });
  const formatTime = (at: number) => formatter.format(at);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const showSubPools = useClientSettings((settings) => settings.threadDetailsUsageShowSubPools);
  const activeHoursStart = useClientSettings((settings) => settings.usageActiveHoursStart);
  const activeHoursEnd = useClientSettings((settings) => settings.usageActiveHoursEnd);
  const is24HourPace = activeHoursStart === 0 && activeHoursEnd === 24;
  const minute = Date.parse(`${useNowMinute()}:00Z`);
  const m = useMessages();
  const pools = collectAllProviderLimitPools({ ...props, showSubPools }, minute, m);
  const readings = pools.flatMap((pool) => pool.windows);
  // The shared minute clock can trail a fresh reading by up to a minute.
  const now = readings.reduce((latest, reading) => {
    const at = Date.parse(reading.checkedAt);
    return at > latest && at < minute + 60_000 ? at : latest;
  }, minute);
  const limitsRefresh = useAmbientUsageLimitsPolling(props.environmentId, readings, now);
  const { nextAt } = useUsageRefreshSchedule([props.environmentId]);
  const samples = useUsageBurstSamples();
  const rows = forecastLimitPools(pools, now, samples, undefined, {
    startHour: activeHoursStart,
    endHour: activeHoursEnd,
  });
  if (!rows.length && !props.access) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      {props.access && <div className="grid grid-cols-[auto_1fr_auto] text-xs">{props.access}</div>}
      <div className="grid grid-cols-[minmax(0,auto)_minmax(2rem,1fr)_auto_auto_auto] items-center gap-x-1.5 text-xs">
        {rows.map((pool) => (
          <PoolRow
            key={pool.poolKey}
            pool={pool}
            now={now}
            showUsed={showUsed}
            is24HourPace={is24HourPace}
            formatTime={formatTime}
          />
        ))}
      </div>
      <div className="flex items-center justify-center gap-1">
        <UsageRefreshTimer nextAt={nextAt} refreshing={limitsRefresh.refreshing} />
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Refresh limits now`}
          title={gt`Refresh limits now`}
          aria-busy={limitsRefresh.refreshing}
          disabled={limitsRefresh.refreshing || !limitsRefresh.canRefresh}
          onClick={() => void limitsRefresh.refresh()}
        >
          <RefreshIcon size="xs" refreshing={limitsRefresh.refreshing} />
        </Button>
      </div>
    </ThreadDetailsSection>
  );
}
