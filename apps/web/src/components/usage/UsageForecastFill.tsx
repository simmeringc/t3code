import type { UsageForecast } from "@t3tools/shared/usageForecast";
import { cn } from "../../lib/utils";

export function UsageForecastFill({
  forecast,
  showUsed,
}: {
  forecast: UsageForecast;
  showUsed: boolean;
}) {
  const { tone, usedPercent: used } = forecast;
  const projected = Math.min(100, Math.max(used, forecast.projectedPercent));
  const solid = showUsed ? used : 100 - projected;
  return (
    <span
      aria-hidden
      className={cn(
        "absolute inset-0 overflow-hidden rounded-[inherit]",
        tone === "red" ? "text-error" : tone === "amber" ? "text-warning" : "text-foreground/75",
      )}
    >
      {solid > 0 && (
        <span
          className="absolute inset-y-0 start-0 bg-current forced-colors:bg-[Highlight]"
          style={{ width: `${solid}%` }}
        />
      )}
      {projected > used && (
        <span
          className="absolute inset-y-0 opacity-80 forced-colors:forced-color-adjust-none"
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
