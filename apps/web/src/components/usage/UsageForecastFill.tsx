import type { UsageForecast } from "@t3tools/shared/usageForecast";
import { cn } from "../../lib/utils";

export function isUnderPaceLine(forecast: UsageForecast): boolean {
  return (
    forecast.status === "exhausted" ||
    forecast.status === "ahead" ||
    forecast.burst.active ||
    (forecast.elapsedPercent !== null && forecast.usedPercent > forecast.elapsedPercent)
  );
}

export function UsageForecastFill({
  forecast,
  showUsed,
  providerColor,
  surface = "hairline",
}: {
  forecast: UsageForecast;
  showUsed: boolean;
  providerColor?: string | undefined;
  surface?: "hairline" | "bar" | undefined;
}) {
  const { tone, usedPercent: used } = forecast;
  const projected = Math.min(100, Math.max(used, forecast.projectedPercent));
  const solid = showUsed ? used : 100 - projected;
  const isBar = surface === "bar";
  const bright = isUnderPaceLine(forecast);
  const critical = tone === "red";
  return (
    <span
      aria-hidden
      style={!critical && providerColor ? { color: providerColor } : undefined}
      className={cn(
        "absolute inset-0 overflow-hidden rounded-[inherit]",
        critical ? "text-error" : !providerColor && "text-foreground",
      )}
    >
      {solid > 0 && (
        <span
          className={cn(
            "absolute inset-y-0 start-0 bg-current forced-colors:bg-[Highlight]",
            isBar ? (bright ? "opacity-80" : "opacity-35") : bright ? "opacity-100" : "opacity-45",
          )}
          style={{ width: `${solid}%` }}
        />
      )}
      {projected > used && (
        <span
          className={cn(
            "absolute inset-y-0 forced-colors:forced-color-adjust-none",
            isBar ? (bright ? "opacity-95" : "opacity-45") : bright ? "opacity-95" : "opacity-40",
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
