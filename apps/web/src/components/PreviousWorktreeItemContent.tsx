import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { T } from "gt-react";
import { HistoryIcon } from "lucide-react";

import { MiddleTruncate } from "./ui/middle-truncate";

export function PreviousWorktreeItemContent({ branch }: { branch: string | null }) {
  const mask = usePrivacyMask();
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <HistoryIcon className="mt-1 size-3" />
      <span className="flex min-w-0 flex-col">
        <span>
          <T>Previous worktree</T>
        </span>
        {branch ? (
          <span className="min-w-0 text-xs text-muted-foreground">
            <MiddleTruncate value={mask.branch(branch)} />
          </span>
        ) : null}
      </span>
    </span>
  );
}
