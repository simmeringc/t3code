import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, UsageProviderKind } from "@t3tools/contracts";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  collectAllProviderLimitPools,
  forecastLimitPools,
} from "../chat/ThreadDetailsAllProvidersUsage.logic";
import { useUsageBurstSamples } from "./useAmbientUsageLimitsPolling";
import { PROVIDER_PRESENTATION } from "./usageProviders";

type Pool = ReturnType<typeof forecastLimitPools>[number];
type Reading = Pool["tightest"];

const tones = {
  calm: {
    border: "border-l-border",
    ink: "text-muted-foreground",
    bar: "text-foreground/60",
    badge: "bg-muted",
  },
  amber: {
    border: "border-l-warning",
    ink: "text-warning-foreground",
    bar: "text-warning",
    badge: "bg-warning/10",
  },
  red: {
    border: "border-l-error",
    ink: "text-error-foreground",
    bar: "text-error",
    badge: "bg-error/10",
  },
};

function PaceRuler({ reading, showUsed }: { reading: Reading; showUsed: boolean }) {
  const { remainingPercent, usedPercent, elapsedPercent, projectedPercent, tone } =
    reading.forecast;
  const fill = usageLimitDisplayPercent(remainingPercent, showUsed);
  const projected = Math.min(100, projectedPercent);
  return (
    <span
      aria-hidden
      className={cn(
        "relative h-1.5 min-w-10 flex-1 rounded-full bg-muted-foreground/15",
        tones[tone].bar,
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
            insetInlineStart: `${showUsed ? usedPercent : 100 - projected}%`,
            width: `${projected - usedPercent}%`,
            backgroundImage: `repeating-linear-gradient(125deg, transparent 0 2px, ${showUsed ? "currentColor" : "var(--background)"} 2px 4px)`,
          }}
        />
      )}
      {elapsedPercent !== null && (
        <span
          className="absolute -inset-y-1 w-px bg-foreground ring-1 ring-background"
          style={{ insetInlineStart: `${showUsed ? elapsedPercent : 100 - elapsedPercent}%` }}
        />
      )}
    </span>
  );
}

function PoolCard({
  pool,
  environment,
  now,
  showUsed,
  formatTime,
  onOpen,
}: {
  pool: Pool;
  environment: string | null;
  now: number;
  showUsed: boolean;
  formatTime: (at: number) => string;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { tightest } = pool;
  const tone = tones[tightest.forecast.tone];
  const burst = pool.windows.some((r) => r.forecast.burst.active);
  const verdict = ({ forecast, runsOutAt }: Reading) =>
    forecast.status === "exhausted"
      ? gt`Exhausted`
      : runsOutAt !== null
        ? gt`Runs out ${{ time: formatTime(runsOutAt) }}`
        : forecast.status === "insufficient"
          ? gt`Pace unavailable`
          : gt`Will last`;
  const percent = ({ forecast }: Reading) =>
    showUsed
      ? gt`${{ value: Math.round(forecast.usedPercent) }}% used`
      : gt`${{ value: Math.round(forecast.remainingPercent) }}% left`;
  const header = (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <ProviderInstanceIcon
        driverKind={pool.driver}
        displayName={pool.label}
        iconClassName="size-3.5"
      />
      <span className="min-w-0 truncate font-medium">{pool.label}</span>
      {environment && (
        <span className="max-w-32 truncate rounded bg-muted px-1 text-2xs text-muted-foreground">
          {environment}
        </span>
      )}
      <span
        className={cn("ms-auto rounded px-1.5 py-0.5 text-2xs font-medium", tone.badge, tone.ink)}
      >
        {verdict(tightest)}
      </span>
      {burst && (
        <span className="rounded-full bg-warning/10 px-1.5 py-0.5 text-2xs text-warning-foreground">{gt`90m burst`}</span>
      )}
    </span>
  );
  const ruler = (
    <span className="flex items-center gap-3 tabular-nums">
      <PaceRuler reading={tightest} showUsed={showUsed} />
      <span className={tone.ink}>{percent(tightest)}</span>
    </span>
  );
  if (onOpen)
    return (
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border px-2.5 py-2 text-start text-xs hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="sr-only">{gt`View limits`}</span>
        {header}
        {ruler}
      </button>
    );
  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-lg border border-l-3 p-3 text-xs",
        tone.border,
      )}
    >
      {header}
      <SharedTooltipTrigger
        label={gt`The tick marks even pace. Stripes show projected use before reset.`}
        render={ruler}
      />
      <div className="flex flex-col gap-1.5 border-t pt-2 tabular-nums">
        {pool.windows.map((row) => {
          const { window, forecast } = row;
          const reset = window.resetsAt ? Date.parse(window.resetsAt) : 0;
          const label =
            pool.driver === "antigravity" && /^(gemini|3p)-5h$/.test(window.id)
              ? gt`5h`
              : pool.driver === "antigravity" && /^(gemini|3p)-weekly$/.test(window.id)
                ? gt`Weekly`
                : window.label;
          return (
            <div
              key={window.windowKey}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground"
            >
              <span className="max-w-full truncate text-foreground">{label}</span>
              <span>{percent(row)}</span>
              <span className={tones[forecast.tone].ink}>{verdict(row)}</span>
              {reset > now && (
                <SharedTooltipTrigger
                  label={formatTime(reset)}
                  render={<span className="ms-auto whitespace-nowrap" />}
                >{gt`Resets in ${{ time: formatDuration(reset - now, m) }}`}</SharedTooltipTrigger>
              )}
            </div>
          );
        })}
      </div>
    </article>
  );
}

export function UsageForecastCockpit(
  props: {
    selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
    hiddenProviders: ReadonlySet<UsageProviderKind>;
  } & ({ mode: "full" } | { mode: "compact"; onOpen: () => void }),
) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestamp = usePrimarySettings((settings) => settings.timestampFormat);
  const locale = useFormattingLocale();
  const m = useMessages();
  const gt = useGT();
  const minute = Date.parse(`${useNowMinute()}:00Z`);
  const samples = useUsageBurstSamples();
  const hidden = new Set(
    [...props.hiddenProviders].map((p) => PROVIDER_PRESENTATION[p].driverKind),
  );
  const selected = [...presentations].filter(
    ([id, p]) =>
      p.connection.phase === "connected" &&
      (!props.selectedEnvironmentIds || props.selectedEnvironmentIds.has(id)),
  );
  const rows = selected.flatMap(([environmentId, presentation]) => {
    const config = presentation.serverConfig;
    if (!config) return [];
    const pools = collectAllProviderLimitPools(
      {
        environmentId,
        providers: config.providers.filter((p) => !hidden.has(p.driver)),
        sources: config.usageLimitSources ?? [],
        providerInstanceId: null,
        model: null,
      },
      minute,
      m,
    );
    const now = pools
      .flatMap((pool) => pool.windows)
      .reduce((latest, window) => {
        const at = Date.parse(window.checkedAt);
        return at > latest && at < minute + 60_000 ? at : latest;
      }, minute);
    return forecastLimitPools(pools, now, samples).map((pool) => ({
      pool,
      now,
      environment: selected.length > 1 ? presentation.entry.target.label : null,
    }));
  });
  if (!rows.length) return null;
  const formatter = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    ...(timestamp === "locale" ? {} : { hour12: timestamp === "12-hour" }),
  });
  return (
    <section
      aria-label={gt`Limit forecasts`}
      className={
        props.mode === "full"
          ? "grid grid-cols-1 gap-3 min-[900px]:grid-cols-2 min-[1200px]:grid-cols-3"
          : "grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2"
      }
    >
      {rows.map((row) => (
        <PoolCard
          key={row.pool.poolKey}
          {...row}
          showUsed={showUsed}
          formatTime={(at) => formatter.format(at)}
          onOpen={props.mode === "compact" ? props.onOpen : undefined}
        />
      ))}
    </section>
  );
}
