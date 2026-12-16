import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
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
import { readThreadShell, useProjects } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { metricValue, type ActivityMetric } from "./UsageActivityHeatmap.logic";
import {
  providerBreakdown,
  rankUsage,
  ratio,
  type BreakdownModel,
  type DashboardAnalytics,
  type Model,
  type TokenComposition,
} from "./UsageAnalyticsSection.logic";
import { TOKEN_TYPE_COLORS } from "./usageBreakdown";
import { PROVIDER_PRESENTATION } from "./usageProviders";

// Usage aggregates by project ID or root, without an environment on the aggregate row.
// Reuse the scoped alias when the ID identifies a single workspace.
export function useUsageProjectLabel() {
  const mask = usePrivacyMask();
  const projects = useProjects();
  const ids = new Map<string, string>();
  if (mask.enabled) {
    for (const { id, environmentId } of projects) {
      ids.set(id, ids.has(id) ? id : projectKey({ environmentId, projectId: id }));
    }
  }
  return (label: string, key: string) =>
    key === "__unattributed__" ? label : mask.project(label, ids.get(key) ?? key);
}

type BreakdownProps<Fields extends keyof DashboardAnalytics = keyof DashboardAnalytics> = {
  analytics: Pick<DashboardAnalytics, Fields>;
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

export function UsageProjectBreakdownTable({
  analytics,
  metric,
  onProject,
}: BreakdownProps<"projects" | "activeProjectKey">) {
  const projectLabel = useUsageProjectLabel();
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
            const label = row.unattributed
              ? gt`Unattributed`
              : projectLabel(row.label, row.projectKey);
            const selected = row.projectKey === analytics.activeProjectKey;
            const sortedProviders = row.providers
              .filter((p) => metricValue(p, metric) > 0)
              .toSorted((left, right) =>
                PROVIDER_PRESENTATION[left.provider].label.localeCompare(
                  PROVIDER_PRESENTATION[right.provider].label,
                  undefined,
                  { sensitivity: "base" },
                ),
              );
            const split = row.antigravitySplit;
            const claudeGptValue = cost ? split.claudeGptCostUsd : split.claudeGptTokens;
            const providers = sortedProviders
              .map(
                (p) =>
                  `${PROVIDER_PRESENTATION[p.provider].label} ${format(metricValue(p, metric))}`,
              )
              .join(", ");
            const tooltip =
              claudeGptValue > 0
                ? `${label} · ${providers} (${gt`incl. ${{ amount: format(claudeGptValue) }} AGY 3rd-party`})`
                : `${label} · ${providers}`;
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
                    label={tooltip}
                    render={
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          onProject(row.projectKey, row.unattributed ? label : row.label)
                        }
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
                    className="flex h-1.5 min-w-44 overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={providers}
                  >
                    {sortedProviders.map((p) => (
                      <span
                        key={p.provider}
                        style={{
                          backgroundColor: PROVIDER_PRESENTATION[p.provider].color,
                          width: `${100 * ratio(metricValue(p, metric), metricValue(row, metric))}%`,
                        }}
                      />
                    ))}
                  </div>
                  {sortedProviders.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-2xs text-muted-foreground">
                      {sortedProviders.map((p) => (
                        <span key={p.provider} className="inline-flex items-center gap-1">
                          <span
                            aria-hidden
                            className="size-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: PROVIDER_PRESENTATION[p.provider].color }}
                          />
                          <span>
                            {PROVIDER_PRESENTATION[p.provider].label}{" "}
                            {format(metricValue(p, metric))}
                          </span>
                        </span>
                      ))}
                    </div>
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

export function UsageProviderBreakdownCard({
  analytics,
  models,
  metric,
}: Pick<BreakdownProps, "analytics" | "metric"> & { models: readonly BreakdownModel[] }) {
  const gt = useGT();
  const locale = useLocale();
  const providers = providerBreakdown(models, analytics.providerSessions, metric);
  if (!providers.length) return null;
  const { gemini, claudeGpt } = analytics.antigravitySplit;
  const poolTotal = metricValue(gemini, metric) + metricValue(claudeGpt, metric);
  const formatPool = (pool: typeof gemini) => {
    const amount =
      metric === "cost" ? formatUsd(pool.costUsd, locale) : formatTokens(pool.totalTokens, locale);
    const share = formatPercent(ratio(metricValue(pool, metric), poolTotal), 1, locale);
    return `${amount} (${share})`;
  };
  const showPools =
    providers.some((row) => row.provider === "antigravity") &&
    poolTotal > 0 &&
    (metricValue(claudeGpt, metric) > 0 || claudeGpt.totalTokens > 0);
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3 text-xs tabular-nums">
      <h3 className="text-sm font-medium">
        {metric === "cost" ? gt`Cost by provider` : gt`Tokens by provider`}
      </h3>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        {providers.map(({ provider, share }) => (
          <span
            key={provider}
            style={{
              backgroundColor: PROVIDER_PRESENTATION[provider].color,
              width: `${100 * share}%`,
            }}
          />
        ))}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3">
        {providers.map(({ provider, share, costUsd, totalTokens, sessions, unpriced }) => {
          const { color, label } = PROVIDER_PRESENTATION[provider];
          return (
            <div key={provider} className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 font-medium">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                />
                {label}
                <span className="text-muted-foreground">{formatPercent(share, 1, locale)}</span>
              </div>
              <div className="flex flex-wrap gap-x-3">
                <span>{unpriced ? gt`Unpriced` : formatUsd(costUsd, locale)}</span>
                <span>{gt`${{ tokens: formatTokens(totalTokens, locale) }} tokens`}</span>
                <span>{gt`Sessions: ${{ sessions: formatCount(sessions, locale) }}`}</span>
              </div>
            </div>
          );
        })}
      </div>
      {showPools && (
        <p className="text-muted-foreground">
          {gt`Inside Antigravity: Gemini ${{ gemini: formatPool(gemini) }} · 3rd-party (Claude & GPT) ${{ claude: formatPool(claudeGpt) }}`}
        </p>
      )}
    </section>
  );
}

export function UsageTokenComposition({
  tokens,
  scope,
}: {
  tokens: TokenComposition;
  scope: "model" | "window";
}) {
  const gt = useGT();
  const locale = useLocale();
  const { uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens } = tokens;
  const total = uncachedInputTokens + cachedInputTokens + cacheCreationTokens + outputTokens;
  const rows = [
    {
      label: scope === "model" ? gt({ context: "input tokens" })`Input` : gt`Uncached input`,
      count: uncachedInputTokens,
      color: TOKEN_TYPE_COLORS.input,
    },
    { label: gt`Cache read`, count: cachedInputTokens, color: TOKEN_TYPE_COLORS.cacheRead },
    ...(scope === "window" || cacheCreationTokens > 0
      ? [
          {
            label: gt`Cache write`,
            count: cacheCreationTokens,
            color: TOKEN_TYPE_COLORS.cacheWrite,
          },
        ]
      : []),
    {
      label: gt({ context: "output tokens" })`Output`,
      count: outputTokens,
      color: TOKEN_TYPE_COLORS.output,
    },
  ];
  return (
    <dl className="grid grid-cols-[auto_auto_auto] gap-x-3 gap-y-1 text-xs tabular-nums">
      {rows.map(({ label, count, color }) => (
        <div key={label} className="col-span-3 grid grid-cols-subgrid items-center">
          <dt className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-xs"
              style={{ backgroundColor: color }}
            />
            <span>{label}</span>
          </dt>
          <dd className="text-end">{formatCount(count, locale)}</dd>
          <dd className="text-end">{formatPercent(ratio(count, total), 1, locale)}</dd>
        </div>
      ))}
    </dl>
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
}: BreakdownProps<"sessions" | "activeProjectKey" | "timeZone"> & { hour12: boolean }) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const mask = usePrivacyMask();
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
            const { threadId, environmentId } = row;
            const title = mask.thread(
              row.title,
              threadId ? threadKey({ environmentId, threadId }) : row.sessionId,
            );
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
                    <span className="max-w-32 truncate">
                      {row.projectKey === "__unattributed__"
                        ? row.projectLabel
                        : mask.project(
                            row.projectLabel,
                            row.projectId
                              ? projectKey({ environmentId, projectId: row.projectId })
                              : row.projectKey,
                          )}
                    </span>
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
