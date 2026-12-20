import { RemoteRepositorySummary } from "./CommandPaletteAddProject";
import "~/index.css";
import { RegistryContext } from "@effect/atom-react";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  ProjectId,
  ThreadId,
  RuntimeRequestId,
  IssueTrackerKind,
  type AuthSessionState,
  type ThreadIssueLink,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../test/render";
import { startDocumentTitle } from "../appInit";
import { getRouter } from "../router";
import { getPrivacyMasker } from "../hooks/usePrivacyMask";
import { __setClientSettingsForTests, updateClientSettings } from "../hooks/useSettings";
import { appAtomRegistry, AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { environmentProjects } from "../state/projects";
import { environmentThreadShells } from "../state/threads";
import { environmentSession } from "../state/session";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { planBoardEnvironment } from "../state/planBoard";
import { pullRequestEnvironment } from "../state/pullRequests";
import { buildTriageWorkspaceSnapshotV1 } from "../state/triageWorkspace";
import { makeThreadFixture } from "../test-fixtures";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { openCommandPalette } from "../commandPaletteBus";
import { CommandPalette } from "./CommandPalette";
import { PanelLayoutControls } from "./chat/PanelLayoutControls";
import { ChatHeader } from "./chat/ChatHeader";
import { ThreadPopoutHost } from "./ThreadPopoutHost";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadWorktreeIndicator } from "./ThreadStatusIndicators";
import { ThreadDetailsPrRow } from "./chat/ThreadDetailsPrRow";
import { ThreadDetailsIssueRows } from "./chat/ThreadDetailsIssueRows";
import { ThreadDetailsProjectPlan } from "./chat/ThreadDetailsProjectPlan";
import { LivePortRow } from "./chat/LivePortsExternalSection";
import { partitionLocalPorts } from "./chat/ThreadServersPanel.logic";
import { SidebarSearchResultRow } from "./sidebar/SidebarThreadRow";
import { SidebarProjectFolderHeader } from "./sidebar/SidebarProjectFolderHeader";
import { SidebarThreadGroup } from "./sidebar/SidebarThreadGroup";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import type { RightPanelSurface } from "../rightPanelStore";
import { RecapTriageView } from "./recap/RecapTriageView";
import { AutopilotPlanBoardView } from "./recap/AutopilotPlanBoardView";
import {
  UsageProjectBreakdownTable,
  UsageSessionBreakdownTable,
} from "./usage/UsageAnalyticsSection";

import { startThreadNotifications } from "./ThreadNotificationCoordinator";
import { startGuideRunNotifications } from "./pullRequest/guide/PullRequestGuideRunCoordinator";
import { useGuideRunStore } from "./pullRequest/guide/guideRunStore";
import { toastManager } from "./ui/toast";

const environmentId = EnvironmentId.make("env");
const projectId = ProjectId.make("prj");
const threadId = ThreadId.make("conversation");
const ref = { environmentId, threadId };
const projectRef = { environmentId, projectId };
const now = "2026-01-02T14:00:00Z";
const repository = "owner/ZXQrepo";
const url = "https://example.com/ZXQremote.git";
const root = "/tmp/ZXQworkspace";
const worktree = root + "/ZXQworktree";
const project = {
  environmentId,
  id: projectId,
  title: "ZXQproject",
  workspaceRoot: root,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: now,
  updatedAt: now,
};
const thread = makeThreadFixture({
  environmentId,
  projectId,
  id: threadId,
  title: "ZXQthread",
  branch: "ZXQbranch",
  worktreePath: worktree,
});
const group = { id: "group", name: "ZXQgroup" };
const settings = {
  ...DEFAULT_CLIENT_SETTINGS,
  privacyModeEnabled: true,
  planBoardEnabled: true,
  planBoardInferWorktrees: false,
  recapAiHighlightsEnabled: false,
  notificationMode: "notifications" as const,
};
const noop = () => {};
function disclosures(doc: Document = document) {
  return [
    doc.title,
    doc.body.textContent,
    ...Array.from(doc.querySelectorAll("*"), (node) =>
      ["title", "aria-label", "aria-description", "alt", "placeholder", "data-tooltip"]
        .map((key) => node.getAttribute(key))
        .join(" "),
    ),
    ...Array.from(doc.querySelectorAll("input"), (node) => node.value),
  ].join(" ");
}
async function toggle(privacyModeEnabled: boolean, privacyModeMaskPaths = true) {
  await act(() => updateClientSettings({ privacyModeEnabled, privacyModeMaskPaths }));
}
function seed<A>(stack: DisposableStack, atom: Atom.Atom<A>, value: A) {
  stack.defer(() => appAtomRegistry.refresh(atom));
  stack.defer(appAtomRegistry.mount(atom));
  appAtomRegistry.ensureNode(atom).setInitialValue(value);
}
it("updates mounted breadcrumbs, sidebar, linked tabs, palette and both document titles, canceling rename", async () => {
  __setClientSettingsForTests(settings);
  await page.viewport(1440, 900);
  using stack = new DisposableStack();
  const session: AuthSessionState = {
    authenticated: true,
    scopes: AuthStandardClientScopes,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
  };
  seed(stack, environmentSession.sessionStateAtom(environmentId), AsyncResult.success(session));
  seed(stack, environmentProjects.projectsAtom, [project]);
  seed(stack, environmentProjects.projectAtom(projectRef), project);
  seed(stack, environmentThreadShells.visibleThreadShellsAtom, [thread]);
  seed(stack, environmentThreadShells.quietThreadShellAtom(ref), thread);
  const oldTitle = document.title;
  stack.defer(() => {
    document.title = oldTitle;
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/env/conversation"] }));
  await router.load();
  stack.defer(startDocumentTitle(router));
  const frame = document.createElement("iframe");
  document.body.append(frame);
  stack.defer(() => frame.remove());
  const child = frame.contentWindow!;
  const chat = child.document.createElement("div");
  child.document.body.append(chat);
  useThreadPopoutStore.setState({
    popouts: [
      {
        key: scopedThreadKey(ref),
        name: "test",
        threadRef: ref,
        window: child,
        chat,
        popups: child.document.body,
        ChatView: () => null,
        stopMirroringStyles: noop,
      },
    ],
  });
  stack.defer(() => useThreadPopoutStore.setState({ popouts: [] }));
  const rename = { current: null as (() => void) | null };
  const onOpenThread = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ThreadPopoutHost />
      <CommandPalette>
        <div />
      </CommandPalette>
      <PanelLayoutControls
        terminalAvailable
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={false}
        rightPanelShortcutLabel={null}
        onToggleThreadPanel={noop}
        onToggleTerminal={noop}
        onToggleRightPanel={noop}
      />
      <ChatHeader
        activeThreadEnvironmentId={environmentId}
        activeThreadId={threadId}
        activeThreadTitle={thread.title}
        activeThreadLinkOrigin="ZXQenvironment"
        activeProject={project}
        parentThreadLink={{ title: "ZXQparent", threadId: ThreadId.make("parent") }}
        isServerThread
        rightPanelOpen={false}
        onOpenThread={onOpenThread}
        startRenameRef={rename}
      />
      <ul>
        <SidebarProjectFolderHeader
          group={{
            ...project,
            displayName: project.title,
            projectKey: "repo",
            groupedProjectCount: 1,
            environmentPresence: "local-only",
            allRemoteMembersAreDesktopLocal: false,
            allRemoteMembersAreWsl: false,
            memberProjects: [],
            memberProjectRefs: [projectRef],
            remoteEnvironmentLabels: [],
            pinned: false,
            archived: false,
          }}
          collapsed={false}
          hiddenThreads={[]}
          onDragProject={undefined}
          draggedProject={undefined}
          onDropProject={noop}
          onToggle={noop}
          onNewThread={noop}
          onContextMenu={noop}
        />
        <SidebarThreadGroup
          outline={{
            group,
            id: "grp",
            members: [thread],
            active: false,
            collapsed: true,
            partial: false,
            section: "active",
            sharedWakeAt: null,
          }}
          canEdit
          canSettle
          canPin
          onPin={noop}
          draggable={false}
          contextDrag={false}
          onToggle={noop}
          onSettle={noop}
          timestampFormat={settings.timestampFormat}
          onSnooze={noop}
          onWake={noop}
          onEdit={noop}
          newThreadDestinations={() => []}
          onNewThread={noop}
          tint={undefined}
        />
        <SidebarSearchResultRow
          thread={thread}
          project={project}
          projectDisplayName={project.title}
          environmentLabel="ZXQmachine"
          environmentMachine="server"
          providerEntryByInstanceId={new Map()}
          isSettled={false}
          isHighlighted={false}
          scrollIntoView={false}
          isRouteActive={false}
          resultId="result"
          searchMatch={null}
          searchQuery=""
          onHighlight={noop}
          onSelect={noop}
          onContextMenu={noop}
          onFileDropThreads={noop}
        />
      </ul>
      <ThreadChipHoverCard
        threadRef={{ environmentId: thread.environmentId, threadId: thread.id }}
        title={thread.title}
        project={project}
        iconFallbacks={[]}
        unreadable={false}
      />
      <ThreadWorktreeIndicator thread={thread} />
      {panel({ id: "thread:conversation", kind: "thread", threadId }, [
        { id: "thread:conversation", kind: "thread", threadId },
        {
          id: "file:x",
          kind: "file",
          revealLine: null,
          revealRequestId: 0,
          relativePath: worktree,
        },
      ])}
    </AppAtomRegistryProvider>,
  );
  const mask = getPrivacyMasker();
  const alias = mask.thread(thread.title, threadKey(ref));
  await expect.poll(() => document.title).toContain(alias);
  expect(child.document.title).toBe(alias);
  expect(document.title).toContain(mask.project(project.title, projectKey(projectRef)));
  expect(disclosures()).not.toContain("ZXQ");
  await page.viewport(390, 844);
  const shield = screen.getByRole("button", { name: "Screen-share privacy mode" });
  await expect.element(shield).toBeVisible();
  await expect.element(shield).toHaveAttribute("aria-pressed", "true");
  expect(shield.element().getBoundingClientRect().right).toBeLessThanOrEqual(390);
  await expect.element(screen.getByRole("button", { name: /Privacy on/ })).not.toBeInTheDocument();
  await page.viewport(1440, 900);
  const actions = screen.getByRole("button", { name: /Thread actions for/ });
  const notices = stack.use(vi.spyOn(toastManager, "add"));
  await actions.dblClick();
  expect(notices).toHaveBeenCalledWith(
    expect.objectContaining({ type: "info", title: "Disabled while privacy mode is on" }),
  );
  await act(() => rename.current?.());
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await expect.element(input).not.toBeInTheDocument();
  await shield.click();
  await expect.element(shield).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => document.title).toContain(thread.title);
  expect(child.document.title).toBe(thread.title);
  for (const value of [
    project.title,
    thread.title,
    group.name,
    "ZXQbranch",
    "ZXQenvironment",
    "ZXQparent",
    "ZXQworktree",
  ])
    expect(disclosures()).toContain(value);
  await act(() => rename.current?.());
  await expect.element(input).toHaveValue(thread.title);
  await toggle(true);
  await expect.element(input).not.toBeInTheDocument();
  await expect.poll(() => document.title).toContain(alias);
  expect(child.document.title).toBe(alias);
  expect(disclosures()).not.toContain("ZXQ");
  await act(() => openCommandPalette({ query: "thread" }));
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await toggle(false);
  await expect.poll(() => page.getByRole("dialog").element().textContent).toContain(thread.title);
  await toggle(true);
  await expect.poll(() => page.getByRole("dialog").element().textContent).toContain(alias);
  expect(disclosures()).not.toContain("ZXQ");
  await userEvent.keyboard("{Escape}");
});
function panel(activeSurface: RightPanelSurface, surfaces: RightPanelSurface[]) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces,
    environmentId: environmentId,
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: null,
  };
  return <RightPanelTabs {...props} />;
}
const totals = {
  costUsd: 2,
  totalTokens: 100,
  cacheHitPercent: 50,
  cacheSavingsUsd: 1,
  burningNow: false,
  projectId,
  projectKey: projectId,
};
const analytics = {
  timeZone: "UTC",
  activeProjectKey: null,
  projects: [
    {
      ...totals,
      label: project.title,
      workspaceRoot: root,
      unattributed: false,
      estimatedCacheHit: false,
      sessions: 1,
      costShare: 1,
      tokenShare: 1,
      providers: [],
      antigravitySplit: {
        geminiCostUsd: 0,
        geminiTokens: 0,
        claudeGptCostUsd: 0,
        claudeGptTokens: 0,
      },
    },
  ],
  sessions: [
    {
      ...totals,
      environmentId,
      threadId,
      sessionId: "session",
      projectLabel: project.title,
      title: thread.title,
      provider: "codex" as const,
      primaryModel: "model",
      lastActivityAt: now,
    },
  ],
};

it("keeps plan, recap, live ports, PR, issue and usage actions scoped while hiding their labels", async () => {
  __setClientSettingsForTests(settings);
  using stack = new DisposableStack();
  const query = planBoardEnvironment.get({
    environmentId,
    input: { projectIds: [projectId], inferWorktrees: false },
  });
  const registry = stack.adopt(
    AtomRegistry.make({
      initialValues: [
        Atom.initialValue(environmentProjects.projectsAtom, [project]),
        Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), true),
        Atom.initialValue(
          query,
          AsyncResult.success({
            entries: [
              {
                projectId,
                state: "plan" as const,
                workspaceRoot: root,
                fetchedAt: now,
                worktrees: [
                  {
                    checkoutPath: worktree,
                    isMain: false,
                    branch: thread.branch,
                    cleanliness: "clean" as const,
                  },
                ],
                documents: [
                  {
                    id: "doc",
                    relativePath: "ZXQpath.md",
                    title: "ZXQplan",
                    revisionMtimeMs: 1,
                    status: "draft" as const,
                    progress: { done: 1, total: 5 },
                    slices: [],
                  },
                ],
              },
            ],
          }),
        ),
      ],
    }),
    (r) => r.dispose(),
  );
  const snapshot = buildTriageWorkspaceSnapshotV1({ threads: [thread], projects: [project], now });
  const context = {
    snapshot: { ...snapshot, buckets: { ...snapshot.buckets, working: snapshot.items } },
    projectFilter: null,
    setProjectFilter: vi.fn(),
    searchQuery: "",
    openThread: vi.fn(),
    openThreadFile: vi.fn(),
    closeOverlay: noop,
    openRecapSettings: noop,
  };

  const onProject = vi.fn();
  const jump = vi.fn();
  const ports = partitionLocalPorts({
    currentThreadId: ThreadId.make("other"),
    threadsById: new Map([[threadId, { title: thread.title, projectId }]]),
    projectsById: new Map([[projectId, project]]),
    favoritePorts: [],
    tcpListeners: [],
    discoveredServers: [
      {
        host: "localhost",
        pid: 12,
        port: 3000,
        url: "http://localhost:3000",
        terminal: null,
        agent: { threadId },
        processName: "node",
      },
    ],
  });
  const link = {
    tracker: IssueTrackerKind.make("github"),
    host: "github.com",
    scope: repository,
    key: "7",
    projectId,
    url: "https://github.com/" + repository + "/issues/7",
    source: "manual",
    linkedAt: now,
    displayKey: "#7",
    title: "ZXQissue",
  } as ThreadIssueLink;
  const pr = {
    number: 4,
    title: "ZXQpr",
    url: "https://github.com/" + repository + "/pull/4",
    baseRef: "main",
    headRef: "ZXQbranch",
    state: "open" as const,
  };
  await using screen = await render(
    <RegistryContext value={registry}>
      <RemoteRepositorySummary title={repository} description={url} source="url" />
      <ThreadDetailsProjectPlan {...projectRef} />
      <ThreadDetailsIssueRows compact={false} threadRef={ref} links={[link]} />
      <ThreadDetailsPrRow
        environmentId={environmentId}
        pr={pr}
        number={4}
        project={null}
        status={null}
        label={pr.title}
        onOpen={noop}
      />
      <ul>
        <LivePortRow
          environmentId={environmentId}
          row={ports.otherThreads[0]!}
          current={false}
          overflow={false}
          canOpen
          onOpen={noop}
          onCopy={noop}
          onStar={noop}
          onJump={jump}
          forwardedPort={undefined}
          forwarding={null}
          onForward={null}
          stopTarget={null}
          stopping={false}
          stoppingThisRow={false}
          onStop={async () => false}
        />
      </ul>
      <UsageProjectBreakdownTable analytics={analytics} metric="cost" onProject={onProject} />
      <UsageSessionBreakdownTable
        analytics={analytics}
        metric="cost"
        onProject={onProject}
        hour12={false}
      />
      <RecapTriageView ref={null} tab="working" context={context} />
      <AutopilotPlanBoardView context={context} />
    </RegistryContext>,
  );
  const mask = getPrivacyMasker();
  const name = mask.thread(thread.title, threadKey(ref));
  await expect.element(screen.getByText("Plan settings")).toBeVisible();
  expect(disclosures()).not.toContain("ZXQ");
  await screen.getByText("localhost:3000").hover();
  await screen
    .getByRole("button", { name: "Open thread " + name })
    .first()
    .click();
  expect(jump).toHaveBeenCalledOnce();
  await screen
    .getByRole("button", { name: mask.project(project.title, projectKey(projectRef)) })
    .first()
    .click();
  expect(onProject).toHaveBeenCalledWith("prj", project.title);
  expect(screen.container.querySelector("article[aria-label]")?.getAttribute("aria-label")).toBe(
    name,
  );
  await screen.getByRole("button", { name, exact: true }).click();
  expect(context.openThread).toHaveBeenCalledWith(ref);
  await toggle(true, false);
  expect(disclosures()).toContain(worktree);
  expect(disclosures()).toContain(url);
  expect(disclosures()).toContain("ZXQpath.md");
  expect(disclosures()).not.toMatch(/ZXQ(project|thread|branch|plan|issue|pr|repo)/);
  await toggle(false);
  for (const value of [
    project.title,
    thread.title,
    "ZXQplan",
    "ZXQbranch",
    "ZXQissue",
    "ZXQpr",
    repository,
  ])
    expect(disclosures()).toContain(value);
  await toggle(true);
  expect(disclosures()).not.toContain("ZXQ");
});

it.each([
  { focused: false, enabled: true },
  { focused: true, enabled: true },
  { focused: true, enabled: false },
])(
  "dispatches guide and thread notifications with focus=$focused and privacy=$enabled",
  async ({ focused, enabled }) => {
    __setClientSettingsForTests({
      ...settings,
      privacyModeEnabled: enabled,
      inAppNotificationsEnabled: true,
    });
    using stack = new DisposableStack();
    const sent: (NotificationOptions & { title: string })[] = [];
    stack.use(
      stubGlobal(
        "Notification",
        class extends EventTarget {
          static permission = "granted";
          constructor(title: string, options: NotificationOptions) {
            super();
            sent.push({ ...options, title });
          }
          close() {}
        },
      ),
    );
    stack.use(vi.spyOn(document, "hasFocus").mockReturnValue(focused));
    stack.use(vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible"));
    const toasts = stack.use(vi.spyOn(toastManager, "add"));
    const router = getRouter(createMemoryHistory());
    const reference = { projectId, repository, number: 7 };
    const watch = {
      environmentId,
      reference,
      title: "ZXQpr",
      previousGuideAt: null,
      previousFailedAt: null,
      since: Date.parse(now),
    };
    const registry = stack.adopt(
      AtomRegistry.make({
        initialValues: [
          Atom.initialValue(environmentSummaries.environmentIdsAtom, [environmentId]),
          Atom.initialValue(
            pullRequestEnvironment.reviewGuide({ environmentId, input: reference }),
            AsyncResult.success({
              guide: null,
              currentHeadSha: null,
              run: {
                _tag: "Failed" as const,
                headSha: "abc",
                failedAt: now,
                detail: "ZXQbranch " + url,
              },
            }),
          ),
        ],
      }),
      (r) => r.dispose(),
    );
    const shell = (raw: OrchestrationV2ThreadShell) =>
      registry.ensureNode(environmentShell.stateValueAtom(environmentId)).setInitialValue({
        generation: 1,
        removedAt: new Map(),
        status: "live",
        error: Option.none(),
        snapshot: Option.some({
          schemaVersion: 1,
          snapshotSequence: 1,
          threads: [raw],
          archivedThreads: [],
          projects: [],
        }),
      });
    shell(thread.source);
    stack.defer(startThreadNotifications(registry, router));
    stack.defer(startGuideRunNotifications(registry, router, mSource));
    useGuideRunStore.getState().watch(watch);
    shell({
      ...thread.source,
      title: thread.title,
      status: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request"),
        kind: "command",
        createdAt: thread.source.createdAt,
      },
    });
    const payloads = () =>
      focused
        ? toasts.mock.calls.map(([toast]) => ({ title: toast.title, body: toast.description }))
        : sent;
    await expect.poll(() => payloads().length).toBe(2);
    expect(payloads()[1]?.body).toBe(getPrivacyMasker().thread(thread.title, threadKey(ref)));
    if (enabled) {
      expect(payloads()[0]?.body).toMatch(/^Pull Request/);
      expect(JSON.stringify(payloads())).not.toContain("ZXQ");
    } else {
      expect(payloads()[0]?.body).toContain(watch.title);
      expect(payloads()[1]?.body).toBe(thread.title);
    }
  },
);
