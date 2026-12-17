import { RegistryContext } from "@effect/atom-react";
import {
  PrimaryConnectionTarget,
  type EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import {
  EnvironmentId,
  ProjectId,
  type CiGetRepoStatusResult,
  type CiGetRunJobsResult,
  type CiListAllReposStatusResult,
  type RepoCiWorkflowRun,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { environmentPresentations } from "../../state/presentation";
import { repoCiEnvironment as ci } from "../../state/repoCi";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsCiPanel } from "./ThreadDetailsCiPanel";
import "~/index.css";

const environmentId = EnvironmentId.make("ci-test");
const projectId = ProjectId.make("project");
const worktreePath = "/work/example";
const panelKey = "t3code:ci-status:open:v1";
const otherKey = "t3code:ci-status:other-repos-open:v1";
const fetchedAt = "2026-01-01T10:00:00Z";
const repository = {
  host: "github.com",
  owner: "private",
  name: "site",
  fullName: "private/site",
  repositoryUrl: "https://github.com/private/site",
};
const run: RepoCiWorkflowRun = {
  id: 1,
  name: "Private workflow",
  workflowName: "Private workflow",
  displayTitle: "Private title",
  headBranch: "private/branch",
  headSha: "abcdef0123456789".repeat(2) + "abcdef01",
  event: "push",
  status: "completed",
  conclusion: "failure",
  runNumber: 42,
  runAttempt: 2,
  createdAt: fetchedAt,
  updatedAt: fetchedAt,
  htmlUrl: repository.repositoryUrl + "/actions/runs/1",
  actorLogin: null,
};
const status: CiGetRepoStatusResult = {
  state: "ok",
  repository,
  currentBranch: run.headBranch,
  defaultBranch: run.headBranch,
  currentBranchRuns: [run],
  defaultBranchRuns: [run],
  fetchedAt,
  errorMessage: null,
  rateLimitResetAt: null,
  deployments: [
    {
      id: 2,
      environment: "Private staging",
      ref: "main",
      sha: run.headSha,
      description: null,
      creatorLogin: null,
      createdAt: fetchedAt,
      updatedAt: fetchedAt,
      state: "success",
      statusDescription: null,
      environmentUrl: null,
      targetUrl: "https://private.example.org",
      logUrl: null,
    },
  ],
};
const jobs: CiGetRunJobsResult = {
  fetchedAt,
  totalCount: 2,
  truncated: true,
  jobs: [
    {
      id: 3,
      name: "Private job",
      status: "completed",
      conclusion: "failure",
      startedAt: null,
      completedAt: null,
      htmlUrl: null,
      steps: [
        { number: 1, name: "Private step", status: "completed", conclusion: "failure" },
        { number: 2, name: "Skipped step", status: "completed", conclusion: "success" },
      ],
    },
  ],
};
const others: CiListAllReposStatusResult = {
  fetchedAt,
  capped: false,
  repos: [
    {
      state: "ok",
      defaultBranch: "main",
      fetchedAt,
      errorMessage: null,
      projectId: ProjectId.make("other"),
      projectTitle: "Private project",
      latestRun: run,
      repository: {
        ...repository,
        name: "api",
        fullName: "private/api",
        repositoryUrl: "https://github.com/private/api",
      },
    },
  ],
};

function setup(
  data: CiGetRepoStatusResult = status,
  options: { privacy?: boolean; poll?: boolean; write?: boolean } = {},
) {
  const registry = AtomRegistry.make();
  const initial = getClientSettings();
  __setClientSettingsForTests({
    ...initial,
    ciStatusPollingEnabled: options.poll ?? false,
    ciStatusShowOtherRepos: true,
    ciStatusShowDeployments: true,
    privacyModeEnabled: options.privacy ?? false,
    privacyModeMaskPaths: true,
  });
  localStorage.removeItem(panelKey);
  localStorage.removeItem(otherKey);
  const connected = Atom.make(true);
  const presentation: EnvironmentPresentation = {
    connection: { phase: "connected", error: null, traceId: null },
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Test",
        httpBaseUrl: "https://example.test",
        wsBaseUrl: "wss://example.test",
      }),
      profile: Option.none(),
      enabled: true,
    },
    serverConfig: null,
    refusedRouteIds: [],
  };
  vi.spyOn(environmentPresentations, "presentationAtom").mockReturnValue(
    Atom.make((get) => (get(connected) ? presentation : null)),
  );
  const read = Atom.make(true);
  const write = Atom.make(options.write ?? true);
  vi.spyOn(ci, "canReadAtom").mockReturnValue(read);
  vi.spyOn(ci, "canRerunAtom").mockReturnValue(write);
  const forcedAtoms = new WeakSet<Atom.Atom<unknown>>();
  function query<A>(value: A) {
    const calls = vi.fn<(forced: boolean) => void>();
    const pendingByKey = new Map<string, () => void>();
    let deferNext = false;
    const family = Atom.family((key: string) => {
      const settleAtom = Atom.make(0);
      let hasSettledOnce = false;
      let settling = false;
      const atom = Atom.make((get) => {
        get(ci.refreshTokenAtom(environmentId));
        get(settleAtom);
        if (settling) {
          settling = false;
          hasSettledOnce = true;
          return AsyncResult.success(value);
        }
        const forced = forcedAtoms.has(atom);
        forcedAtoms.delete(atom);
        calls(forced);
        if (deferNext) {
          deferNext = false;
          const waiting = hasSettledOnce
            ? AsyncResult.success(value, { waiting: true })
            : AsyncResult.initial<A, never>(true);
          pendingByKey.set(key, () => {
            settling = true;
            registry.update(settleAtom, (n) => n + 1);
          });
          return waiting;
        }
        hasSettledOnce = true;
        return AsyncResult.success(value);
      }).pipe(Atom.setIdleTTL(0));
      return atom;
    });
    return {
      calls,
      forTarget: (target: unknown) => family(JSON.stringify(target)),
      deferNextCall: () => {
        deferNext = true;
      },
      resolvePending: () => {
        for (const [key, resolve] of pendingByKey) {
          pendingByKey.delete(key);
          resolve();
        }
      },
    };
  }
  const active = query(data);
  const other = query(others);
  const details = query(jobs);
  const request = vi.spyOn(ci, "repoStatus").mockImplementation(active.forTarget);
  const otherRequest = vi.spyOn(ci, "allReposStatus").mockImplementation(other.forTarget);
  vi.spyOn(ci, "runJobs").mockImplementation(details.forTarget);
  const forceRefresh = vi.spyOn(ci, "forceRefresh").mockImplementation((reg, atom) => {
    forcedAtoms.add(atom);
    reg.refresh(atom);
  });
  const rerun = vi
    .spyOn(ci.rerunFailedJobs, "run")
    .mockReturnValue(Effect.succeed({ outcome: "accepted", message: "Accepted" }));
  const open = vi.spyOn(ensureLocalApi().shell, "openExternal").mockResolvedValue(undefined);
  const panel = (hidden = false) => (
    <RegistryContext value={registry}>
      <HiddenThreadContext value={hidden}>
        <div className="w-[256px]">
          <ThreadDetailsCiPanel
            environmentId={environmentId}
            projectId={projectId}
            worktreePath={worktreePath}
          />
        </div>
      </HiddenThreadContext>
    </RegistryContext>
  );
  return {
    panel,
    open,
    rerun,
    active,
    other,
    details,
    request,
    otherRequest,
    forceRefresh,
    registry,
    connected,
    read,
    write,
    [Symbol.dispose]() {
      registry.dispose();
      vi.restoreAllMocks();
      __setClientSettingsForTests(initial);
      localStorage.removeItem(panelKey);
      localStorage.removeItem(otherKey);
    },
  };
}

it("keeps a single header on an empty GitHub repo, with working links and manual refresh", async () => {
  using f = setup({ ...status, currentBranchRuns: [], defaultBranchRuns: [], deployments: [] });
  await using screen = await render(f.panel());
  const region = screen.getByRole("region", { name: "CI & deploys" });
  await expect.element(region).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "CI & deploys", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  expect(region.element().querySelectorAll("[data-github-link-icon]")).toHaveLength(1);
  expect(region.element().clientHeight).toBeLessThanOrEqual(32);
  await expect.element(screen.getByText("No runs")).toBeVisible();
  await screen.getByRole("button", { name: "Open in GitHub" }).click();
  expect(f.open).toHaveBeenCalledWith(repository.repositoryUrl);
  await screen.getByRole("button", { name: "Refresh CI status" }).click();
  expect(f.active.calls).toHaveBeenCalledTimes(2);
  expect(f.other.calls).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "CI & deploys settings" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location).toMatchObject({
      pathname: "/settings/diffs",
      hash: "ci-status",
    }),
  );
});

it("keeps manual reads available with both optional sections and polling disabled", async () => {
  using _timers = fakeTimers();
  using f = setup();
  __setClientSettingsForTests({
    ...getClientSettings(),
    ciStatusShowDeployments: false,
    ciStatusShowOtherRepos: false,
  });
  localStorage.setItem(otherKey, "true");
  localStorage.setItem(panelKey, "true");
  await using screen = await render(f.panel());
  expect(f.request).toHaveBeenCalledWith({
    environmentId,
    input: { projectId, worktreePath, includeDeployments: false },
  });
  expect(f.active.calls).toHaveBeenLastCalledWith(false);
  await expect.element(screen.getByText("Private staging")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Other repos")).not.toBeInTheDocument();
  await act(() => {
    vi.advanceTimersByTime(120_000);
  });
  expect(f.active.calls).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Refresh CI status" }).click();
  expect(f.active.calls).toHaveBeenCalledTimes(2);
  expect(f.active.calls).toHaveBeenLastCalledWith(true);
  expect(f.other.calls).not.toHaveBeenCalled();
});

it.each([
  ["unauthenticated", /Sign in to GitHub/],
  ["rate_limited", /Rate limit resets at .*\d/],
  ["unavailable", /GitHub is unavailable/],
  ["error", /Could not load CI status/],
] as const)("shows %s without exposing raw provider errors", async (state, expected) => {
  using f = setup({
    ...status,
    state,
    rateLimitResetAt: fetchedAt,
    errorMessage: "Private provider error",
  });
  await using screen = await render(f.panel());
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  await expect.element(screen.getByText(expected)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Private provider error");
  await expect.element(screen.getByRole("button", { name: "Open in GitHub" })).toBeVisible();
});

it("hides the whole block for a non-GitHub checkout", async () => {
  using f = setup({ ...status, state: "not_github", repository: null });
  await using screen = await render(f.panel());
  expect(f.active.calls).toHaveBeenCalledOnce();
  expect(screen.container.textContent).toBe("");
});

it("distinguishes a GitHub Enterprise deployment from a different port on the same host", async () => {
  const host = "git.example.org:8443";
  using f = setup({
    ...status,
    repository: { ...repository, host, repositoryUrl: "https://" + host + "/private/site" },
    deployments: status.deployments.flatMap((item) => [
      { ...item, targetUrl: "https://" + host + "/deploy" },
      { ...item, id: 3, environment: "External", targetUrl: "https://git.example.org:443/deploy" },
    ]),
  });
  await using screen = await render(f.panel());
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  expect(
    screen
      .getByRole("button", { name: /Private staging/ })
      .element()
      .querySelector("[data-github-link-icon]"),
  ).not.toBeNull();
  expect(
    screen
      .getByRole("button", { name: /External/ })
      .element()
      .querySelector("[data-github-link-icon]"),
  ).toBeNull();
});

it("loads jobs only on demand and confirms the exact attempt before rerunning", async () => {
  using f = setup({
    ...status,
    deployments: status.deployments.map((item) => ({ ...item, targetUrl: run.htmlUrl })),
  });
  await using screen = await render(f.panel());
  await expect.element(screen.getByText("Private staging")).not.toBeInTheDocument();
  expect(f.request).toHaveBeenCalledWith({
    environmentId,
    input: { projectId, worktreePath, includeDeployments: true },
  });
  expect(f.active.calls).toHaveBeenLastCalledWith(false);
  expect(f.details.calls).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  await screen.getByRole("button", { name: /Private workflow/ }).click();
  expect(screen.container.querySelectorAll("[data-github-link-icon]")).toHaveLength(2);
  await expect.element(page.getByText("Private step")).toBeVisible();
  await expect.element(page.getByText("Skipped step")).not.toBeInTheDocument();
  await expect.element(page.getByText("Showing 1 of 2 jobs.")).toBeVisible();
  await page.getByRole("button", { name: "Re-run failed" }).click();
  expect(f.rerun).not.toHaveBeenCalled();
  await expect.element(page.getByText("private/site · Private workflow #42")).toBeVisible();
  await expect.element(page.getByText(/private\/branch · abcdef0/)).toBeVisible();
  await expect.element(page.getByText(/may trigger deployments/)).toBeVisible();
  f.active.deferNextCall();
  await page.getByRole("button", { name: "Confirm rerun" }).click();
  await expect.element(page.getByText("GitHub accepted the rerun.")).toBeVisible();
  expect(f.active.calls).toHaveBeenCalledTimes(2);
  expect(f.active.calls).toHaveBeenLastCalledWith(true);
  await act(() => f.active.resolvePending());
  await expect.element(page.getByText("GitHub accepted the rerun.")).toBeVisible();
  expect(f.rerun).toHaveBeenCalledExactlyOnceWith(f.registry, {
    environmentId,
    input: { projectId, worktreePath, runId: 1, runAttempt: 2, headSha: run.headSha },
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Private step")).not.toBeInTheDocument();
  f.details.calls.mockClear();
  await screen.getByRole("button", { name: "Refresh CI status" }).click();
  expect(f.details.calls).not.toHaveBeenCalled();
});

it.each([
  ["denied", /GitHub denied the rerun/],
  ["stale", /The run changed/],
  ["failed", /Could not confirm the rerun/],
] as const)("reports a %s rerun without retry or refresh", async (outcome, expected) => {
  using f = setup();
  f.rerun.mockReturnValue(Effect.succeed({ outcome, message: "Private provider response" }));
  await using screen = await render(f.panel());
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  await screen.getByRole("button", { name: /Private workflow/ }).click();
  await page.getByRole("button", { name: "Re-run failed" }).click();
  await page.getByRole("button", { name: "Confirm rerun" }).click();
  await expect.element(page.getByText(expected)).toBeVisible();
  expect(f.rerun).toHaveBeenCalledOnce();
  expect(f.active.calls).toHaveBeenCalledOnce();
});

it("masks private labels and URLs, preserves external targets and hides unauthorized reruns", async () => {
  using f = setup(
    { ...status, defaultBranch: "private/main", defaultBranchRuns: [] },
    { privacy: true, write: false },
  );
  await using screen = await render(f.panel());
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  await screen.getByRole("button", { name: "Other repos" }).click();
  expect(screen.container.querySelectorAll("[data-github-link-icon]")).toHaveLength(2);
  expect(f.other.calls).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: /Environment/ }).click();
  expect(f.open).toHaveBeenCalledWith("https://private.example.org");
  await screen.getByRole("button", { name: /Workflow #42/ }).click();
  await expect.element(page.getByText("Step 1")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Re-run failed" })).not.toBeInTheDocument();
  expect(document.body.innerText).not.toMatch(/private/i);
  for (const node of document.querySelectorAll("[title],[aria-label]")) {
    expect([node.getAttribute("title"), node.getAttribute("aria-label")].join(" ")).not.toMatch(
      /private/i,
    );
  }
  await act(() => f.registry.set(f.write, true));
  await page.getByRole("button", { name: "Re-run failed" }).click();
  await expect.element(page.getByText(/abcdef0/)).toBeVisible();
  expect(document.body.innerText).not.toMatch(/private/i);
  for (const node of document.querySelectorAll("[title],[aria-label]")) {
    expect([node.getAttribute("title"), node.getAttribute("aria-label")].join(" ")).not.toMatch(
      /private/i,
    );
  }
  const runLink = page.getByRole("button", { name: "Open run on GitHub" });
  expect(runLink.element().querySelector("[data-github-link-icon]")).not.toBeNull();
  await runLink.click();
  expect(f.open).toHaveBeenCalledWith(run.htmlUrl);
});

it("separates active and rollup polling and stops both while hidden or disconnected", async () => {
  using _timers = fakeTimers();
  using f = setup(
    { ...status, currentBranchRuns: [{ ...run, status: "in_progress", conclusion: null }] },
    { poll: true },
  );
  localStorage.setItem(otherKey, "true");
  await using screen = await render(f.panel(true));
  using visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await screen.rerender(f.panel());
  await act(() => f.registry.set(f.connected, false));
  visibility.mockReturnValue("visible");
  await act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(() => f.registry.set(f.read, false));
  await act(() => f.registry.set(f.connected, true));
  expect(f.active.calls).not.toHaveBeenCalled();
  expect(f.other.calls).not.toHaveBeenCalled();
  await act(() => f.registry.set(f.read, true));
  await act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(f.active.calls).toHaveBeenCalledOnce();
  expect(f.other.calls).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "CI & deploys", exact: true }).click();
  await expect.element(screen.getByText("private/api")).toBeVisible();
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  await advance(20_000);
  expect(f.active.calls).toHaveBeenCalledTimes(2);
  expect(f.other.calls).toHaveBeenCalledOnce();
  await advance(40_000);
  expect(f.active.calls).toHaveBeenCalledTimes(4);
  expect(f.other.calls).toHaveBeenCalledTimes(2);
  await screen.rerender(f.panel(true));
  await advance(60_000);
  expect(f.active.calls).toHaveBeenCalledTimes(4);
  expect(f.other.calls).toHaveBeenCalledTimes(2);
});

it("sends forceRefresh only on manual refresh in place without unmounting or busting caches on polls or toggle-off", async () => {
  using _timers = fakeTimers();
  using f = setup(
    { ...status, currentBranchRuns: [{ ...run, status: "in_progress", conclusion: null }] },
    { poll: true },
  );
  localStorage.setItem(otherKey, "true");
  localStorage.setItem(panelKey, "true");
  await using screen = await render(f.panel());
  await expect.element(screen.getByText("private/api")).toBeVisible();
  expect(f.active.calls).toHaveBeenLastCalledWith(false);
  expect(f.other.calls).toHaveBeenLastCalledWith(false);
  f.active.deferNextCall();
  await screen.getByRole("button", { name: "Refresh CI status" }).click();
  expect(f.active.calls).toHaveBeenCalledTimes(2);
  expect(f.other.calls).toHaveBeenCalledTimes(2);
  expect(f.active.calls).toHaveBeenLastCalledWith(true);
  expect(f.other.calls).toHaveBeenLastCalledWith(true);
  await expect.element(screen.getByText("private/api")).toBeVisible();
  await act(() => f.active.resolvePending());
  f.active.deferNextCall();
  await act(() => {
    vi.advanceTimersByTime(20_000);
  });
  expect(f.active.calls).toHaveBeenCalledTimes(3);
  expect(f.active.calls).toHaveBeenLastCalledWith(false);
  expect(f.other.calls).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByText("private/api")).toBeVisible();
  await act(() => f.active.resolvePending());
  await act(() => {
    __setClientSettingsForTests({ ...getClientSettings(), ciStatusPollingEnabled: false });
  });
  expect(f.active.calls).toHaveBeenCalledTimes(3);
  expect(f.other.calls).toHaveBeenCalledTimes(2);
});
