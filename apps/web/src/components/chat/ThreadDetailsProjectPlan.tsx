import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { use } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { usePlanBoard } from "../../state/planBoard";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { boardStateLabels, progressLabel } from "../recap/AutopilotPlanBoardView.logic";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function ThreadDetailsProjectPlan(props: ScopedProjectRef) {
  const enabled = useClientSettings((s) => s.planBoardEnabled);
  const visible = useDocumentVisible();
  const hidden = use(HiddenThreadContext);
  return enabled && visible && !hidden ? <ProjectPlanRow {...props} /> : null;
}

function ProjectPlanRow({ environmentId, projectId }: ScopedProjectRef) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const m = useMessages();
  const { canRead, query } = usePlanBoard(environmentId, [projectId]);
  const entry = query.data?.entries.find((item) => item.projectId === projectId);
  const count = entry?.documents.length ?? 0;
  const doc = entry?.documents[0];
  const summary = !canRead
    ? gt`File access required`
    : query.error
      ? gt`Unavailable`
      : !entry
        ? query.data
          ? gt`No plans`
          : gt`Loading…`
        : entry.state !== "plan"
          ? m(boardStateLabels[entry.state])
          : count > 1
            ? gt`${plural({ count }, { one: part`${{ count }} plan`, other: part`${{ count }} plans` })}`
            : doc && mask.enabled
              ? gt`Plan`
              : (doc?.title ?? gt`No plans`);
  return (
    <ThreadDetailsSection
      headingId="thread-details-project-plan-heading"
      title={gt`Project plan`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <ThreadDetailsControl
        onClick={(event) =>
          useRecapOverlayStore.getState().openOverlay({
            tab: "plans",
            projectFilter: scopeProjectRef(environmentId, projectId),
            returnFocusElement: event.currentTarget,
          })
        }
      >
        <span className="shrink-0">{gt`Project plan`}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
        {doc && count === 1 && doc.progress.total !== null && (
          <span className="tabular-nums">{m(progressLabel(doc.progress))}</span>
        )}
      </ThreadDetailsControl>
    </ThreadDetailsSection>
  );
}
