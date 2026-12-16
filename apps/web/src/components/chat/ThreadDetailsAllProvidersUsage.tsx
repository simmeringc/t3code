import type { EnvironmentId } from "@t3tools/contracts";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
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
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "relative h-[3px] min-w-6 rounded-full bg-muted-foreground/20 forced-colors:outline",
          tone === "red" ? "text-error" : tone === "amber" ? "text-warning" : "text-foreground/60",
        )}
      >
        <span
          className="absolute inset-y-0 start-0 rounded-full bg-current"
          style={{ width: `${fill}%` }}
        />
        {projected > usedPercent && (
          <span
            className="absolute inset-y-0 opacity-60"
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
          "text-end tabular-nums",
          tone === "red" && "text-error-foreground",
          tone === "amber" && "text-warning-foreground",
        )}
      >
        {Math.round(fill)}%
      </span>
      <span className="text-end text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        {reset > now ? formatDuration(reset - now, m) : ""}
      </span>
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
            <button
              type="button"
              className="col-span-5 grid h-6 cursor-pointer grid-cols-subgrid items-center rounded-lg px-2 text-start text-xs font-medium text-foreground/80 outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-black/[0.06] data-popup-open:bg-black/[0.035] pointer-coarse:h-8 dark:hover:bg-white/[0.08] dark:active:bg-white/[0.12] dark:data-popup-open:bg-white/[0.08]"
              aria-expanded={expanded}
              aria-label={description}
              onClick={onToggle}
            />
          ) : (
            <div
              tabIndex={0}
              aria-label={description}
              className="col-span-5 grid h-[22px] grid-cols-subgrid items-center rounded-md px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          )
        }
      >
        <span className={cn("flex min-w-0 max-w-28 items-center gap-1.5", !onToggle && "ps-5")}>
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
          <span className="truncate">{onToggle ? pool.label : label}</span>
        </span>
        <WindowGauge reading={reading} showUsed={showUsed} now={now} />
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
  useAmbientUsageLimitsPolling(props.environmentId, readings, now);
  const samples = useUsageBurstSamples();
  const rows = forecastLimitPools(pools, now, samples);
  if (!rows.length && !props.access) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      {props.access && <div className="grid grid-cols-[auto_1fr_auto] text-xs">{props.access}</div>}
      <div className="grid grid-cols-[minmax(0,auto)_minmax(2.25rem,1fr)_auto_auto_auto] items-center gap-x-1.5 text-xs">
        {rows.map((pool) => (
          <PoolRow
            key={pool.poolKey}
            pool={pool}
            now={now}
            showUsed={showUsed}
            formatTime={formatTime}
          />
        ))}
      </div>
    </ThreadDetailsSection>
  );
}
