import { projectKey } from "@t3tools/client-runtime/state/entities";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { type Msg, msg, T, useGT, useMessages } from "gt-react";
import { SettingsIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useClientSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { isEditableFocused } from "../../lib/editableFocus";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  type CommandCenterTabContext,
  type CommandCenterTabExtension,
  useRecapOverlayStore,
} from "../../state/recapOverlayStore";
import { useTriageWorkspaceSnapshot } from "../../state/triageWorkspace";
import { revealThreadPopout } from "../../threadPopoutStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { AutopilotPlanBoardView } from "./AutopilotPlanBoardView";
import { RecapTriageView, type TriageKeys } from "./RecapTriageView";

const tabs = [
  { id: "needs-you", label: msg("Needs You") },
  { id: "unread-done", label: msg("Unread Done") },
  { id: "drafts-queued", label: msg("Drafts & Queued") },
  { id: "working", label: msg("Working") },
] as const;
const plans: readonly CommandCenterTabExtension[] = [
  {
    id: "plans",
    label: msg({ context: "Command Center tab" })`Plans` as Msg,
    enabled: true,
    render: (context) => <AutopilotPlanBoardView context={context} />,
  },
];
export function CommandCenterOverlay({
  extensions,
}: {
  readonly extensions?: readonly CommandCenterTabExtension[];
}) {
  const open = useRecapOverlayStore((s) => s.open);
  const selected = useRecapOverlayStore((s) => s.activeTab);
  const planBoardEnabled = useClientSettings((s) => s.planBoardEnabled);
  const enabled = (extensions ?? (planBoardEnabled ? plans : [])).filter((tab) => tab.enabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile the shared overlay controller with the installed extensions, including while closed.
  useEffect(() => {
    if (selected === "plans")
      useRecapOverlayStore.getState().reconcileActiveTab(new Set(enabled.map((t) => t.id)));
  }, [enabled, selected]);
  return open ? createPortal(<Center extensions={enabled} />, document.body) : null;
}

function Center({ extensions }: { extensions: readonly CommandCenterTabExtension[] }) {
  const router = useRouter();
  const gt = useGT();
  const mask = usePrivacyMask();
  const m = useMessages();
  const title = useId();
  const modal = useRef<HTMLDialogElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A removed tab or completed action can take the focused control out of the dialog.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) modal.current?.focus();
  });
  const search = useRef<HTMLInputElement>(null);
  const keys = useRef<TriageKeys>(null);
  const {
    activeTab,
    setActiveTab,
    projectFilter,
    setProjectFilter,
    closeOverlay,
    returnFocusElement,
  } = useRecapOverlayStore();
  const [searchQuery, setQuery] = useState("");
  const snapshot = useTriageWorkspaceSnapshot();
  const projects = useProjects();
  const project =
    projectFilter &&
    snapshot.items.find((i) => scopedProjectKey(i.projectRef) === scopedProjectKey(projectFilter));
  function openThread(ref: ScopedThreadRef) {
    closeOverlay();
    if (!revealThreadPopout(ref))
      void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  }
  const context: CommandCenterTabContext = {
    snapshot,
    projectFilter,
    setProjectFilter,
    searchQuery,
    closeOverlay,
    openThread,
    openThreadFile(ref, path, line) {
      useRightPanelStore.getState().openFile(ref, path, line);
      openThread(ref);
    },
    openRecapSettings() {
      closeOverlay();
      void router.navigate({ to: "/settings/threads", hash: "recap-and-plans" });
    },
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Enter the browser's modal top layer and restore the original trigger on dismissal.
  useLayoutEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.focus();
    return () => {
      dialog.close();
      if (returnFocusElement?.isConnected) returnFocusElement.focus({ preventScroll: true });
    };
  }, [returnFocusElement]);
  function keyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (
      event.key === "Escape" &&
      (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
    ) {
      event.preventDefault();
      return;
    }
    const { key, currentTarget: dialog, target } = event;
    if (key === "Tab") {
      const stops = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:enabled,input:enabled,textarea:enabled,select:enabled,a[href],summary,[tabindex="0"]',
        ),
      ).filter((node) => node.tabIndex >= 0 && node.getClientRects().length);
      if (target === dialog || target === (event.shiftKey ? stops[0] : stops.at(-1))) {
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (key === "Escape") {
      if (!keys.current?.handle(key)) {
        if (target === search.current) {
          setQuery("");
          dialog.focus();
        } else if (isEditableFocused(target)) dialog.focus();
        else closeOverlay();
      } else if (target !== search.current) dialog.focus();
    } else if (isEditableFocused(target)) return;
    else if (key === "/") search.current?.focus();
    else if (key === "Enter" && target instanceof Element && target.closest("button,a")) return;
    else if (!keys.current?.handle(key, event.repeat)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  const allTabs = [
    ...tabs.map((t) => ({ ...t, badgeCount: snapshot.counts[t.id] })),
    ...extensions,
  ];
  return (
    <dialog
      ref={modal}
      aria-modal="true"
      aria-labelledby={title}
      onKeyDown={keyDown}
      onCancel={(event) => {
        event.preventDefault();
        if (!keys.current?.handle("Escape")) closeOverlay();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeOverlay();
      }}
      className="fixed inset-x-0 top-[8vh] mx-auto w-[min(92vw,1080px)] max-w-none overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl backdrop:bg-black/40 sm:w-[min(80vw,1080px)] [-webkit-app-region:no-drag]"
    >
      <div className="flex max-h-[82dvh] flex-col">
        <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
          <h2 id={title} className="mr-auto text-base font-semibold">
            <T>Recap</T>
          </h2>
          {projectFilter && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => setProjectFilter(null)}
              aria-label={gt`Clear project filter`}
            >
              <span className="max-w-32 truncate">
                {mask.project(
                  project?.projectTitle ??
                    projects.find(
                      (p) =>
                        p.environmentId === projectFilter.environmentId &&
                        p.id === projectFilter.projectId,
                    )?.title ??
                    projectFilter.projectId,
                  projectKey(projectFilter),
                )}
              </span>
              <XIcon />
            </Button>
          )}
          <div className="order-last w-full sm:order-none sm:w-64">
            <Input
              ref={search}
              nativeInput
              type="search"
              aria-label={gt`Search Recap`}
              placeholder={
                activeTab === "plans"
                  ? gt`Search plans, branches or threads…`
                  : gt`Search threads or projects…`
              }
              value={searchQuery}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Recap settings`}
            title={gt`Recap settings`}
            onClick={context.openRecapSettings}
          >
            <SettingsIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Close Recap`}
            onClick={closeOverlay}
          >
            <XIcon />
          </Button>
        </header>
        <nav
          aria-label={gt`Recap views`}
          className="flex shrink-0 gap-1 overflow-x-auto border-b px-3 pb-3 [@media(min-height:540px)]:flex-wrap"
        >
          {allTabs.map((t) => (
            <Button
              key={t.id}
              variant={activeTab === t.id ? "secondary" : "ghost-muted"}
              aria-pressed={activeTab === t.id}
              size="sm"
              onClick={() => setActiveTab(t.id)}
            >
              {m(t.label)}
              {t.badgeCount !== undefined && (
                <Badge size="sm" variant="outline">
                  {t.badgeCount}
                </Badge>
              )}
            </Button>
          ))}
        </nav>
        {activeTab === "plans" ? (
          <div className="overflow-auto">
            {extensions.find((t) => t.id === activeTab)?.render(context)}
          </div>
        ) : (
          <RecapTriageView ref={keys} context={context} tab={activeTab} />
        )}
        {activeTab !== "plans" && (
          <footer className="hidden flex-wrap gap-x-4 gap-y-1 border-t px-5 py-3 text-xs text-muted-foreground sm:flex">
            {[
              ["↑↓ / j k", gt`Move`],
              ["Enter", gt`Open`],
              ["r", gt`Reply`],
              ["u", gt`Read / unread`],
              ["e", gt`Settle`],
              ["s", gt`Snooze`],
              ["t", gt`Better title`],
              ["z", gt`Undo`],
              ["/", gt`Search`],
              ["Esc", gt`Close`],
            ].map(([key, label]) => (
              <span key={key}>
                <kbd className="font-medium text-foreground">{key}</kbd> {label}
              </span>
            ))}
          </footer>
        )}
      </div>
    </dialog>
  );
}
