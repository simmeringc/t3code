import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatCount,
  formatDateTimeShort,
  formatPercent,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { metricValue, type ActivityMetric } from "./UsageActivityHeatmap.logic";
import {
  rankUsage,
  ratio,
  type DashboardAnalytics,
  type Model,
} from "./UsageAnalyticsSection.logic";
import { PROVIDER_PRESENTATION } from "./usageProviders";

type BreakdownProps = {
  analytics: DashboardAnalytics;
  metric: ActivityMetric;
  onProject: (key: string, label: string) => void;
};

function BurningNow() {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Burning now`}
      render={<span className="relative z-10 size-2 shrink-0 rounded-full bg-working" />}
    >
      <span className="sr-only">{gt`Burning now`}</span>
    </SharedTooltipTrigger>
  );
}

function BreakdownHeader({ columns, left }: { columns: string[]; left: number }) {
  return (
    <thead>
      <tr className="border-b text-xs text-muted-foreground">
        {columns.map((title, index) => (
          <th
            key={title}
            scope="col"
            className={cn("px-2 py-2 font-normal", index < left && "text-start")}
          >
            {title}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function EmptyRow({ columns }: { columns: number }) {
  const gt = useGT();
  return (
    <tr>
      <td
        colSpan={columns}
        className="py-6 text-center text-muted-foreground"
      >{gt`No activity in this window.`}</td>
    </tr>
  );
}

export function UsageProjectBreakdownTable({ analytics, metric, onProject }: BreakdownProps) {
  const gt = useGT();
  const locale = useLocale();
  const cost = metric === "cost";
  const format = (value: number) => (cost ? formatUsd(value, locale) : formatTokens(value, locale));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-end text-sm whitespace-nowrap tabular-nums">
        <BreakdownHeader
          left={2}
          columns={[
            gt`Project`,
            gt`Provider mix`,
            gt`Sessions`,
            gt`Cache hit`,
            gt`Cost`,
            gt`Share`,
            gt`Tokens`,
          ]}
        />
        <tbody>
          {!analytics.projects.length && <EmptyRow columns={7} />}
          {rankUsage(analytics.projects, metric).map((row) => {
            const label = row.unattributed ? gt`Unattributed` : row.label;
            const selected = row.projectKey === analytics.activeProjectKey;
            const split = row.antigravitySplit;
            const gemini = format(cost ? split.geminiCostUsd : split.geminiTokens);
            const claude = format(cost ? split.claudeGptCostUsd : split.claudeGptTokens);
            const providers = row.providers
              .map(
                (p) =>
                  `${PROVIDER_PRESENTATION[p.provider].label} ${format(metricValue(p, metric))}`,
              )
              .join(", ");
            return (
              <tr
                key={row.projectKey}
                className={cn(
                  "relative border-b border-border/50 hover:bg-muted/50 has-focus-visible:bg-muted [&>td]:px-2 [&>td]:py-2.5",
                  selected && "bg-working/10",
                )}
              >
                <td className="text-start">
                  <SharedTooltipTrigger
                    label={`${label} · ${providers}`}
                    render={
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onProject(row.projectKey, label)}
                        className="flex items-center gap-1.5 text-start font-medium after:absolute after:inset-0"
                      />
                    }
                  >
                    {row.burningNow && <BurningNow />}
                    <span className="max-w-52 truncate">{label}</span>
                  </SharedTooltipTrigger>
                </td>
                <td className="text-start">
                  <div
                    className="flex h-1.5 min-w-28 overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={providers}
                  >
                    {row.providers.map((p) => (
                      <span
                        key={p.provider}
                        style={{
                          backgroundColor: PROVIDER_PRESENTATION[p.provider].color,
                          width: `${100 * ratio(metricValue(p, metric), metricValue(row, metric))}%`,
                        }}
                      />
                    ))}
                  </div>
                  {row.providers.some((p) => p.provider === "antigravity") && (
                    <div className="mt-1 text-2xs text-muted-foreground">{gt`AGY: Gemini ${{ gemini }} / Claude/GPT ${{ claude }}`}</div>
                  )}
                </td>
                <td>{formatCount(row.sessions, locale)}</td>
                <td>
                  {row.estimatedCacheHit && "≈"}
                  {formatPercent(row.cacheHitPercent / 100, 1, locale)}
                </td>
                <td>{formatUsd(row.costUsd, locale)}</td>
                <td className="text-muted-foreground">
                  {formatPercent(cost ? row.costShare : row.tokenShare, 1, locale)}
                </td>
                <td>{formatTokens(row.totalTokens, locale)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {analytics.projects.some((r) => r.estimatedCacheHit) && (
        <p className="py-2 text-xs text-muted-foreground">{gt`Approximate cache rates across environments are weighted by total tokens.`}</p>
      )}
    </div>
  );
}

export function UsageAntigravitySplitCard({
  analytics,
  metric,
}: Pick<BreakdownProps, "analytics" | "metric">) {
  const gt = useGT();
  const locale = useLocale();
  const { gemini, claudeGpt } = analytics.antigravitySplit;
  if (!gemini.models.length && !claudeGpt.models.length) return null;
  const total = metricValue(gemini, metric) + metricValue(claudeGpt, metric);
  const pools = [
    { pool: gemini, name: gt`Gemini`, color: "bg-working-foreground" },
    { pool: claudeGpt, name: gt`Claude/GPT`, color: "bg-info" },
  ].map((row) => ({ ...row, share: ratio(metricValue(row.pool, metric), total) }));
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <ProviderInstanceIcon
          driverKind={PROVIDER_PRESENTATION.antigravity.driverKind}
          displayName={PROVIDER_PRESENTATION.antigravity.label}
          iconClassName="size-4"
        />
        {gt`Antigravity`}
      </h3>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        {pools.map(({ name, color, share }) => (
          <span key={name} className={color} style={{ width: `${100 * share}%` }} />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 tabular-nums">
        {pools.map(({ pool, name, share, color }) => (
          <div key={name} className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 font-medium">
              <span className={cn("size-2 rounded-full", color)} />
              {name}
              <span className="text-muted-foreground">{formatPercent(share, 1, locale)}</span>
            </div>
            <div className="flex flex-wrap gap-x-3">
              <span>{formatUsd(pool.costUsd, locale)}</span>
              <span>{gt`${{ tokens: formatTokens(pool.totalTokens, locale) }} tokens`}</span>
              <span>{gt`Sessions: ${{ sessions: formatCount(pool.sessions, locale) }}`}</span>
            </div>
            <div className="text-muted-foreground wrap-anywhere">{pool.models.join(", ")}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function UsageModelDeltaBadge({ model, metric }: { model: Model; metric: ActivityMetric }) {
  const gt = useGT();
  const locale = useLocale();
  const delta = metric === "cost" ? model.costDeltaPercent : model.tokensDeltaPercent;
  if (delta === null) return null;
  const previous =
    metric === "cost"
      ? new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: 8,
        }).format(model.previousCostUsd)
      : gt`${{ tokens: formatCount(model.previousTotalTokens, locale) }} tokens`;
  const label = gt`Previous period: ${{ previous }}`;
  const change = new Intl.NumberFormat(locale, {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  }).format(delta / 100);
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          className={cn(
            "relative z-10 whitespace-nowrap text-xs tabular-nums",
            delta > 0
              ? "text-warning-foreground"
              : delta < 0
                ? "text-success-foreground"
                : "text-muted-foreground",
          )}
        />
      }
    >
      {delta > 0 ? "↑ " : delta < 0 ? "↓ " : ""}
      {change}
      <span className="sr-only">{label}</span>
    </SharedTooltipTrigger>
  );
}

export function UsageSessionBreakdownTable({
  analytics,
  metric,
  onProject,
  hour12,
}: BreakdownProps & { hour12: boolean }) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-end text-sm whitespace-nowrap tabular-nums">
        <caption className="pb-2 text-start text-xs text-muted-foreground">{gt`Top 25 sessions by cost`}</caption>
        <BreakdownHeader
          left={3}
          columns={[
            gt`Session`,
            gt`Project`,
            gt`Model`,
            gt`Cache hit`,
            gt`Cost`,
            gt`Tokens`,
            gt`Last activity`,
            gt`Thread`,
          ]}
        />
        <tbody>
          {!analytics.sessions.length && <EmptyRow columns={8} />}
          {rankUsage(analytics.sessions, metric).map((row) => {
            const { threadId, environmentId, title } = row;
            const provider = PROVIDER_PRESENTATION[row.provider];
            return (
              <tr
                key={JSON.stringify([environmentId, row.provider, row.sessionId])}
                className="border-b border-border/50 hover:bg-muted/50 [&>td]:px-2 [&>td]:py-2"
              >
                <td className="text-start">
                  <div className="flex items-center gap-1.5">
                    {row.burningNow && <BurningNow />}
                    <SharedTooltipTrigger
                      label={title}
                      render={<span className="max-w-52 truncate" />}
                    >
                      {title}
                    </SharedTooltipTrigger>
                  </div>
                </td>
                <td className="text-start">
                  <Button
                    variant="secondary"
                    size="xs-pill"
                    aria-pressed={row.projectKey === analytics.activeProjectKey}
                    onClick={() => onProject(row.projectKey, row.projectLabel)}
                  >
                    <span className="max-w-32 truncate">{row.projectLabel}</span>
                  </Button>
                </td>
                <td className="text-start">
                  <div className="flex items-center gap-1.5">
                    <ProviderInstanceIcon
                      driverKind={provider.driverKind}
                      displayName={provider.label}
                      iconClassName="size-3.5"
                    />
                    <span className="max-w-44 truncate">{row.primaryModel}</span>
                  </div>
                </td>
                <td>{formatPercent(row.cacheHitPercent / 100, 1, locale)}</td>
                <td>{formatUsd(row.costUsd, locale)}</td>
                <td>{formatTokens(row.totalTokens, locale)}</td>
                <td className="text-xs text-muted-foreground">
                  {formatDateTimeShort(row.lastActivityAt, analytics.timeZone, hour12, locale)}
                </td>
                <td>
                  {threadId !== null && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={gt`Open thread ${{ title }}`}
                      onClick={() => {
                        const ref = scopeThreadRef(environmentId, threadId);
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(
                            resolveThreadOpenRoute(ref, readThreadShell(ref), false),
                          ),
                          replace: true,
                        });
                      }}
                    >
                      <ArrowUpRightIcon aria-hidden />
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
