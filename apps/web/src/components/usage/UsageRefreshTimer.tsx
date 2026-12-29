import { useGT } from "gt-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { formatUsageRefreshCountdown } from "./useAmbientUsageLimitsPolling";

/** Counts down to the next automatic limits refresh. Kept small because it renders every second. */
export function UsageRefreshTimer({
  nextAt,
  refreshing,
}: {
  readonly nextAt: number | null;
  readonly refreshing: boolean;
}) {
  const gt = useGT();
  const now = useNowSecond();
  if (!refreshing && nextAt === null) return null;
  return (
    <span role="timer" className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
      {refreshing || nextAt === null
        ? gt`Updating…`
        : gt`Next update ${{ time: formatUsageRefreshCountdown(nextAt - now) }}`}
    </span>
  );
}
