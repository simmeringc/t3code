import type { UsageForecast } from "@t3tools/shared/usageForecast";
import { cn } from "../../lib/utils";

export function UsageForecastFill({
  forecast,
  showUsed,
  calmColor,
  surface = "hairline",
}: {
  forecast: UsageForecast;
  showUsed: boolean;
  calmColor?: string | undefined;
  surface?: "hairline" | "bar" | undefined;
}) {
  const { tone, usedPercent: used } = forecast;
  const projected = Math.min(100, Math.max(used, forecast.projectedPercent));
  const solid = showUsed ? used : 100 - projected;
  const isBar = surface === "bar";
  return (
    <span
      aria-hidden
      style={tone === "calm" && calmColor ? { color: calmColor } : undefined}
      className={cn(
        "absolute inset-0 overflow-hidden rounded-[inherit]",
        tone === "red"
          ? "text-error"
          : tone === "amber"
            ? "text-warning"
            : !calmColor && "text-foreground/75",
      )}
    >
      {solid > 0 && (
        <span
          className={cn(
            "absolute inset-y-0 start-0 bg-current forced-colors:bg-[Highlight]",
            isBar && "opacity-60",
          )}
          style={{ width: `${solid}%` }}
        />
      )}
      {projected > used && (
        <span
          className={cn(
            "absolute inset-y-0 forced-colors:forced-color-adjust-none",
            isBar ? "opacity-85" : "opacity-80",
          )}
          style={{
            insetInlineStart: `${solid}%`,
            width: `${projected - used}%`,
            backgroundImage:
              "repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 50%)",
            backgroundSize: "7px 7px",
          }}
        />
      )}
    </span>
  );
}
