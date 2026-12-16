import { useUsageProjectLabel } from "./UsageAnalyticsSection";
import {
  formatCount,
  formatDayShort,
  formatPercent,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { cn } from "../../lib/utils";
import { Skeleton } from "../ui/skeleton";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  activityCalendar,
  metricValue,
  usageRunRate,
  type ActivityMetric,
  type HeatmapRange,
} from "./UsageActivityHeatmap.logic";
import { UsageTokenComposition } from "./UsageAnalyticsSection";
import type { DashboardAnalytics } from "./UsageAnalyticsSection.logic";

type View = "daily" | "weekly" | "cumulative";
type Day = DashboardAnalytics["heatmapDays"][number];
type SelectProject = (key: string, label: string) => void;

const shades = [
  "bg-muted-foreground/10",
  "bg-heatmap-1",
  "bg-heatmap-2",
  "bg-heatmap-3",
  "bg-heatmap-4",
];

function DayDetails({
  day,
  onClear,
  onProject,
}: {
  day: Day;
  onClear: () => void;
  onProject: SelectProject;
}) {
  const gt = useGT();
  const projectLabel = useUsageProjectLabel();
  const locale = useLocale();
  const key = day.topProjectKey;
  const project = day.topProjectLabel ?? gt`Unattributed`;
  const fields = [
    [gt`Cost`, formatUsd(day.costUsd, locale)],
    [gt`Tokens`, formatTokens(day.totalTokens, locale)],
    [gt`Cache hit`, formatPercent(day.cacheHitPercent / 100, 1, locale)],
    [gt`Cache savings`, formatUsd(day.cacheSavingsUsd, locale)],
    [gt`Sessions`, formatCount(day.sessions, locale)],
  ] as const;
  return (
    <div className="mt-3 rounded-lg bg-muted/50 p-3 text-xs" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">
          {new Date(day.day).toLocaleDateString(locale, { dateStyle: "full", timeZone: "UTC" })}
        </h3>
        <Button variant="ghost-muted" size="xs" onClick={onClear}>{gt`Clear`}</Button>
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2 tabular-nums">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div className="min-w-0">
          <dt className="text-muted-foreground">{gt`Top project`}</dt>
          <dd>
            {key ? (
              <InlineButton onClick={() => onProject(key, project)}>
                <span className="max-w-44 truncate">{projectLabel(project, key)}</span>
              </InlineButton>
            ) : (
              "–"
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">{gt`Top model`}</dt>
          <dd className="wrap-anywhere">{day.topModel ?? "–"}</dd>
        </div>
      </dl>
      {day.representative && (
        <p className="mt-2 text-muted-foreground">{gt`Top project and model come from the highest-cost environment that day.`}</p>
      )}
    </div>
  );
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const offset =
    event.key === "ArrowRight"
      ? 7
      : event.key === "ArrowLeft"
        ? -7
        : event.key === "ArrowUp"
          ? -1
          : event.key === "ArrowDown"
            ? 1
            : 0;
  if (!offset) return;
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const index = buttons.findIndex((button) => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  buttons[index + offset]?.focus();
}

function showRecent(element: HTMLDivElement | null) {
  if (element) element.scrollLeft = element.scrollWidth;
}

function ActivityChart({
  days,
  metric,
  view,
  selected,
  inspect,
}: {
  days: readonly Day[];
  metric: ActivityMetric;
  view: View;
  selected: string | null;
  inspect: (day: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { cells, columns, weeks, curve, total } = activityCalendar(days, metric);
  const format = (value: number) =>
    metric === "cost"
      ? formatUsd(value, locale)
      : gt`${{ value: formatTokens(value, locale) }} tokens`;
  const date = (value: string) => formatDayShort(value, locale);
  if (!cells.length) return <p>{gt`No activity in this window.`}</p>;
  const axis = (
    <div className="mt-1 flex justify-between text-2xs text-muted-foreground">
      <span>{date(days[0]!.day)}</span>
      <span>{date(days[Math.floor(days.length / 2)]!.day)}</span>
      <span>{date(days.at(-1)!.day)}</span>
    </div>
  );
  if (view === "cumulative")
    return (
      <div>
        <div className="text-end text-sm font-medium tabular-nums">{format(total)}</div>
        <svg
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          className="h-32 w-full overflow-visible border-b text-heatmap-4"
          role="img"
          aria-label={gt`Cumulative usage, ${{ total: format(total) }}`}
        >
          <polygon points={`0,100 ${curve} 1000,100`} fill="currentColor" opacity="0.12" />
          <polyline
            points={curve}
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
        </svg>
        {axis}
      </div>
    );
  if (view === "weekly") {
    const max = Math.max(1e-9, ...weeks.map((week) => week.value));
    return (
      <div key={weeks.length} className="overflow-x-auto" ref={showRecent}>
        <div style={{ minWidth: weeks.length * 16 }}>
          <div className="flex h-36 items-end gap-1 border-b">
            {weeks.map((week) => {
              const label = gt`${{ start: date(week.start) }} to ${{ end: date(week.end) }}, ${{ value: format(week.value) }}. Inspect ${{ peak: date(week.peak.day) }}`;
              return (
                <SharedTooltipTrigger
                  key={week.start}
                  label={label}
                  render={
                    <button
                      type="button"
                      aria-label={label}
                      aria-pressed={selected === week.peak.day}
                      className="flex h-full flex-1 items-end rounded-t hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted"
                      onClick={() => inspect(week.peak.day)}
                    />
                  }
                >
                  <span
                    className="min-h-px w-full rounded-t bg-heatmap-3"
                    style={{ height: `${(100 * week.value) / max}%` }}
                  />
                </SharedTooltipTrigger>
              );
            })}
          </div>
          {axis}
        </div>
      </div>
    );
  }
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" });
  return (
    <>
      <div className="overflow-x-auto" ref={showRecent} key={columns} dir="ltr">
        <div
          className="grid gap-1 text-2xs text-muted-foreground"
          onKeyDown={moveFocus}
          style={{ gridTemplateColumns: `auto repeat(${columns}, minmax(12px, 1fr))` }}
        >
          {[1, 3, 5].map((i) => (
            <span
              key={i}
              className="sticky left-0 z-10 bg-background pe-1"
              style={{ gridColumn: 1, gridRow: i + 2 }}
            >
              {weekday.format(Date.UTC(2023, 0, 1 + i))}
            </span>
          ))}
          {cells
            .filter(
              ({ day, column }, i) =>
                (i === 0 || (day.day.endsWith("-01") && column >= 3)) && column < columns - 1,
            )
            .map(({ day, column }) => (
              <span
                key={day.day}
                className="whitespace-nowrap"
                style={{ gridRow: 1, gridColumn: column + 2 }}
              >
                {month.format(Date.parse(day.day))}
              </span>
            ))}
          {cells.map(({ day, level, column, weekday }) => {
            const label = gt`${{ day: full.format(Date.parse(day.day)) }}, ${{ value: format(metricValue(day, metric)) }}`;
            return (
              <SharedTooltipTrigger
                key={day.day}
                label={label}
                render={
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={day.day === selected}
                    tabIndex={day.day === (selected ?? days.at(-1)?.day) ? 0 : -1}
                    className={cn(
                      "h-4 rounded-xs hover:ring-1 hover:ring-inset hover:ring-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-foreground",
                      shades[level],
                    )}
                    style={{ gridRow: weekday + 2, gridColumn: column + 2 }}
                    onClick={() => inspect(day.day)}
                  />
                }
              />
            );
          })}
        </div>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 text-2xs text-muted-foreground">
        {gt`Less`}
        {shades.map((shade) => (
          <span key={shade} className={cn("size-3 rounded-xs", shade)} />
        ))}
        {gt`More`}
      </div>
    </>
  );
}

export function UsageActivityHeatmap({
  analytics,
  hourly,
  pending,
  refreshing,
  metric,
  range,
  onRange,
  onProject,
}: {
  analytics: DashboardAnalytics | null;
  hourly: boolean;
  pending: boolean;
  refreshing: boolean;
  metric: ActivityMetric;
  range: HeatmapRange;
  onRange: (range: HeatmapRange) => void;
  onProject: SelectProject;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [view, setView] = useState<View>("daily");
  const [selected, setSelected] = useState<string | null>(null);
  if (!analytics) return pending ? <Skeleton shape="card" className="h-80" /> : null;
  const { insights, heatmapDays, tokenPeakDay } = analytics;
  const detail = heatmapDays.find((day) => day.day === selected);
  const inspect = (day: string) => setSelected((current) => (current === day ? null : day));
  const peak = metric === "cost" ? insights.peakDay : tokenPeakDay;
  const tokens = formatTokens(insights.totalTokens, locale);
  const cost = formatUsd(insights.totalCostUsd, locale);
  const rate = usageRunRate(
    metric === "cost" ? insights.totalCostUsd : insights.totalTokens,
    analytics.sinceDay,
    analytics.untilDay,
    hourly,
  );
  const metrics = [
    {
      label: metric === "cost" ? gt`Total cost` : gt`Total tokens`,
      value: metric === "cost" ? cost : tokens,
      sub: metric === "cost" ? gt`${{ tokens }} tokens` : cost,
      pace:
        metric === "cost"
          ? gt`${{ daily: formatUsd(rate.daily, locale) }}/day · ~${{ monthly: formatUsd(rate.monthly, locale) }}/mo`
          : gt`${{ daily: formatTokens(rate.daily, locale) }}/day avg`,
    },
    {
      label: gt`Peak day`,
      value: peak ? formatDayShort(peak.day, locale) : "–",
      sub: peak
        ? metric === "cost"
          ? formatUsd(peak.costUsd, locale)
          : formatTokens(peak.totalTokens, locale)
        : "–",
      day: peak?.day,
    },
    {
      label: gt`Current streak`,
      value: formatCount(insights.currentStreakDays, locale),
      sub: gt`Consecutive days`,
    },
    {
      label: gt`Longest streak`,
      value: formatCount(insights.longestStreakDays, locale),
      sub: range === "13w" ? gt`Days in 13 weeks` : gt`Days in 53 weeks`,
    },
    {
      label: gt`Cache hit`,
      composition: true,
      value: formatPercent(insights.cacheHitPercent / 100, 1, locale),
      sub: gt`${{ savings: formatUsd(insights.cacheSavingsUsd, locale) }} saved`,
    },
  ];
  return (
    <section
      className="@container/insights flex min-w-0 flex-col gap-4"
      aria-busy={refreshing}
      aria-label={gt`Usage insights`}
    >
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border @4xl/insights:grid-cols-[max-content_repeat(4,minmax(0,1fr))]">
        {metrics.map(({ label, value, sub, day, pace, composition }) => {
          const content = (
            <>
              <span className="text-xs text-muted-foreground">{label}</span>
              <span className="block text-xl font-medium tabular-nums">{value}</span>
              <span className="block text-xs text-muted-foreground tabular-nums">{sub}</span>
              {pace && <span className="block text-xs whitespace-nowrap tabular-nums">{pace}</span>}
            </>
          );
          const base =
            "flex min-w-0 flex-col justify-center bg-background px-3 py-2.5 text-start wrap-anywhere first:col-span-2 @4xl/insights:first:col-span-1";
          if (composition)
            return (
              <SharedTooltipTrigger
                key={label}
                label={<UsageTokenComposition scope="window" tokens={insights} />}
                render={
                  <div
                    tabIndex={0}
                    role="group"
                    aria-label={label}
                    className={cn(
                      base,
                      "cursor-help focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    )}
                  />
                }
              >
                {content}
              </SharedTooltipTrigger>
            );
          return day ? (
            <button
              key={label}
              type="button"
              aria-pressed={selected === day}
              onClick={() => inspect(day)}
              className={cn(
                base,
                "hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted",
              )}
            >
              {content}
            </button>
          ) : (
            <div key={label} className={base}>
              {content}
            </div>
          );
        })}
      </div>
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {refreshing && (
            <span
              role="status"
              className="text-xs text-muted-foreground"
            >{gt`Updating activity…`}</span>
          )}
          <h2 className="me-auto text-sm font-medium">{gt`Activity`}</h2>
          <ToggleGroup
            aria-label={gt`Activity view`}
            value={[view]}
            onValueChange={([v]) => {
              if (v === "daily" || v === "weekly" || v === "cumulative") setView(v);
            }}
          >
            <Toggle value="daily">{gt`Daily`}</Toggle>
            <Toggle value="weekly">{gt`Weekly`}</Toggle>
            <Toggle value="cumulative">{gt`Cumulative`}</Toggle>
          </ToggleGroup>
          <ToggleGroup
            aria-label={gt`Activity range`}
            value={[range]}
            onValueChange={([r]) => {
              if (r === "13w" || r === "53w") onRange(r);
            }}
          >
            <Toggle value="13w">{gt`13w`}</Toggle>
            <Toggle value="53w">{gt`53w`}</Toggle>
          </ToggleGroup>
        </div>
        <ActivityChart
          days={heatmapDays}
          metric={metric}
          view={view}
          selected={detail?.day ?? null}
          inspect={inspect}
        />
        {detail && (
          <DayDetails day={detail} onClear={() => setSelected(null)} onProject={onProject} />
        )}
      </div>
    </section>
  );
}
