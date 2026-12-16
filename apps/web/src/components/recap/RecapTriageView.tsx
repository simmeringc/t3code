import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentThreadShell,
  threadRuntimeCanArchive,
  formatWorkingDurationLabel,
} from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import { type ScopedThreadRef, type ThreadRecapEntry } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages, msg } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useClientSettings, useClientSettingsHydrated } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell, useQuietThreadShell } from "../../state/entities";
import { recapOperateAtom } from "./recapShortcuts";
import { recapEnvironment } from "../../state/recap";
import type {
  CommandCenterCoreTabId as Tab,
  CommandCenterTabContext,
} from "../../state/recapOverlayStore";
import { threadEnvironment } from "../../state/threads";
import type { TriageWorkspaceItemV1 as Item } from "../../state/triageWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSnoozePresets, pickSnoozePreset, type SnoozePreset } from "../Sidebar.snooze";
import { canMarkLatestRunUnread } from "../threadActionMenu.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  actionsFor,
  filterItems,
  parseRecapQueryKey,
  recapQueryKey,
  snoozeLabel,
  undoAction,
  type Revision,
  type Undo,
  type Reversible,
} from "./RecapTriageView.logic";

const requestLabels = {
  approval: msg("Approval required"),
  user_input: msg("Input requested"),
  secret: msg("Secret requested"),
  link: msg("Link requested"),
  plan: msg("Review plan"),
};
const notices = {
  visit: msg("Marked read"),
  markUnread: msg("Marked unread"),
  settle: msg("Settled"),
  snooze: msg("Snoozed"),
};
const visibleRecapsAtom = Atom.family((queryKey: string) => {
  const { envIds, batches } = parseRecapQueryKey(queryKey);
  return Atom.make((get) => {
    const operate = new Set(envIds.filter((id) => get(recapOperateAtom(id))));
    const entries = new Map<string, ThreadRecapEntry>();
    for (const batch of batches) {
      const result = get(recapEnvironment.get(batch));
      if (result._tag !== "Success") continue;
      for (const entry of result.value.entries) {
        entries.set(
          scopedThreadKey({ environmentId: batch.environmentId, threadId: entry.threadId }),
          entry,
        );
      }
    }
    return { operate, entries };
  }).pipe(Atom.setIdleTTL(0));
});

function useHighlights(tabItems: readonly Item[], visibleItems: readonly Item[], tab: Tab) {
  const hydrated = useClientSettingsHydrated();
  const enabled = useClientSettings((s) => s.recapAiHighlightsEnabled) && hydrated;
  const { entries, operate } = useAtomValue(visibleRecapsAtom(recapQueryKey(tabItems)));
  const [results, setResults] = useState<ReadonlyMap<string, ThreadRecapEntry | null>>(
    () => new Map(),
  );
  const [manual, setManual] = useState<string | null>(null);
  const refresh = useStableCallback(
    useAtomCommand(recapEnvironment.refresh, { reportFailure: false }),
  );
  const canRefresh = (item: Item) => {
    const entry = entries.get(item.threadKey);
    return (
      enabled &&
      !!item.latestRunId &&
      operate.has(item.threadRef.environmentId) &&
      entry?.runId === item.latestRunId &&
      (entry.source === "ai" || (entry.source === "excerpt" && entry.generationState !== "ready"))
    );
  };
  const keyFor = (item: Item) =>
    JSON.stringify([
      item.threadKey,
      item.latestRunId,
      entries.get(item.threadKey)?.messageId,
      entries.get(item.threadKey)?.messageUpdatedAt,
    ]);
  const requested = visibleItems.find((i) => canRefresh(i) && keyFor(i) === manual);
  if (manual !== null && !requested) setManual(null);
  const next =
    requested ??
    (tab === "needs-you" || tab === "unread-done"
      ? visibleItems.find(
          (item) =>
            canRefresh(item) &&
            entries.get(item.threadKey)?.source === "excerpt" &&
            entries.get(item.threadKey)?.generationState === "not_requested" &&
            !results.has(keyFor(item)),
        )
      : undefined);
  const key = next ? keyFor(next) : null;
  const environmentId = next?.threadRef.environmentId;
  const threadId = next?.threadRef.threadId;
  const runId = next?.latestRunId;
  const force = !!requested;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- One visible run at a time. Unmount, permission loss and preference changes abort the active request.
  useEffect(() => {
    if (!key || !environmentId || !threadId || !runId) return;
    const controller = new AbortController();
    void refresh(
      { environmentId, input: { threadId, runId, force } },
      { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted) return;
      const entry = result._tag === "Success" ? result.value.entry : null;
      setResults((prev) => new Map(prev).set(key, entry));
      setManual(null);
    });
    return () => controller.abort();
  }, [environmentId, threadId, runId, force, key, refresh]);
  return {
    operate,
    forItem(item: Item) {
      const id = keyFor(item);
      const entry = results.get(id) ?? entries.get(item.threadKey);
      return {
        entry: entry?.runId === item.latestRunId ? entry : undefined,
        enabled,
        refreshing: key === id,
        refresh: canRefresh(item) ? () => setManual(id) : null,
      };
    },
  };
}

function readAction(thread: EnvironmentThreadShell | null, visited: string | undefined) {
  if (
    !thread ||
    !canMarkLatestRunUnread(thread.latestRun) ||
    !threadRuntimeCanArchive(thread.runtime) ||
    thread.source.latestRunQuiet
  )
    return null;
  return hasUnseenCompletion({
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visited),
  })
    ? "visit"
    : "markUnread";
}
function revision(thread: EnvironmentThreadShell | null): Revision | null {
  return (
    thread && {
      updatedAt: thread.updatedAt,
      latestRunId: thread.latestRun?.runId ?? null,
      settledOverride: thread.settledOverride,
      settledAt: thread.settledAt,
      snoozedAt: thread.snoozedAt,
      snoozedUntil: thread.snoozedUntil,
    }
  );
}

function useTriageActions() {
  const gt = useGT();
  const [undo, setUndo] = useState<Undo | null>(null);
  const [busy, setBusy] = useState<{ key: string; title: boolean } | null>(null);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const settle = useOrchestrationCommand(threadEnvironment.settle);
  const snooze = useOrchestrationCommand(threadEnvironment.snooze);
  const unsettle = useOrchestrationCommand(threadEnvironment.unsettle);
  const unsnooze = useOrchestrationCommand(threadEnvironment.unsnooze);
  const visit = useOrchestrationCommand(threadEnvironment.visit);
  const unread = useOrchestrationCommand(threadEnvironment.markUnread);
  const title = useOrchestrationCommand(threadEnvironment.regenerateTitle);
  const send = useOrchestrationCommand(threadEnvironment.startTurn);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expire the acknowledged undo even when the workspace has no updates.
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, undo.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [undo]);
  async function run(
    ref: ScopedThreadRef,
    isTitle: boolean,
    execute: (thread: EnvironmentThreadShell) => Promise<boolean>,
  ) {
    if (lock.current) return false;
    const thread = readThreadShell(ref);
    if (!thread || !appAtomRegistry.get(recapOperateAtom(ref.environmentId))) {
      setError(gt`Thread unavailable`);
      return false;
    }
    lock.current = true;
    setError("");
    setBusy({ key: scopedThreadKey(ref), title: isTitle });
    const ok = await execute(thread).catch(() => false);
    lock.current = false;
    setBusy(null);
    if (!ok) setError(gt`Could not complete this action. Check the thread and try again.`);
    return ok;
  }
  async function changeRead(thread: EnvironmentThreadShell, action: "visit" | "markUnread") {
    const { id: threadId, environmentId } = thread;
    const completed = thread.latestRun?.completedAt;
    const visitedAt =
      completed && Date.parse(completed) > Date.parse(thread.updatedAt)
        ? completed
        : thread.updatedAt;
    return action === "visit"
      ? visit({ environmentId, input: { threadId, visitedAt } })
      : unread({ environmentId, input: { threadId } });
  }
  function change(
    item: Item,
    ...[action, until]: [Exclude<Reversible, "snooze">] | ["snooze", string]
  ) {
    const { threadRef } = item;
    const { environmentId, threadId } = threadRef;
    return run(threadRef, false, async (thread) => {
      const result =
        action === "settle"
          ? await settle({ environmentId, input: { threadId } })
          : action === "snooze"
            ? await snooze({ environmentId, input: { threadId, snoozedUntil: until } })
            : await changeRead(thread, action);
      if (result._tag !== "Success") return false;
      const current = revision(readThreadShell(threadRef));
      const queued = appAtomRegistry
        .get(threadEnvironment.pendingSyncAtom(environmentId))
        .has(threadId);
      setUndo(
        current && !queued && current.latestRunId === item.latestRunId
          ? {
              updatedAt: current.updatedAt,
              latestRunId: current.latestRunId,
              threadRef,
              action,
              ...(action === "snooze" ? { snoozedUntil: until } : {}),
              expires: Date.now() + 6000,
            }
          : null,
      );
      return true;
    });
  }
  function reverse() {
    if (!undo) return;
    const { environmentId, threadId } = undo.threadRef;
    void run(undo.threadRef, false, async (thread) => {
      const action = undoAction(undo, revision(thread), Date.now());
      setUndo(null);
      if (!action) return false;
      const target = { environmentId, input: { threadId, reason: "user" as const } };
      const result =
        action === "unsettle"
          ? await unsettle(target)
          : action === "unsnooze"
            ? await unsnooze(target)
            : await changeRead(thread, action);
      return result._tag === "Success";
    });
  }
  function reply(item: Item, text: string) {
    return run(item.threadRef, false, async (thread) => {
      if (
        item.pendingRequest ||
        resolveThreadRequest(thread) ||
        thread.source.pendingRuntimeRequest ||
        !text.trim()
      )
        return false;
      const result = await send({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          message: { messageId: newMessageId(), role: "user", text: text.trim(), attachments: [] },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          modelSelection: thread.modelSelection,
          dispatchMode: actionsFor(item, true).queue ? "queue" : "auto",
        },
      });
      return result._tag === "Success";
    });
  }
  function rename(item: Item) {
    const { threadId, environmentId } = item.threadRef;
    return run(
      item.threadRef,
      true,
      async () => (await title({ environmentId, input: { threadId } }))._tag === "Success",
    );
  }
  return { busy, error, undo, change, reverse, reply, rename };
}

export interface TriageKeys {
  handle: (key: string, repeat?: boolean) => boolean;
}
type Props = { ref: Ref<TriageKeys>; tab: Tab; context: CommandCenterTabContext };
type Reply = { key: string; text: string };
type SnoozeMenu = { key: string; presets: readonly SnoozePreset[] };
export function RecapTriageView({ ref, tab, context }: Props) {
  const mask = usePrivacyMask();
  const m = useMessages();
  const gt = useGT();
  const { snapshot, projectFilter, searchQuery } = context;
  const tabItems = snapshot.buckets[tab];
  const items = filterItems(tabItems, projectFilter, searchQuery);
  const data = useHighlights(tabItems, items, tab);
  const actions = useTriageActions();
  const [selection, select] = useState<string | null>(null);
  const [editor, edit] = useState<Reply | null>(null);
  const [menu, setMenu] = useState<SnoozeMenu | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const visibleEditor = editor && items.some((i) => i.threadKey === editor.key) ? editor : null;
  const visibleMenu = menu && items.some((i) => i.threadKey === menu.key) ? menu : null;
  const current = items.find((i) => i.threadKey === selection) ?? items[0];
  const timestamp = useClientSettings((s) => s.timestampFormat);
  function move(index: number) {
    const next = items[Math.max(0, Math.min(items.length - 1, index))];
    if (!next) return;
    select(next.threadKey);
    const node = list.current?.children[items.indexOf(next)];
    if (node instanceof HTMLElement) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "nearest" });
    }
  }
  function act(item: Item, key: string) {
    if (key === "Enter") {
      context.openThread(item.threadRef);
      return;
    }
    const id = item.threadRef.environmentId;
    if (!data.operate.has(id) || actions.busy) return;
    select(item.threadKey);
    const allowed = actionsFor(item, true);
    if (key === "r" && allowed.reply) {
      setMenu(null);
      if (editor?.key === item.threadKey) list.current?.querySelector("textarea")?.focus();
      else edit({ key: item.threadKey, text: "" });
    }
    if (key === "s" && allowed.snooze)
      setMenu({
        key: item.threadKey,
        presets: resolveSnoozePresets(new Date(), timestamp, id, m),
      });
    if (key === "t" && allowed.title) void actions.rename(item);
    if (key === "e" && allowed.settle) void actions.change(item, "settle");
    if (key === "u") {
      const action = readAction(
        readThreadShell(item.threadRef),
        useUiStateStore.getState().threadLastVisitedAtById[item.threadKey],
      );
      if (action) void actions.change(item, action);
    }
  }
  useImperativeHandle(ref, () => ({
    handle(key, repeat) {
      if (key === "Escape" && visibleMenu) {
        setMenu(null);
        return true;
      }
      if (key === "Escape" && visibleEditor) {
        edit(null);
        return true;
      }
      if (key === "ArrowDown" || key === "j" || key === "ArrowUp" || key === "k") {
        if (current) move(items.indexOf(current) + (key === "j" || key === "ArrowDown" ? 1 : -1));
        return true;
      }
      if (key === "z" && actions.undo) {
        if (!repeat) actions.reverse();
        return true;
      }
      if (!current || !["Enter", "r", "s", "t", "u", "e"].includes(key)) return false;
      if (!repeat) act(current, key);
      return true;
    },
  }));
  async function submit(item: Item) {
    if (editor?.key !== item.threadKey || !editor.text.trim()) return;
    if (await actions.reply(item, editor.text)) {
      edit(null);
      move(items.indexOf(item) + 1);
    }
  }
  return (
    <>
      <div
        ref={list}
        className="min-h-36 space-y-3 overflow-y-auto overscroll-contain bg-muted/25 p-3 sm:p-4"
      >
        {items.length === 0 && (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {projectFilter || searchQuery ? gt`No matching threads` : gt`Nothing here right now`}
          </p>
        )}
        {items.map((item) => {
          const { threadKey: key, threadRef } = item;
          const allowed = actionsFor(item, data.operate.has(threadRef.environmentId));
          const active = editor?.key === key ? editor : null;
          const snoozeMenu = menu?.key === key ? menu : null;
          return (
            <article
              key={key}
              tabIndex={-1}
              aria-label={mask.thread(item.title, threadKey(threadRef))}
              onFocus={() => select(key)}
              onClick={() => select(key)}
              className={`space-y-3 rounded-lg border bg-card p-4 text-sm wrap-anywhere outline-none ${item === current ? "border-ring ring-1 ring-ring/40" : "border-border"}`}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Button
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => context.setProjectFilter(item.projectRef)}
                >
                  <span className="max-w-52 truncate">
                    {mask.project(item.projectTitle, projectKey(item.projectRef))}
                  </span>
                </Button>
                {item.branch && (
                  <span className="max-w-60 truncate">{mask.branch(item.branch)}</span>
                )}
                {item.pullRequestBadge && (
                  <Badge variant="outline">
                    #{item.pullRequestBadge.number} {item.pullRequestBadge.status}
                  </Badge>
                )}
                {item.modelBadge && (
                  <Badge variant="secondary">
                    <span className="max-w-52 truncate">{item.modelBadge.model}</span>
                  </Badge>
                )}
                {item.waitAgeMs !== null && (
                  <span className="ml-auto tabular-nums">{gt`Waiting ${{ duration: formatWorkingDurationLabel(item.waitAgeMs, m) }}`}</span>
                )}
              </div>
              <h3 className="font-semibold">
                {mask.thread(item.title, threadKey(threadRef))}{" "}
                {actions.busy?.key === key && actions.busy.title && (
                  <span role="status">
                    <T>Updating title…</T>
                  </span>
                )}
              </h3>
              <CardBody item={item} {...data.forItem(item)} />
              <div className="flex flex-wrap items-center gap-1">
                <Button size="xs" onClick={() => act(item, "Enter")}>
                  {item.pendingRequest ? gt`Open to answer` : gt`Open thread`}
                </Button>
                {allowed.reply && !active && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!!actions.busy}
                    onClick={() => act(item, "r")}
                  >
                    <T>Reply</T>
                  </Button>
                )}
                {allowed.settle && (
                  <>
                    <ReadButton
                      item={item}
                      disabled={!!actions.busy}
                      onClick={() => act(item, "u")}
                    />
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={!!actions.busy}
                      onClick={() => act(item, "e")}
                    >
                      <T>Settle</T>
                    </Button>
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={!!actions.busy}
                      onClick={() => act(item, "s")}
                    >
                      <T>Snooze</T>
                    </Button>
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={!!actions.busy}
                      onClick={() => act(item, "t")}
                    >
                      <T>Better title</T>
                    </Button>
                  </>
                )}
              </div>
              {snoozeMenu && allowed.snooze && (
                <div
                  role="group"
                  aria-label={gt`Snooze until`}
                  className="flex flex-wrap gap-2 border-t pt-3"
                >
                  {snoozeMenu.presets.map((preset, index) => (
                    <Button
                      key={preset.id}
                      autoFocus={index === 0}
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const choice = pickSnoozePreset(
                          snoozeMenu.presets,
                          preset.id,
                          timestamp,
                          threadRef.environmentId,
                          m,
                        );
                        setMenu(null);
                        if (choice) void actions.change(item, "snooze", choice.snoozedUntil);
                      }}
                    >
                      {snoozeLabel(preset)}
                    </Button>
                  ))}
                  <Button size="sm" variant="ghost-muted" onClick={() => setMenu(null)}>
                    <T>Cancel</T>
                  </Button>
                </div>
              )}
              {active && allowed.reply && (
                <div className="space-y-2">
                  {item.hasDraft && (
                    <p className="text-xs text-muted-foreground">
                      <T>Your draft stays in the thread. Only this reply will be sent.</T>
                    </p>
                  )}
                  <Textarea
                    autoFocus
                    aria-label={gt`Inline reply`}
                    rows={2}
                    value={active.text}
                    disabled={!!actions.busy}
                    onChange={(event) => edit({ ...active, text: event.currentTarget.value })}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        (event.metaKey || event.ctrlKey) &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        if (!event.repeat) void submit(item);
                      }
                    }}
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      disabled={!!actions.busy}
                      onClick={() => edit(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button
                      size="sm"
                      disabled={!active.text.trim() || !!actions.busy}
                      onClick={() => void submit(item)}
                    >
                      {allowed.queue ? gt`Queue follow-up` : gt`Send`}
                    </Button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
      {actions.error && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive-foreground">
          {actions.error}
        </p>
      )}
      {actions.undo && (
        <div role="status" className="flex items-center justify-between border-t px-4 py-2 text-sm">
          {m(notices[actions.undo.action])}
          <Button size="xs" variant="outline" disabled={!!actions.busy} onClick={actions.reverse}>
            <T>Undo</T>
          </Button>
        </div>
      )}
    </>
  );
}

function ReadButton({
  item,
  disabled,
  onClick,
}: {
  item: Item;
  disabled: boolean;
  onClick: () => void;
}) {
  const visited = useUiStateStore((s) => s.threadLastVisitedAtById[item.threadKey]);
  const action = readAction(useQuietThreadShell(item.threadRef), visited);
  const gt = useGT();
  return action ? (
    <Button variant="ghost-muted" size="xs" disabled={disabled} onClick={onClick}>
      {action === "visit" ? gt`Mark read` : gt`Mark unread`}
    </Button>
  ) : null;
}

function CardBody({
  item,
  entry,
  enabled,
  refresh,
  refreshing,
}: { item: Item } & ReturnType<ReturnType<typeof useHighlights>["forItem"]>) {
  const m = useMessages();
  const gt = useGT();
  const ask = item.pendingRequest;
  const ai = enabled && entry?.source === "ai";
  return (
    <>
      {(ask || item.hasError || item.awarenessPhase === "failed") && (
        <div className="space-y-1 rounded-md bg-muted p-3">
          {ask && (
            <p>
              <strong>
                <T>Ask</T> · {m(requestLabels[ask.kind])}
              </strong>{" "}
              {ask.count > 1 && <Badge variant="warning">{ask.count}</Badge>} {ask.summary}
            </p>
          )}
          {(item.hasError || item.awarenessPhase === "failed") && (
            <p className="text-destructive-foreground">
              <strong>
                <T>Run failed</T>
              </strong>{" "}
              {item.errorSummary}
            </p>
          )}
        </div>
      )}
      {(entry?.excerpt || ai || refresh) && (
        <section className="space-y-1 text-sm text-muted-foreground">
          <div className="flex items-center gap-2 text-xs font-medium">
            {ai ? gt`Highlights` : gt`Reply excerpt`}
            {refresh && (
              <Button
                size="icon-micro"
                variant="ghost-muted"
                disabled={refreshing}
                onClick={refresh}
                aria-label={gt`Refresh highlights`}
                title={gt`Refresh highlights`}
              >
                <RefreshCwIcon />
              </Button>
            )}
            {refreshing && (
              <span role="status">
                <T>Refreshing…</T>
              </span>
            )}
          </div>
          {ai ? (
            <>
              <p className="font-medium text-foreground">{entry.headline}</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {[...new Set(entry.highlights.slice(0, 3))].map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
              {entry.askSummary && (
                <p>
                  <strong>
                    <T>Model-suggested ask</T>
                  </strong>{" "}
                  · {entry.askSummary}
                </p>
              )}
            </>
          ) : (
            <p>{entry?.excerpt || gt`No finalized reply available.`}</p>
          )}
        </section>
      )}
      {item.hasDraft && (
        <p>
          <Badge variant="secondary">
            <T>Draft</T>
          </Badge>{" "}
          {item.draftPreview}
        </p>
      )}
      {!!item.queuedCount && (
        <Badge variant="info">{gt`${{ count: item.queuedCount }} queued`}</Badge>
      )}
    </>
  );
}
