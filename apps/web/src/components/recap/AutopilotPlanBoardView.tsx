import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { RegistryContext } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  PlanDocumentSummary,
  RecapGetResult,
  ThreadRecapEntry,
} from "@t3tools/contracts";
import type { AsyncResult, AtomRegistry } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react";
import { FileTextIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { use, useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { useProjects } from "../../state/entities";
import { planBoardEnvironment, usePlanBoard } from "../../state/planBoard";
import { recapEnvironment } from "../../state/recap";
import type { CommandCenterTabContext as Context } from "../../state/recapOverlayStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  boardStateLabels,
  groupBy,
  indexPlanThreads,
  matchesPlanSearch,
  planCard,
  progressLabel,
  resolvePlanDocumentTarget,
  type PlanCard,
} from "./AutopilotPlanBoardView.logic";
import { recapBatches } from "./RecapTriageView.logic";

const statuses = {
  draft: msg("Draft"),
  approved: msg("Approved"),
  in_progress: msg("In progress"),
  blocked: msg("Blocked"),
  done: msg("Done"),
  parked: msg("Parked"),
  unknown: msg("Unknown"),
};
const roles = {
  master: msg("Master"),
  executor: msg("Executor"),
  reviewer: msg("Reviewer"),
  subagent: msg("Subagent"),
  thread: msg("Thread"),
};
const cleanliness = { clean: msg("Clean"), dirty: msg("Dirty"), unknown: msg("Unknown") };

function cachedRecaps(registry: AtomRegistry.AtomRegistry, snapshot: Context["snapshot"]) {
  const entries = new Map<string, ThreadRecapEntry>();
  // Peek without mounting. A registry.get here would request highlights on a cache miss.
  for (const items of Object.values(snapshot.buckets)) {
    for (const batch of recapBatches(items)) {
      const value = registry.getNodes().get(recapEnvironment.get(batch))?.valueOption();
      if (value?._tag !== "Some") continue;
      const result = value.value as AsyncResult.AsyncResult<RecapGetResult, unknown>;
      if (result._tag !== "Success") continue;
      for (const entry of result.value.entries) {
        entries.set(
          scopedThreadKey({ environmentId: batch.environmentId, threadId: entry.threadId }),
          entry,
        );
      }
    }
  }
  return entries;
}

export function AutopilotPlanBoardView({ context }: { context: Context }) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const visible = useDocumentVisible();
  const { snapshot, projectFilter } = context;
  const projects = useProjects().filter(
    (p) =>
      !p.archivedAt &&
      !p.isScratch &&
      (!projectFilter ||
        (p.id === projectFilter.projectId && p.environmentId === projectFilter.environmentId)),
  );
  const groups = groupBy(projects, (p) => p.environmentId);
  const [initialRecaps] = useState(() => cachedRecaps(registry, snapshot));
  const recaps = new Map([...initialRecaps, ...cachedRecaps(registry, snapshot)]);
  const index = indexPlanThreads(snapshot, recaps);
  if (!visible) return null;
  function refresh() {
    for (const id of groups.keys()) {
      if (registry.get(planBoardEnvironment.canReadAtom(id))) {
        registry.update(planBoardEnvironment.refreshTokenAtom(id), (n) => n + 1);
      }
    }
  }
  return (
    <div className="min-h-36 space-y-3 bg-muted/25 p-3 text-sm wrap-anywhere sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost-muted"
          size="xs"
          onClick={context.openRecapSettings}
        >{gt`Plan settings`}</Button>
        <Button variant="outline" size="xs" disabled={!groups.size} onClick={refresh}>
          <RefreshCwIcon />
          {gt`Refresh`}
        </Button>
      </div>
      {!groups.size && (
        <p className="py-8 text-center text-muted-foreground">{gt`No active projects`}</p>
      )}
      {Array.from(groups, ([id, group]) => (
        <EnvironmentBoard
          key={id}
          environmentId={id}
          projects={group}
          context={context}
          index={index}
          showEnvironment={groups.size > 1}
        />
      ))}
    </div>
  );
}

function EnvironmentBoard({
  environmentId,
  projects,
  context,
  index,
  showEnvironment,
}: {
  environmentId: EnvironmentId;
  projects: readonly EnvironmentProject[];
  context: Context;
  index: ReturnType<typeof indexPlanThreads>;
  showEnvironment: boolean;
}) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const visible = projects.slice(0, 20);
  const ids = visible.map((p) => p.id).sort();
  const { canRead, query } = usePlanBoard(environmentId, ids);
  const entries = new Map(query.data?.entries.map((entry) => [entry.projectId, entry]));
  const cards = visible.flatMap((project) => {
    const entry = entries.get(project.id);
    if (!entry) return [];
    const card = planCard(environmentId, entry, project.title, index);
    return matchesPlanSearch(card, context.searchQuery) ? [card] : [];
  });
  return (
    <section className="space-y-3">
      {showEnvironment && (
        <h3 className="text-xs text-muted-foreground">{mask.environment(environmentId)}</h3>
      )}
      {!canRead ? (
        <p>{gt`File access is required to read plans.`}</p>
      ) : query.error ? (
        <p role="alert">{query.error}</p>
      ) : !query.data ? (
        <p role="status">{gt`Loading plans…`}</p>
      ) : !cards.length ? (
        <p>{gt`No matching plans or projects`}</p>
      ) : (
        cards.map((card) => (
          <ProjectCard key={card.project.projectId} card={card} context={context} />
        ))
      )}
      {projects.length > visible.length && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {gt`Showing the first 20 projects. Select another to load its plans.`}
          {projects.slice(20).map((p) => (
            <Button
              key={p.id}
              size="xs"
              variant="outline"
              onClick={() => context.setProjectFilter(scopeProjectRef(environmentId, p.id))}
            >
              <span className="max-w-[50vw] truncate">
                {mask.project(p.title, projectKey(scopeProjectRef(environmentId, p.id)))}
              </span>
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}

function ProjectCard({ card, context }: { card: PlanCard; context: Context }) {
  const m = useMessages();
  const gt = useGT();
  const active = useThreadRouteRef();
  const [expanded, setExpanded] = useState(false);
  const { entry, project, checkouts } = card;
  const mask = usePrivacyMask();
  const showAll = expanded || context.searchQuery.trim() !== "";
  const target = resolvePlanDocumentTarget(
    card.threads.map((t) => t.item),
    project,
    entry.workspaceRoot,
    active,
  );
  return (
    <article className="space-y-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{mask.project(card.title, projectKey(project))}</h3>
        {entry.state !== "plan" && (
          <Badge
            variant={
              entry.state === "inferred" || entry.state === "missing" ? "secondary" : "warning"
            }
          >
            {m(boardStateLabels[entry.state])}
          </Badge>
        )}
        <span className="text-xs text-muted-foreground">
          {mask.path(entry.workspaceRoot, projectKey(project))}
        </span>
      </header>
      {entry.errorDetail && !mask.enabled && (
        <p className="text-xs text-warning-foreground">{entry.errorDetail}</p>
      )}
      {entry.documents.map((doc) => (
        <DocumentRow
          key={doc.id}
          doc={doc}
          open={target ? () => context.openThreadFile(target.threadRef, doc.relativePath) : null}
        />
      ))}
      {checkouts.map(({ path, main, lane, threads }) => (
        <div className="space-y-1.5 border-t pt-2" key={path ?? ""}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <GitBranchIcon className="size-3.5" />
            {lane && (
              <span className="font-medium text-foreground">
                {lane.branch ? mask.branch(lane.branch) : gt`Unknown branch`}
              </span>
            )}
            {main
              ? gt`Project root`
              : path
                ? mask.path(path, projectKey(project), entry.workspaceRoot)
                : gt`Unknown checkout`}
            {lane && (
              <Badge size="sm" variant="outline">
                {m(cleanliness[lane.cleanliness])}
              </Badge>
            )}
          </div>
          {(showAll ? threads : threads.slice(0, 6)).map((thread) => (
            <ThreadRow key={thread.item.threadKey} thread={thread} context={context} />
          ))}
        </div>
      ))}
      {!context.searchQuery.trim() && checkouts.some((checkout) => checkout.threads.length > 6) && (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show fewer threads` : gt`Show all threads`}
        </Button>
      )}
    </article>
  );
}

function ThreadRow({ thread, context }: { thread: PlanCard["threads"][number]; context: Context }) {
  const m = useMessages();
  const gt = useGT();
  const { item, role, parentTitle, hop, slice, failed, stopCard, headline } = thread;
  const mask = usePrivacyMask();
  const working = item.awarenessPhase === "running" || item.awarenessPhase === "starting";
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Button size="xs" variant="secondary" onClick={() => context.openThread(item.threadRef)}>
        <span className="max-w-[min(55vw,28rem)] truncate">
          {mask.thread(item.title, threadKey(item.threadRef))}
        </span>
      </Button>
      <Badge size="sm" variant="outline">
        {m(roles[role])}
      </Badge>
      {hop && <span>{gt`Hop ${{ hop }}`}</span>}
      {slice && <span>{slice}</span>}
      {working && <Badge variant="info">{gt`Working`}</Badge>}
      {item.pendingRequest && (
        <Badge
          variant="warning"
          aria-description={item.pendingRequest.summary ?? undefined}
        >{gt`Pending request`}</Badge>
      )}
      {failed && (
        <Badge
          variant="error"
          aria-description={item.errorSummary ?? undefined}
        >{gt`Failed`}</Badge>
      )}
      {stopCard && <Badge variant="error">{gt`Stop Card`}</Badge>}
      {parentTitle && (
        <span className="max-w-48 truncate">{gt`From ${{ parentTitle: mask.thread(parentTitle, item.parentThreadRef ? threadKey(item.parentThreadRef) : undefined) }}`}</span>
      )}
      {headline && (stopCard || (role === "master" && (failed || item.pendingRequest))) && (
        <span>{headline}</span>
      )}
    </div>
  );
}

function DocumentRow({ doc, open }: { doc: PlanDocumentSummary; open: (() => void) | null }) {
  const m = useMessages();
  const gt = useGT();
  const [showPath, setShowPath] = useState(false);
  const mask = usePrivacyMask();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { done, total } = doc.progress;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          aria-description={mask.path(doc.relativePath)}
          onClick={open ?? (() => setShowPath(true))}
        >
          <FileTextIcon />
          <span className="max-w-[min(50vw,32rem)] truncate">
            {mask.enabled ? gt`Plan` : doc.title}
          </span>
        </Button>
        <Badge
          variant={
            doc.status === "blocked" ? "warning" : doc.status === "done" ? "success" : "secondary"
          }
        >
          {m(statuses[doc.status])}
        </Badge>
        <span className="ml-auto text-xs tabular-nums">{m(progressLabel(doc.progress))}</span>
      </div>
      {done !== null && total !== null && total > 0 && (
        <progress
          aria-label={mask.enabled ? gt`Plan` : doc.title}
          className="block h-1 w-full accent-primary"
          value={done}
          max={total}
        />
      )}
      {!open && showPath && (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
          <span>{gt`No open thread in this checkout`}</span>
          <code>{mask.path(doc.relativePath)}</code>
          <Button variant="outline" size="xs" onClick={() => copyToClipboard(doc.relativePath)}>
            {isCopied ? gt`Copied` : gt`Copy path`}
          </Button>
        </div>
      )}
      {doc.slices.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">{gt`Slices`}</summary>
          <ul className="mt-2 space-y-1">
            {doc.slices.map((slice) => (
              <li key={slice.id} className="flex items-baseline gap-2">
                <span className="text-muted-foreground">{slice.id}</span>
                <span>{mask.enabled ? gt`Slice` : slice.title}</span>
                {slice.status !== "unknown" && (
                  <span className="ml-auto">{m(statuses[slice.status])}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
