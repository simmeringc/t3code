import type { EnvironmentId } from "@t3tools/contracts";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, RefreshCwIcon } from "lucide-react";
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  useAmbientUsageLimitsPolling,
  useUsageBurstSamples,
} from "../usage/useAmbientUsageLimitsPolling";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  collectAllProviderLimitPools,
  forecastLimitPools,
} from "./ThreadDetailsAllProvidersUsage.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

type Pool = ReturnType<typeof forecastLimitPools>[number];
type Reading = Pool["tightest"];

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
}: {
  reading: Reading;
  showUsed: boolean;
  now: number;
}) {
  const { window, forecast } = reading;
  const { tone, usedPercent, remainingPercent, projectedPercent, elapsedPercent } = forecast;
  const m = useMessages();
  const fill = usageLimitDisplayPercent(remainingPercent, showUsed);
  const tick = elapsedPercent === null ? null : showUsed ? elapsedPercent : 100 - elapsedPercent;
  const projected = Math.min(100, projectedPercent);
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : 0;
  const hatch = showUsed ? "currentColor" : "var(--background)";
  const tight = tone !== "calm" || (elapsedPercent !== null && usedPercent > elapsedPercent + 5);
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "relative h-[3px] min-w-4 flex-1 rounded-full bg-muted-foreground/20 forced-colors:outline",
          tone === "red" ? "text-error" : tone === "amber" ? "text-warning" : "text-foreground/60",
        )}
      >
        <span
          className="absolute inset-y-0 start-0 rounded-full bg-current"
          style={{ width: `${fill}%` }}
        />
        {projected > usedPercent && (
          <span
            className="absolute inset-y-0"
            style={{
              backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${hatch} 1px 2px, transparent 2px 50%)`,
              backgroundSize: "7px 7px",
              insetInlineStart: `${showUsed ? usedPercent : 100 - projected}%`,
              width: `${projected - usedPercent}%`,
            }}
          />
        )}
        {tick !== null && (
          <span
            className="absolute -inset-y-0.5 w-px bg-foreground"
            style={{ insetInlineStart: `${tick}%` }}
          />
        )}
      </span>
      <span
        className={cn(
          "w-9 text-end tabular-nums",
          tone === "red" && "text-error-foreground",
          tone === "amber" && "text-warning-foreground",
        )}
      >
        {Math.round(fill)}%
      </span>
      {tight && reset > now && (
        <span className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
          {formatDuration(reset - now, m)}
        </span>
      )}
    </>
  );
}

function PoolReading({
  pool,
  reading,
  now,
  showUsed,
  formatTime,
  expanded,
  onToggle,
}: {
  pool: Pool;
  reading: Reading;
  now: number;
  showUsed: boolean;
  formatTime: (at: number) => string;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, forecast } = reading;
  const { burst, projectedRunOutAtMs } = forecast;
  const label =
    pool.driver === "antigravity" && (window.id === "gemini-5h" || window.id === "3p-5h")
      ? gt`5h`
      : pool.driver === "antigravity" &&
          (window.id === "gemini-weekly" || window.id === "3p-weekly")
        ? gt`Weekly`
        : window.label;
  const value = showUsed
    ? gt`${{ used: Math.round(forecast.usedPercent) }}% used`
    : gt`${{ left: Math.round(forecast.remainingPercent) }}% left`;
  const active = pool.active ? gt`Current thread` : null;
  const description = [pool.label, label, value, active].filter(Boolean).join(", ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          onToggle ? (
            <ThreadDetailsControl
              className="h-6 pointer-coarse:h-8"
              aria-expanded={expanded}
              aria-label={description}
              onClick={onToggle}
            />
          ) : (
            <div
              tabIndex={0}
              aria-label={description}
              className="flex h-[22px] min-w-0 items-center gap-1.5 rounded-md ps-8 pe-2.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          )
        }
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
          {onToggle && (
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
          <span className="max-w-[42%] truncate">{onToggle ? pool.label : label}</span>
          <WindowGauge reading={reading} showUsed={showUsed} now={now} />
          {onToggle && (
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 text-muted-foreground",
                !expanded && "-rotate-90 rtl:rotate-90",
              )}
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5 tabular-nums">
          <span>{description}</span>
          {window.resetsAt && (
            <span>{gt`Resets ${{ time: formatFullTimestamp(window.resetsAt, timestampFormat) }}`}</span>
          )}
          <span>
            {forecast.status === "exhausted"
              ? gt`Limit reached`
              : projectedRunOutAtMs !== null
                ? gt`Runs out ${{ time: formatTime(projectedRunOutAtMs) }} at the active-hours pace`
                : forecast.status === "insufficient"
                  ? gt`Waiting for a timed window`
                  : gt`Will last at the active-hours pace`}
          </span>
          {burst.active && burst.runsOutAtMs !== null && (
            <span>{gt`90m burst · runs out ${{ time: formatTime(burst.runsOutAtMs) }} at this rate`}</span>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function PoolRow(props: {
  pool: Pool;
  now: number;
  showUsed: boolean;
  formatTime: (at: number) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <PoolReading
        {...props}
        reading={props.pool.tightest}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
      />
      {expanded &&
        props.pool.windows.map((reading) => (
          <PoolReading {...props} key={reading.window.windowKey} reading={reading} />
        ))}
    </>
  );
}

export function ThreadDetailsAllProvidersUsage(
  props: Omit<ThreadDetailsUsageInput, "contextWindow"> & {
    environmentId: EnvironmentId;
    access: ReactNode;
    openUsageLimits: () => void;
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
  const minute = Date.parse(`${useNowMinute()}:00Z`);
  const m = useMessages();
  const pools = collectAllProviderLimitPools(props, minute, m);
  const readings = pools.flatMap((pool) => pool.windows);
  // The shared minute clock can trail a fresh reading by up to a minute.
  const now = readings.reduce((latest, reading) => {
    const at = Date.parse(reading.checkedAt);
    return at > latest && at < minute + 60_000 ? at : latest;
  }, minute);
  const { refreshing, canRefresh, refresh } = useAmbientUsageLimitsPolling(
    props.environmentId,
    readings,
    now,
  );
  const samples = useUsageBurstSamples();
  const rows = forecastLimitPools(pools, now, samples);
  if (!rows.length && !props.access) return null;
  const first = rows.reduce<Pool | undefined>(
    (earliest, row) =>
      (row.tightest.runsOutAt ?? Infinity) < (earliest?.tightest.runsOutAt ?? Infinity)
        ? row
        : earliest,
    undefined,
  );
  const summary =
    first && first.tightest.runsOutAt !== null
      ? first.tightest.forecast.status === "exhausted"
        ? gt`${{ pool: first.label }} limit reached`
        : gt`${{ pool: first.label }} runs out ${{ time: formatTime(first.tightest.runsOutAt) }}`
      : rows.some(
            (row) =>
              row.tightest.forecast.status === "insufficient" &&
              row.tightest.forecast.usedPercent > 0,
          ) || !rows.length
        ? gt`Usage limits`
        : gt`All pools on pace`;
  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      {props.access && <div className="grid grid-cols-[auto_1fr_auto] text-xs">{props.access}</div>}
      {rows.map((pool) => (
        <PoolRow
          key={pool.poolKey}
          pool={pool}
          now={now}
          showUsed={showUsed}
          formatTime={formatTime}
        />
      ))}
      <div className="flex min-w-0 items-center gap-1 ps-2.5 pe-1 pt-0.5 text-2xs text-muted-foreground">
        <Link
          to="/usage"
          onClick={props.openUsageLimits}
          title={gt`Open usage limits · ${{ summary }}`}
          className="min-w-0 flex-1 truncate hover:text-foreground hover:underline"
        >
          {summary}
        </Link>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Refresh limits`}
          disabled={!canRefresh || refreshing}
          onClick={() => void refresh()}
        >
          <RefreshCwIcon aria-hidden />
        </Button>
        <UsageScopeToggle showAll />
      </div>
    </ThreadDetailsSection>
  );
}
