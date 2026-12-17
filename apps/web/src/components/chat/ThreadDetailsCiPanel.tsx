import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import type {
  CiGetRepoStatusResult,
  CiRerunFailedJobsResult,
  RepoCiRepositoryIdentity,
  RepoCiStatusState,
  RepoCiWorkflowRun,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { use, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import { useDocumentVisible } from "~/hooks/useDocumentVisible";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { useClientSettings } from "~/hooks/useSettings";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { ensureLocalApi } from "~/localApi";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { repoCiEnvironment } from "~/state/repoCi";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp } from "~/timestampFormat";
import { GitHubIcon } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { HiddenThreadContext } from "./backgroundThread";
import { DisclosureIcon, ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  branchGroups,
  canRetry,
  CI_IDLE_MS,
  ciInterval,
  deploymentLink,
  isActive,
  isCiLink,
} from "./ThreadDetailsCiPanel.logic";

type Checkout = ScopedProjectRef & { worktreePath: string | null };
type RunProps = {
  checkout: Checkout;
  repository: RepoCiRepositoryIdentity;
  run: RepoCiWorkflowRun;
  refresh: () => void;
};

function checkoutInput({ projectId, worktreePath }: Checkout) {
  return { projectId, ...(worktreePath ? { worktreePath } : {}) };
}

function useCiPolling(enabled: boolean, interval: number, refresh: () => void) {
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the owner's timer on hide, disconnect or a cadence change
  useEffect(() => {
    if (!enabled) return;
    const timer = view.setInterval(refresh, interval);
    return () => view.clearInterval(timer);
  }, [enabled, interval, refresh, view]);
}

function useOpenCiLink() {
  const gt = useGT();
  return (url: string) => {
    if (!isCiLink(url)) return;
    void ensureLocalApi()
      .shell.openExternal(url)
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Unable to open link.` });
      });
  };
}

const labels = new Map([
  ["success", msg("Passed")],
  ["failure", msg("Failed")],
  ["error", msg("Error")],
  ["timed_out", msg("Timed out")],
  ["cancelled", msg("Cancelled")],
  ["queued", msg("Queued")],
  ["in_progress", msg("Running")],
  ["waiting", msg("Waiting")],
  ["requested", msg("Requested")],
  ["pending", msg("Pending")],
  ["inactive", msg("Inactive")],
  ["skipped", msg("Skipped")],
  ["neutral", msg("Neutral")],
  ["action_required", msg("Action required")],
  ["completed", msg("Completed")],
  ["stale", msg("Stale")],
]);

function Status({ value }: { value: string }) {
  const m = useMessages();
  const tone =
    value === "success"
      ? "text-success-foreground"
      : canRetry(value) || value === "error"
        ? "text-destructive"
        : isActive(value)
          ? "text-working-foreground"
          : "text-muted-foreground";
  return (
    <span className={`shrink-0 text-xs ${tone}`}>{m(labels.get(value) ?? msg("Unknown"))}</span>
  );
}

function Notice({ state, resetAt }: { state: RepoCiStatusState; resetAt?: string | null }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  if (state === "unauthenticated") return gt`Sign in to GitHub to see CI status.`;
  if (state === "rate_limited") {
    return resetAt
      ? gt`Rate limit resets at ${{ time: formatShortTimestamp(resetAt, timestampFormat) }}.`
      : gt`GitHub rate limit reached.`;
  }
  if (state === "unavailable") return gt`GitHub is unavailable.`;
  return gt`Could not load CI status.`;
}

function Hint({ children }: { children: React.ReactNode }) {
  return <div className="wrap-anywhere px-2.5 py-1 text-xs text-muted-foreground">{children}</div>;
}

export function ThreadDetailsCiPanel(checkout: Checkout) {
  const visible = useDocumentVisible();
  const hidden = use(HiddenThreadContext);
  const connected = useEnvironment(checkout.environmentId)?.connection.phase === "connected";
  const canRead = useAtomValue(repoCiEnvironment.canReadAtom(checkout.environmentId));
  return visible && !hidden && connected && canRead ? (
    <RepoStatus
      key={JSON.stringify([checkout.environmentId, checkout.projectId, checkout.worktreePath])}
      checkout={checkout}
    />
  ) : null;
}

function GitHubLinkIcon() {
  return (
    <span aria-hidden data-github-link-icon="" className="relative inline-flex size-4 shrink-0">
      <GitHubIcon className="mx-0 size-3.5 self-end" />
      <ArrowUpRightIcon className="absolute -end-1 -top-0.5 mx-0 size-2.5" />
    </span>
  );
}

function RepoStatus({ checkout }: { checkout: Checkout }) {
  const gt = useGT();
  const router = useRouter();
  const registry = use(RegistryContext);
  const { environmentId } = checkout;
  const polling = useClientSettings((s) => s.ciStatusPollingEnabled);
  const includeDeployments = useClientSettings((s) => s.ciStatusShowDeployments);
  const showOthers = useClientSettings((s) => s.ciStatusShowOtherRepos);
  const [panelOpen, setPanelOpen] = useLocalStorage(
    "t3code:ci-status:open:v1",
    false,
    Schema.Boolean,
  );
  const [expanded, setExpanded] = useLocalStorage(
    "t3code:ci-status:other-repos-open:v1",
    false,
    Schema.Boolean,
  );
  const otherRefreshRef = useRef<{ forceRefresh: () => void } | null>(null);
  const repoStatusAtom = repoCiEnvironment.repoStatus({
    environmentId,
    input: { ...checkoutInput(checkout), includeDeployments },
  });
  const query = useEnvironmentQuery(repoStatusAtom);
  const status = query.data;
  const repository = status?.repository;
  const hiddenRepo =
    status?.state === "not_github" || (status?.state === "ok" && !repository && !query.error);
  useCiPolling(
    panelOpen && polling && !hiddenRepo && !query.isPending,
    ciInterval(status),
    query.refresh,
  );
  const open = useOpenCiLink();
  if (hiddenRepo) return null;

  const toggleExpanded = () => setExpanded(!expanded);
  const refresh = () => {
    repoCiEnvironment.forceRefresh(registry, repoStatusAtom);
    if (panelOpen && showOthers && repository && expanded) {
      otherRefreshRef.current?.forceRefresh();
    }
  };
  const empty =
    status?.state === "ok" &&
    !query.error &&
    !status.currentBranchRuns.length &&
    !status.defaultBranchRuns.length &&
    !(includeDeployments && status.deployments.length);
  const otherLabel = gt`Other repos`;
  const github = gt`Open in GitHub`;
  const settings = gt`CI & deploys settings`;
  const refreshLabel = gt`Refresh CI status`;
  return (
    <div role="region" aria-label={gt`CI & deploys`}>
      <div className="flex min-h-8 items-center gap-1 pe-1">
        <h3 className="min-w-0 flex-1">
          <ThreadDetailsControl aria-expanded={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
            <DisclosureIcon open={panelOpen} />
            <span className="truncate text-xs">{gt`CI & deploys`}</span>
          </ThreadDetailsControl>
        </h3>
        {(empty || query.isPending) && (
          <span className="truncate text-2xs text-muted-foreground">
            {empty ? gt`No runs` : gt`Loading…`}
          </span>
        )}
        {repository && isCiLink(repository.repositoryUrl) && (
          <ThreadDetailsControl
            part="icon"
            aria-label={github}
            title={github}
            onClick={() => open(repository.repositoryUrl)}
          >
            <GitHubLinkIcon />
          </ThreadDetailsControl>
        )}
        <ThreadDetailsControl
          part="icon"
          tone="muted"
          aria-label={refreshLabel}
          title={refreshLabel}
          disabled={query.isPending}
          onClick={refresh}
        >
          <RefreshCwIcon />
        </ThreadDetailsControl>
        <ThreadDetailsControl
          part="icon"
          tone="muted"
          aria-label={settings}
          title={settings}
          onClick={() => void router.navigate({ to: "/settings/diffs", hash: "ci-status" })}
        >
          <SettingsIcon />
        </ThreadDetailsControl>
      </div>
      {panelOpen && (
        <div data-thread-details-repository-overflow>
          {query.error ? (
            <Hint>
              <Notice state="error" />
            </Hint>
          ) : status && status.state !== "ok" ? (
            <Hint>
              <Notice state={status.state} resetAt={status.rateLimitResetAt} />
            </Hint>
          ) : null}
          {!query.error && status && repository && !empty && status.state === "ok" && (
            <ThisRepo
              checkout={checkout}
              status={status}
              repository={repository}
              refresh={refresh}
              includeDeployments={includeDeployments}
            />
          )}
          {showOthers && repository && (
            <ThreadDetailsControl tone="muted" aria-expanded={expanded} onClick={toggleExpanded}>
              <DisclosureIcon open={expanded} />
              <span className="truncate">{otherLabel}</span>
            </ThreadDetailsControl>
          )}
          {showOthers && repository && expanded && (
            <OtherRepos checkout={checkout} polling={polling} refreshRef={otherRefreshRef} />
          )}
        </div>
      )}
    </div>
  );
}

function ThisRepo({
  checkout,
  status,
  repository,
  refresh,
  includeDeployments,
}: {
  checkout: Checkout;
  status: CiGetRepoStatusResult;
  repository: RepoCiRepositoryIdentity;
  refresh: () => void;
  includeDeployments: boolean;
}) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const open = useOpenCiLink();
  const groups = branchGroups(status);
  return (
    <>
      <Hint>
        {gt`This repo`} · {mask.repo(repository.fullName)}
      </Hint>
      {groups.map(({ branch, runs }) => (
        <div key={branch}>
          {branch && status.defaultBranch !== status.currentBranch && (
            <Hint>{mask.branch(branch)}</Hint>
          )}
          {runs.map((run) => (
            <Workflow
              key={`${repository.repositoryUrl}:${run.id}:${run.runAttempt}:${run.headSha}`}
              checkout={checkout}
              repository={repository}
              run={run}
              refresh={refresh}
            />
          ))}
        </div>
      ))}
      {includeDeployments && status.deployments.length > 0 && (
        <>
          <Hint>{gt`Deployments`}</Hint>
          {status.deployments.map((deployment) => {
            const url = deploymentLink(deployment);
            const host = url && new URL(url).host;
            const name = mask.environment(deployment.environment);
            const content = (
              <>
                <span className="flex-1 truncate">{name}</span>
                <Status value={deployment.state} />
              </>
            );
            return url ? (
              <ThreadDetailsControl
                key={deployment.id}
                onClick={() => open(url)}
                title={mask.url(url)}
              >
                {content}
                {host === repository.host || host === "github.com" ? (
                  <GitHubLinkIcon />
                ) : (
                  <ArrowUpRightIcon />
                )}
              </ThreadDetailsControl>
            ) : (
              <div key={deployment.id} className="flex min-h-8 items-center gap-2 px-2.5 text-xs">
                {content}
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

function OtherRepos({
  checkout: { environmentId, projectId },
  polling,
  refreshRef,
}: {
  checkout: Checkout;
  polling: boolean;
  refreshRef: Ref<{ forceRefresh: () => void }>;
}) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const open = useOpenCiLink();
  const registry = use(RegistryContext);
  const allReposAtom = repoCiEnvironment.allReposStatus({
    environmentId,
    input: { excludeProjectId: projectId },
  });
  const query = useEnvironmentQuery(allReposAtom);
  useImperativeHandle(refreshRef, () => ({
    forceRefresh: () => repoCiEnvironment.forceRefresh(registry, allReposAtom),
  }));
  useCiPolling(polling && !query.isPending, CI_IDLE_MS, query.refresh);
  if (query.error) return <Hint>{gt`Could not load other repos.`}</Hint>;
  if (!query.data) return <Hint>{gt`Loading…`}</Hint>;
  if (!query.data.repos.length) return <Hint>{gt`No other GitHub repos.`}</Hint>;
  return (
    <>
      {query.data.repos.map(({ repository, projectId, projectTitle, latestRun, state }) => {
        const project = mask.project(projectTitle, projectKey({ environmentId, projectId }));
        const repo = mask.repo(repository.fullName);
        return (
          <ThreadDetailsControl
            key={repository.repositoryUrl}
            title={project}
            onClick={() => open(repository.repositoryUrl)}
          >
            <span className="min-w-0 flex-1 truncate">{repo}</span>
            {state !== "ok" ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                {state === "rate_limited"
                  ? gt`Rate limited`
                  : state === "unauthenticated"
                    ? gt`Sign in`
                    : gt`Unavailable`}
              </span>
            ) : latestRun ? (
              <Status value={latestRun.conclusion ?? latestRun.status} />
            ) : (
              <span className="shrink-0 text-xs text-muted-foreground">{gt`No runs`}</span>
            )}
            <GitHubLinkIcon />
          </ThreadDetailsControl>
        );
      })}
      {query.data.capped && <Hint>{gt`Showing the first 15 repos.`}</Hint>}
    </>
  );
}

function Workflow(props: RunProps) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const [open, setOpen] = useState(false);
  const { run } = props;
  const workflow = mask.enabled ? gt`Workflow` : run.workflowName || run.name || gt`Workflow`;
  const label = gt`${{ workflow }} #${{ number: run.runNumber }}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<ThreadDetailsControl />}
        title={mask.enabled ? label : run.displayTitle}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <Status value={run.conclusion ?? run.status} />
      </PopoverTrigger>
      <PopoverPopup width="md" padding="compact" side="left" align="start">
        {open && <RunDetails {...props} label={label} />}
      </PopoverPopup>
    </Popover>
  );
}

function RunDetails({ checkout, repository, run, refresh, label }: RunProps & { label: string }) {
  const gt = useGT();
  const mask = usePrivacyMask();
  const open = useOpenCiLink();
  const { environmentId } = checkout;
  const canRerun = useAtomValue(repoCiEnvironment.canRerunAtom(environmentId));
  const { data, error } = useEnvironmentQuery(
    repoCiEnvironment.runJobs({
      environmentId,
      input: { ...checkoutInput(checkout), runId: run.id },
    }),
  );
  const url = run.htmlUrl;
  return (
    <div className="space-y-2 text-xs wrap-anywhere">
      <PopoverTitle>{label}</PopoverTitle>
      {!mask.enabled && run.displayTitle && (
        <p className="text-muted-foreground">{run.displayTitle}</p>
      )}
      {error ? (
        <p>{gt`Could not load jobs.`}</p>
      ) : !data ? (
        <p>{gt`Loading jobs…`}</p>
      ) : (
        <>
          {!data.jobs.length && <p>{gt`No jobs yet.`}</p>}
          {data.jobs.map((job, index) => (
            <div key={job.id}>
              <div className="flex justify-between gap-2">
                <span>{mask.enabled ? gt`Job ${{ number: index + 1 }}` : job.name}</span>
                <Status value={job.conclusion ?? job.status} />
              </div>
              {job.steps
                .filter((step) => canRetry(step.conclusion) || isActive(step.status))
                .map((step) => (
                  <div
                    key={step.number}
                    className="flex justify-between gap-2 ps-3 text-muted-foreground"
                  >
                    <span>{mask.enabled ? gt`Step ${{ number: step.number }}` : step.name}</span>
                    <Status value={step.conclusion ?? step.status} />
                  </div>
                ))}
            </div>
          ))}
          {(data.truncated || data.totalCount > data.jobs.length) && (
            <p>{gt`Showing ${{ shown: data.jobs.length }} of ${{ total: data.totalCount }} jobs.`}</p>
          )}
        </>
      )}
      {isCiLink(url) && (
        <Button size="xs" variant="outline" onClick={() => open(url)}>
          {gt`Open run on GitHub`}
          <GitHubLinkIcon />
        </Button>
      )}
      {canRerun && canRetry(run.conclusion) && (
        <Rerun
          checkout={checkout}
          repository={repository}
          run={run}
          refresh={refresh}
          label={label}
        />
      )}
    </div>
  );
}

const outcomes = {
  accepted: msg("GitHub accepted the rerun."),
  denied: msg("GitHub denied the rerun."),
  stale: msg("The run changed. Refresh and check the latest attempt."),
  failed: msg("Could not confirm the rerun. Check GitHub before retrying."),
};

function Rerun({ checkout, repository, run, refresh, label }: RunProps & { label: string }) {
  const gt = useGT();
  const m = useMessages();
  const mask = usePrivacyMask();
  const rerun = useAtomCommand(repoCiEnvironment.rerunFailedJobs, { reportFailure: false });
  const [state, setState] = useState<
    "idle" | "confirm" | "pending" | CiRerunFailedJobsResult["outcome"]
  >("idle");
  async function submit() {
    if (state !== "confirm") return;
    setState("pending");
    const result = await rerun({
      environmentId: checkout.environmentId,
      input: {
        ...checkoutInput(checkout),
        runId: run.id,
        runAttempt: run.runAttempt,
        headSha: run.headSha,
      },
    });
    const outcome = result._tag === "Success" ? result.value.outcome : "failed";
    setState(outcome);
    if (outcome === "accepted") refresh();
  }
  if (state === "idle")
    return (
      <div>
        <Button
          variant="outline"
          size="xs"
          onClick={() => setState("confirm")}
        >{gt`Re-run failed`}</Button>
      </div>
    );
  if (state !== "confirm" && state !== "pending") return <p role="status">{m(outcomes[state])}</p>;
  return (
    <div className="space-y-2 border-t pt-2">
      <p>
        {mask.repo(repository.fullName)} · {label}
      </p>
      <p>
        {run.headBranch ? mask.branch(run.headBranch) : gt`Unknown branch`} ·{" "}
        <code>{run.headSha.slice(0, 7)}</code>
      </p>
      <p>{gt`Re-running failed jobs may trigger deployments.`}</p>
      <div className="flex justify-end gap-2">
        <Button
          size="xs"
          variant="ghost"
          disabled={state === "pending"}
          onClick={() => setState("idle")}
        >{gt`Cancel`}</Button>
        <Button
          size="xs"
          variant="destructive"
          disabled={state === "pending"}
          onClick={() => void submit()}
        >
          {state === "pending" ? gt`Submitting…` : gt`Confirm rerun`}
        </Button>
      </div>
    </div>
  );
}
