import type { UsageTokenTotals } from "@t3tools/contracts";
import {
  isModelCostUnknown,
  splitOutputTokens,
  type CategoryCost,
  type ModelTotals,
  type SpeedCost,
} from "@t3tools/shared/usageMerge";
import { formatDateTimeShort, formatHourShort } from "@t3tools/shared/usageFormat";

import { msg } from "gt-react";

import type { ShareSegment } from "./UsageShareBar";

// A 24-hour window across spring-forward opens and closes on the same wall hour; date those two rows.
export function breakdownHourLabel(
  hourStart: string,
  hours: readonly string[],
  timeZone: string,
  hour12: boolean,
  locale?: string,
) {
  const label = (hour: string) => formatHourShort(hour, timeZone, hour12, locale);
  const first = hours[0];
  const last = hours.at(-1);
  const endsCollide =
    first !== undefined && last !== undefined && first !== last && label(first) === label(last);
  return endsCollide && (hourStart === first || hourStart === last)
    ? formatDateTimeShort(hourStart, timeZone, hour12, locale)
    : label(hourStart);
}

/** Returns null without input; cache writes count as misses because input was fully processed. */
export function cacheHitRate({ tokens }: ModelTotals): number | null {
  const input = tokens.uncachedInputTokens + tokens.cachedInputTokens + tokens.cacheCreationTokens;
  return input === 0 ? null : tokens.cachedInputTokens / input;
}

/** Effective USD per million priced tokens, or `null` when none were priced. */
export function costPerMillionTokens(model: ModelTotals): number | null {
  const pricedTokens = model.totalTokens - model.unpricedTokens;
  return pricedTokens <= 0 || isModelCostUnknown(model)
    ? null
    : (model.costUsd / pricedTokens) * 1_000_000;
}

const ink = (percent: number) =>
  `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`;

export const TOKEN_TYPE_COLORS = {
  input: "color-mix(in oklab, var(--info) 75%, var(--muted-foreground))",
  cacheRead: "color-mix(in oklab, var(--success) 75%, var(--muted-foreground))",
  cacheWrite: "color-mix(in oklab, var(--working) 65%, var(--muted-foreground))",
  thinking: "color-mix(in oklab, var(--warning) 65%, var(--muted-foreground))",
  output: "color-mix(in oklab, var(--working) 85%, var(--foreground))",
  other: ink(44),
} as const;

export function costTypeSegments(cost: CategoryCost): readonly ShareSegment[] {
  return [
    {
      label: msg({ context: "input tokens" })`Input`,
      value: cost.input,
      color: TOKEN_TYPE_COLORS.input,
    },
    { label: msg("Cache read"), value: cost.cacheRead, color: TOKEN_TYPE_COLORS.cacheRead },
    { label: msg("Cache write"), value: cost.cacheWrite, color: TOKEN_TYPE_COLORS.cacheWrite },
    { label: msg("Output"), value: cost.output, color: TOKEN_TYPE_COLORS.output },
    {
      label: msg("Other"),
      value: cost.unsplit >= 0.005 ? cost.unsplit : 0,
      color: TOKEN_TYPE_COLORS.other,
    },
  ];
}

export function tokenTypeSegments(tokens: UsageTokenTotals): readonly ShareSegment[] {
  const { thinking, otherOutput } = splitOutputTokens(tokens);
  return [
    {
      label: msg({ context: "input tokens" })`Input`,
      value: tokens.uncachedInputTokens,
      color: TOKEN_TYPE_COLORS.input,
    },
    {
      label: msg("Cache read"),
      value: tokens.cachedInputTokens,
      color: TOKEN_TYPE_COLORS.cacheRead,
    },
    {
      label: msg("Cache write"),
      value: tokens.cacheCreationTokens,
      color: TOKEN_TYPE_COLORS.cacheWrite,
    },
    { label: msg("Thinking"), value: thinking, color: TOKEN_TYPE_COLORS.thinking },
    {
      label: thinking > 0 ? msg("Other output") : msg("Output"),
      value: otherOutput,
      color: TOKEN_TYPE_COLORS.output,
    },
  ];
}

export function speedCostSegments(cost: SpeedCost): readonly ShareSegment[] {
  return [
    { label: msg("Standard"), value: cost.standard, color: ink(34) },
    { label: msg("Fast"), value: cost.fast, color: ink(66) },
    { label: msg("Ultrafast"), value: cost.ultrafast, color: ink(100) },
  ];
}
