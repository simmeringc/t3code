import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalTcpPortsSnapshot } from "@t3tools/contracts/localPorts";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { useMessages, T, useGT } from "gt-react";
import { memo, type MouseEvent, use, useState } from "react";

import {
  resolveExternalServerUrl,
  tunnelsEnvironmentLoopback,
} from "../../browser/browserTargetResolver";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readLocalApi } from "../../localApi";
import { useDiscoveredPortsState } from "../../portDiscoveryState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell, useProjects, useQuietThreadShells } from "../../state/entities";
import { readEnvironment, useEnvironment } from "../../state/environments";
import {
  canForwardPorts,
  findPortForward,
  forwardedUrl,
  forwardPort,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "../../state/portForwards";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import { HiddenThreadContext } from "./backgroundThread";
import { LivePortRow, LivePortsExternalSection } from "./LivePortsExternalSection";
import { ThreadDetailsMoreButton } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  formatFreedPortsMessage,
  partitionLocalPorts,
  toggleFavoritePort,
  type LocalPortRow,
  type StopTarget,
} from "./ThreadServersPanel.logic";

const SERVER_PAGE_COUNT = 4;
const IDLE_LOCAL_TCP_PORTS_ATOM = Atom.make(AsyncResult.initial<LocalTcpPortsSnapshot, never>());

interface ThreadServersPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Local servers the thread's terminals and agent started. Hidden while none run. Memoized: the
 * details card builds this element inside a render prop, so each server config push re-creates it.
 */
export const ThreadServersPanel = memo(function ThreadServersPanel(props: ThreadServersPanelProps) {
  return (
    // Adjacent rows share the hover delay, so the next row's tooltip opens at once.
    <TooltipProvider>
      <ThreadServersList key={`${props.environmentId}:${props.threadId}`} {...props} />
    </TooltipProvider>
  );
});

function ThreadServersList(props: ThreadServersPanelProps) {
  const m = useMessages();
  const gt = useGT();
  const { environmentId, threadId } = props;
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const { servers } = useDiscoveredPortsState(environmentId);
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const favoritePorts = useClientSettings((settings) => settings.livePortsFavoritePorts);
  const [otherOpen, setOtherOpen] = useLocalStorage(
    "t3code:live-ports:other-open:v1",
    false,
    Schema.Boolean,
  );
  const showOtherLocalPorts = useClientSettings(
    (settings) => settings.livePortsShowOtherLocalPorts,
  );
  const tcpEnabled = useClientSettings((settings) => settings.livePortsTcpDiscoveryEnabled);
  const documentVisible = useDocumentVisible();
  const hiddenThread = use(HiddenThreadContext);
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const canReadTcp = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const tcpPollingActive =
    showOtherLocalPorts &&
    tcpEnabled &&
    otherOpen &&
    documentVisible &&
    !hiddenThread &&
    connected &&
    canReadTcp;
  const tcpResult = useAtomValue(
    tcpPollingActive
      ? previewEnvironment.localTcpPorts({ environmentId, input: {} })
      : IDLE_LOCAL_TCP_PORTS_ATOM,
  );
  const tcpListeners =
    tcpEnabled && connected && tcpResult._tag === "Success" && tcpResult.value.supported
      ? tcpResult.value.listeners
      : [];
  const groups = partitionLocalPorts({
    currentThreadId: threadId,
    discoveredServers: servers,
    tcpListeners,
    favoritePorts,
    threadsById: new Map(
      threads.filter((t) => t.environmentId === environmentId).map((t) => [t.id, t]),
    ),
    projectsById: new Map(
      projects.filter((p) => p.environmentId === environmentId).map((p) => [p.id, p]),
    ),
  });
  const tcpStatus = !tcpPollingActive
    ? null
    : tcpResult._tag === "Initial"
      ? gt`Scanning ports…`
      : tcpResult._tag === "Failure"
        ? gt`Could not scan TCP ports.`
        : !tcpResult.value.supported
          ? gt`TCP discovery unavailable on this host.`
          : null;
  const canOpen = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const canStop = useAtomValue(previewEnvironment.stopLocalServer.permissionAtom(environmentId));
  const canStopTcp = useAtomValue(
    previewEnvironment.stopLocalTcpProcess.permissionAtom(environmentId),
  );
  const supportsStop = environment?.serverConfig?.environment.capabilities.localServerStop === true;
  const forwards = usePortForwards();
  const forwardable =
    useEnvironmentScope(environmentId, AuthTerminalOperateScope) &&
    connected &&
    canForwardPorts(environment);
  const locality = useForwardLocality(forwardable ? environmentId : null);
  const canForward = locality === "remote";
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const stopDiscoveredServer = useAtomCommand(previewEnvironment.stopLocalServer, {
    reportFailure: false,
  });
  const stopTcpProcess = useAtomCommand(previewEnvironment.stopLocalTcpProcess, {
    reportFailure: false,
  });
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const [forwardingPort, setForwardingPort] = useState<number | null>(null);
  const [visibleCount, setVisibleCount] = useState(SERVER_PAGE_COUNT);

  const threadRef = scopeThreadRef(environmentId, threadId);
  const hiddenCount = Math.max(0, groups.thisThread.length - visibleCount);

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  };

  const open = async (server: DiscoveredLocalServer, event: MouseEvent<HTMLElement>) => {
    if (event.button > 1) return;
    // Like links: modified and middle clicks go to the system browser.
    if (event.metaKey || event.ctrlKey || event.button === 1) {
      event.preventDefault();
      // This machine's browser reaches another environment's loopback only through a forward.
      // Starting a forward runs the probe; only a confirmed local environment opens directly.
      const forwarding = forwardable && locality !== "local";
      const url = forwarding
        ? await forwardPort(environmentId, server.port, m).then(
            (forward) => forwardedUrl(forward, server.url),
            (error: unknown) => {
              reportFailure(gt`Could not forward port ${{ port: server.port }}`, error);
              return null;
            },
          )
        : resolveExternalServerUrl(environmentId, server.url);
      if (url === null) return;
      // Without a forward, a remote environment's localhost would open this machine's instead.
      if (
        !forwarding &&
        locality !== "local" &&
        tunnelsEnvironmentLoopback(readEnvironment(props.environmentId)?.entry.target) &&
        isLoopbackHost(new URL(url).hostname)
      ) {
        reportFailure(
          gt`Unable to open in browser`,
          new Error(
            gt`localhost:${{ port: server.port }} runs on another machine, and port forwarding isn't available for it right now.`,
          ),
        );
        return;
      }
      await readLocalApi()
        ?.shell.openExternal(url)
        .catch((error: unknown) => reportFailure(gt`Unable to open in browser`, error));
      return;
    }
    const result = await openDiscoveredPort({ threadRef, port: server, openPreview });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Unable to open preview`, squashAtomCommandFailure(result));
    }
  };

  const success = (title: string) =>
    toastManager.add(stackedThreadToast({ type: "success", title, timeout: 2000 }));

  const copy = (address: string) => {
    const clipboard = view.navigator.clipboard;
    if (!clipboard) {
      toastManager.add(stackedThreadToast({ type: "error", title: gt`Clipboard unavailable` }));
      return;
    }
    void clipboard.writeText(address).then(
      () => success(gt`Copied ${{ address }}`),
      (error: unknown) => reportFailure(gt`Could not copy address`, error),
    );
  };

  const stop = async (rowKey: string, target: StopTarget, force: boolean) => {
    const { pid, port } = target;
    setStoppingKey(rowKey);
    if (target.kind === "discovered") {
      const result = await stopDiscoveredServer({ environmentId, input: { pid, port } });
      setStoppingKey(null);
      if (result._tag === "Success") success(formatFreedPortsMessage([port], m));
      else if (!isAtomCommandInterrupted(result))
        reportFailure(gt`Could not stop server`, squashAtomCommandFailure(result));
      return false;
    }
    const result = await stopTcpProcess({
      environmentId,
      input: { pid, port, startedAt: target.startedAt, processName: target.rawProcessName, force },
    });
    setStoppingKey(null);
    if (isAtomCommandInterrupted(result)) return false;
    if (result._tag === "Success" && result.value.status === "still-alive" && !force) return true;
    appAtomRegistry.refresh(previewEnvironment.localTcpPorts({ environmentId, input: {} }));
    if (result._tag === "Failure")
      reportFailure(gt`Could not stop process`, squashAtomCommandFailure(result));
    else if (result.value.status === "still-alive") {
      toastManager.add(stackedThreadToast({ type: "error", title: gt`Could not stop process` }));
    } else success(formatFreedPortsMessage(result.value.freedPorts, m));
    return false;
  };

  const toggleForward = async (server: DiscoveredLocalServer, forwarded: boolean) => {
    if (forwardingPort !== null) return;
    setForwardingPort(server.port);
    await (
      forwarded
        ? stopPortForward(environmentId, server.port)
        : forwardPort(environmentId, server.port, m)
    ).catch((error: unknown) =>
      reportFailure(gt`Could not forward port ${{ port: server.port }}`, error),
    );
    setForwardingPort(null);
  };

  const tcpAuthoritative =
    tcpPollingActive &&
    (tcpResult._tag === "Initial" || (tcpResult._tag === "Success" && tcpResult.value.supported));

  const renderRow = (row: LocalPortRow, index = 0) => {
    const current = row.threadId === threadId;
    const server = row.discoveredServer;
    const forward = findPortForward(forwards, environmentId, row.port);
    // While TCP discovery is actively authoritative, avoid downgrading a protected row to PID-only Stop.
    const permitted = row.stopTarget?.kind === "tcp" ? canStopTcp : canStop && !tcpAuthoritative;
    const stopTarget = connected && supportsStop && permitted ? row.stopTarget : null;
    const destination = row.threadId;
    return (
      <LivePortRow
        key={`${row.key}:${Boolean(stopTarget)}`}
        row={row}
        current={current}
        overflow={current && index >= SERVER_PAGE_COUNT}
        canOpen={canOpen}
        onOpen={(event) => {
          if (!row.url) return;
          void open(
            server ?? {
              host: row.host,
              port: row.port,
              pid: row.pid,
              url: row.url,
              processName: row.processName,
              terminal: null,
            },
            event,
          );
        }}
        onCopy={() => copy(row.url ?? `localhost:${row.port}`)}
        onStar={() =>
          void updateClientSettings({
            livePortsFavoritePorts: toggleFavoritePort(favoritePorts, row.port),
          })
        }
        onJump={
          destination && !current
            ? () => {
                const ref = scopeThreadRef(environmentId, destination);
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    resolveThreadOpenRoute(ref, readThreadShell(ref), view !== window),
                  ),
                });
              }
            : null
        }
        forwardedPort={forward?.localPort}
        forwarding={forwardingPort}
        onForward={
          current && server && canForward
            ? () => void toggleForward(server, forward !== undefined)
            : null
        }
        stopTarget={stopTarget}
        stopping={stoppingKey !== null}
        stoppingThisRow={stoppingKey === row.key}
        onStop={(target, force) => stop(row.key, target, force)}
      />
    );
  };

  if (!showOtherLocalPorts && groups.thisThread.length === 0) {
    return null;
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-servers-heading"
      title={gt({ context: "thread details section: running dev servers" })`Servers`}
    >
      {groups.thisThread.length > 0 && (
        <>
          {showOtherLocalPorts ? (
            <h4 className="px-2.5 text-2xs font-medium text-muted-foreground">
              <T>This thread</T>
            </h4>
          ) : null}
          <ul className="m-0 list-none p-0">
            {groups.thisThread.slice(0, visibleCount).map(renderRow)}
          </ul>
          {groups.thisThread.length > SERVER_PAGE_COUNT && (
            <ThreadDetailsMoreButton
              expanded={hiddenCount === 0}
              remaining={Math.min(hiddenCount, SERVER_PAGE_COUNT)}
              onToggle={() =>
                setVisibleCount(
                  hiddenCount > 0 ? visibleCount + SERVER_PAGE_COUNT : SERVER_PAGE_COUNT,
                )
              }
            />
          )}
        </>
      )}
      {showOtherLocalPorts ? (
        <LivePortsExternalSection
          groups={groups}
          renderRow={renderRow}
          open={otherOpen}
          onOpenChange={setOtherOpen}
          tcpEnabled={tcpEnabled}
          onToggleTcp={() =>
            void updateClientSettings({ livePortsTcpDiscoveryEnabled: !tcpEnabled })
          }
          status={tcpStatus}
        />
      ) : null}
    </ThreadDetailsSection>
  );
}
