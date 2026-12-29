import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
  type DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { dispatchCommandPalette } from "../../commandPaletteStore";
import { useOpenLocalWorkspace } from "../../hooks/useOpenLocalWorkspace";
import { randomUUID } from "../../lib/utils";
import { registerCommands, registerMenuAction } from "../../shortcuts/dispatcher";
import { useEnvironment } from "../../state/environments";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

const isActivationPlatform = Schema.is(DesktopAppActivationPlatform);

export function DesktopAppActivationCoordinator() {
  const gt = useGT();
  const m = useMessages();
  const openLocalWorkspace = useOpenLocalWorkspace();
  const localEnvironment = useEnvironment(useAtomValue(localEnvironmentIdAtom));
  const queueRef = useRef(Promise.resolve());
  const isPickingFolderRef = useRef(false);
  const bridge = window.desktopBridge;
  const activation = bridge?.appActivation;
  const ready = activation !== undefined && openLocalWorkspace.ready;

  const processRequest = useEffectEvent(async (request: DesktopAppActivationRequest) =>
    openLocalWorkspace.open(request),
  );

  const pickAndOpenLocalProject = useEffectEvent(async () => {
    if (isPickingFolderRef.current || bridge?.pickFolder === undefined) return;
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
    const platform = bridge.getClientPlatform();
    if (!openLocalWorkspace.ready || !isActivationPlatform(platform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`This computer's server is not connected yet`,
          description: gt`Try again when it connects.`,
        }),
      );
      return;
    }

    isPickingFolderRef.current = true;
    await (async () => {
      const configuredBaseDir =
        localEnvironment?.serverConfig?.settings.addProjectBaseDirectory.trim() ?? "";
      const workspaceRoot = await bridge.pickFolder(
        configuredBaseDir.length > 0 ? { initialPath: configuredBaseDir } : undefined,
      );
      if (!workspaceRoot) return;
      const response = await openLocalWorkspace.open({
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot,
        platform,
      });
      if (!response.ok) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to add project`,
            description: response.message,
          }),
        );
      }
    })()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to add project`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      })
      .finally(() => {
        isPickingFolderRef.current = false;
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop activation requests over the bridge and marks the renderer ready
  useEffect(() => {
    if (!ready || activation === undefined) return;

    let subscribed = true;
    const unsubscribe = activation.onRequest((request) => {
      queueRef.current = queueRef.current.then(async () => {
        const response = await processRequest(request);
        await activation.complete(response);
      });
      queueRef.current = queueRef.current.catch(() => undefined);
    });
    // Skip readiness if React runs cleanup before this subscription can receive requests.
    queueMicrotask(() => {
      if (subscribed) void activation.setReady(true).catch(() => undefined);
    });
    return () => {
      subscribed = false;
      void activation.setReady(false).catch(() => undefined);
      unsubscribe();
    };
  }, [activation, ready]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the project.addLocal keybinding (capture phase so it beats focused terminals) and desktop menu/preview action
  useEffect(() => {
    if (bridge?.pickFolder === undefined) return;
    const disposeCommand = registerCommands(
      {
        "project.addLocal": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          void pickAndOpenLocalProject();
        },
      },
      { capture: true },
    );
    const disposeMenuAction = registerMenuAction("project.addLocal", () => {
      void pickAndOpenLocalProject();
    });
    return () => {
      disposeCommand();
      disposeMenuAction();
    };
  }, [bridge]);

  return null;
}
