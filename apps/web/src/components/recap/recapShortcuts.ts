import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEffect, useState } from "react";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { registerCommands, registerMenuAction } from "../../shortcuts/dispatcher";
import { environmentPresentations } from "../../state/presentation";
import { recapEnvironment } from "../../state/recap";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUiStateStore } from "../../uiStateStore";
import { resolveDoneThreadKeys, useSnoozeWakeClock } from "../Sidebar.logic";

export function registerRecapShellCommands() {
  const toggle = () => useRecapOverlayStore.getState().toggleOverlay();
  const stopKeys = registerCommands(
    {
      "recap.toggle": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle();
      },
    },
    { capture: true },
  );
  const stopMenu = registerMenuAction("recap.toggle", toggle);
  return () => {
    stopKeys();
    stopMenu();
  };
}

export const recapOperateAtom = Atom.family((id: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentPresentations.connectionPhaseAtom(id)) === "connected" &&
      get(recapEnvironment.refresh.permissionAtom(id)),
  ),
);

const idle = Atom.make([]);
const eligible = Atom.make((get) =>
  get(environmentThreadShells.navigationThreadShellsAtom).filter((thread) => {
    const id = thread.environmentId;
    return (
      thread.latestRun?.runId &&
      thread.deletedAt === null &&
      thread.settledOverride !== "settled" &&
      get(recapOperateAtom(id))
    );
  }),
);

export function useRecapQuietPrewarm() {
  const visible = useDocumentVisible();
  const enabled =
    useClientSettings((s) => s.recapAiHighlightsEnabled && s.recapPrewarmEnabled) && visible;
  const threads = useAtomValue(enabled ? eligible : idle);
  const visits = useUiStateStore((s) => (enabled ? s.threadLastVisitedAtById : null));
  const refresh = useAtomCommand(recapEnvironment.refresh, { reportFailure: false });
  const [warmed, setWarmed] = useState<ReadonlySet<string>>(() => new Set());
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  const done = resolveDoneThreadKeys(
    threads.filter((t) => !effectiveSnoozed(t, { now })),
    visits ?? {},
    now,
  );
  const byKey = new Map(
    threads.map((t) => [scopedThreadKey({ environmentId: t.environmentId, threadId: t.id }), t]),
  );
  const candidateKey = done
    .slice(0, 300)
    .find((key) => !warmed.has(JSON.stringify([key, byKey.get(key)?.latestRun?.runId])));
  const candidate = candidateKey ? byKey.get(candidateKey) : undefined;
  const environmentId = candidate?.environmentId;
  const threadId = candidate?.id;
  const runId = candidate?.latestRun?.runId;
  const run = useStableCallback(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep one quiet timer tied to the connected, visible unread run and abort on loss of eligibility.
  useEffect(() => {
    if (!environmentId || !threadId || !runId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      if (document.hidden) return;
      await run({ environmentId, input: { threadId, runId } }, { signal: controller.signal });
      if (!controller.signal.aborted) {
        const key = scopedThreadKey({ environmentId, threadId });
        setWarmed((previous) => new Set([...previous, JSON.stringify([key, runId])].slice(-300)));
      }
    }, 30000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [environmentId, threadId, runId, run]);
}
