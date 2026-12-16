import type { EnvironmentId } from "@t3tools/contracts";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { usePrivacyMask } from "~/hooks/usePrivacyMask";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CableIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  GlobeIcon,
  NetworkIcon,
  SquareIcon,
  StarIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn, isMacPlatform } from "../../lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";
import {
  displayProcessName,
  formatStopConfirmMessage,
  type LocalPortRow,
  type partitionLocalPorts,
  type StopStage,
  type StopTarget,
} from "./ThreadServersPanel.logic";

const revealAction =
  "pointer-events-none opacity-0 group-hover/port:pointer-events-auto group-hover/port:opacity-100 group-focus-within/port:pointer-events-auto group-focus-within/port:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

function PortAction({
  label,
  onClick,
  children,
  pressed,
  disabled,
  destructive,
  visible,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  visible?: boolean;
}) {
  return (
    <span className={cn("flex", visible ? "pointer-events-auto" : revealAction)}>
      <SharedTooltipTrigger
        side="left"
        label={label}
        render={
          <ThreadDetailsControl
            size="icon-xs"
            variant="ghost"
            part="icon"
            tone={destructive ? "destructive" : "muted"}
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </SharedTooltipTrigger>
    </span>
  );
}

export function LivePortRow({
  environmentId,
  row,
  current,
  overflow,
  canOpen,
  onOpen,
  onCopy,
  onStar,
  onJump,
  forwardedPort,
  forwarding,
  onForward,
  stopTarget,
  stopping,
  stoppingThisRow,
  onStop,
}: {
  environmentId: EnvironmentId;
  row: LocalPortRow;
  current: boolean;
  overflow: boolean;
  canOpen: boolean;
  onOpen: (event: MouseEvent<HTMLElement>) => void;
  onCopy: () => void;
  onStar: () => void;
  onJump: (() => void) | null;
  forwardedPort: number | undefined;
  forwarding: number | null;
  onForward: (() => void) | null;
  stopTarget: StopTarget | null;
  stopping: boolean;
  stoppingThisRow: boolean;
  onStop: (target: StopTarget, force: boolean) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [pendingStop, setPendingStop] = useState<StopStage | null>(null);
  const view = useOwnerWindow();
  const modifier = isMacPlatform(view.navigator.platform) ? "⌘-click" : "Ctrl-click";
  const { port, pid, url } = row;
  const mask = usePrivacyMask();
  const threadTitle = row.threadId
    ? mask.thread(
        row.threadTitle ?? row.threadId,
        threadKey({ environmentId, threadId: row.threadId }),
      )
    : "";
  const project = row.projectId
    ? projectKey({ environmentId, projectId: row.projectId })
    : undefined;
  const address = url ?? `localhost:${port}`;
  const process = displayProcessName(row.processName);
  const origin = current
    ? row.terminal
      ? gt`Terminal`
      : row.agent
        ? gt`Agent`
        : null
    : row.threadId
      ? threadTitle
      : null;
  const subtitle = [
    forwardedPort !== undefined ? gt`Forwarded to :${{ port: forwardedPort }}` : null,
    !current && row.projectLabel && mask.project(row.projectLabel, project),
    origin,
    process,
    !origin && !row.projectLabel && pid !== null ? gt`PID ${{ pid }}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const Icon = url === null ? NetworkIcon : GlobeIcon;
  const activate = (event: MouseEvent<HTMLElement>) => {
    if (event.button > 1) return;
    if (url === null) onCopy();
    else onOpen(event);
  };
  const confirm = async (target: StopTarget) => {
    const needsForce = await onStop(target, pendingStop === "confirm-kill");
    setPendingStop(needsForce ? "confirm-kill" : null);
  };
  return (
    <li data-thread-details-server-overflow={overflow || undefined}>
      <div className="group/port @container relative flex min-w-0 items-center rounded-lg">
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <ThreadDetailsControl
                size="sm"
                variant="ghost"
                part="row"
                multiline
                disabled={url !== null && !canOpen}
                onClick={activate}
                onAuxClick={activate}
              />
            }
          >
            <Icon
              aria-hidden
              className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "@max-[248px]:hidden")}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate pe-24 text-sm font-medium leading-4 text-foreground/85">
                localhost:{port}
              </span>
              <span className="flex min-w-0 items-center gap-1 text-2xs font-normal leading-4 text-muted-foreground">
                {url === null || row.protocol === "https" ? (
                  <span className="shrink-0 font-medium">{url === null ? gt`TCP` : gt`HTTPS`}</span>
                ) : null}
                <span className="truncate">{subtitle}</span>
              </span>
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left">
            <div className="flex max-w-72 flex-col gap-0.5 wrap-anywhere">
              <span>{address}</span>
              {pid !== null && <span>{gt`PID ${{ pid }}`}</span>}
              {row.cwd && <span>{mask.path(row.cwd, project, row.checkoutRoot ?? undefined)}</span>}
              {subtitle && <span>{subtitle}</span>}
              <span className="text-muted-foreground">
                {url === null
                  ? gt`Click to copy ${{ address }}.`
                  : gt`Open in the browser panel. ${{ modifier }} for your browser.`}
              </span>
            </div>
          </TooltipPopup>
        </Tooltip>
        <div className="pointer-events-none absolute end-1 top-0.5 flex items-center">
          {onJump && (
            <PortAction label={gt`Open thread ${{ title: threadTitle }}`} onClick={onJump}>
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </PortAction>
          )}
          <PortAction label={gt`Copy ${{ address }}`} onClick={onCopy}>
            <CopyIcon aria-hidden className="size-3.5" />
          </PortAction>
          {stopTarget && (
            <PortAction
              label={gt`Stop localhost:${{ port }}`}
              destructive
              disabled={stopping}
              onClick={() => setPendingStop("confirm-term")}
            >
              {stoppingThisRow ? (
                <Spinner aria-hidden size="xs" />
              ) : (
                <SquareIcon aria-hidden className="size-3 fill-current" />
              )}
            </PortAction>
          )}
          {onForward && (
            <PortAction
              label={
                forwardedPort !== undefined
                  ? gt`Stop forwarding localhost:${{ port }}`
                  : gt`Forward localhost:${{ port }} to this machine`
              }
              pressed={forwardedPort !== undefined}
              visible={forwardedPort !== undefined}
              disabled={forwarding !== null}
              onClick={onForward}
            >
              {forwarding === port ? (
                <Spinner aria-hidden size="xs" />
              ) : (
                <CableIcon
                  aria-hidden
                  className={cn("size-3.5", forwardedPort !== undefined && "text-primary")}
                />
              )}
            </PortAction>
          )}
          <PortAction
            label={
              row.isFavorite ? gt`Unstar localhost:${{ port }}` : gt`Star localhost:${{ port }}`
            }
            pressed={row.isFavorite}
            visible={row.isFavorite}
            onClick={onStar}
          >
            <StarIcon
              aria-hidden
              className={cn(
                "size-3.5",
                row.isFavorite && "fill-current text-warning dark:text-warning-foreground",
              )}
            />
          </PortAction>
        </div>
      </div>
      {pendingStop && stopTarget && (
        <div
          className="mx-2 mb-1 rounded-md bg-muted/50 p-2 text-xs wrap-anywhere"
          data-thread-details-server-overflow={(!overflow && current) || undefined}
        >
          <p role="status">{formatStopConfirmMessage(stopTarget, pendingStop, m)}</p>
          <div className="mt-1 flex justify-end gap-1">
            <ThreadDetailsControl
              part="meta"
              tone="muted"
              disabled={stopping}
              onClick={() => setPendingStop(null)}
            >
              <T>Cancel</T>
            </ThreadDetailsControl>
            <ThreadDetailsControl
              part="meta"
              tone="destructive"
              disabled={stopping}
              onClick={() => void confirm(stopTarget)}
            >
              {stoppingThisRow && <Spinner aria-hidden size="xs" />}
              {pendingStop === "confirm-kill" ? gt`Force kill` : gt`Stop`}
            </ThreadDetailsControl>
          </div>
        </div>
      )}
    </li>
  );
}

function DisclosureIcon({ open }: { open: boolean }) {
  return (
    <ChevronDownIcon
      aria-hidden
      className={cn("size-3.5 shrink-0 text-muted-foreground", !open && "-rotate-90 rtl:rotate-90")}
    />
  );
}

export function LivePortsExternalSection({
  groups,
  renderRow,
  open,
  onOpenChange,
  tcpEnabled,
  onToggleTcp,
  status,
}: {
  groups: ReturnType<typeof partitionLocalPorts>;
  renderRow: (row: LocalPortRow) => ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tcpEnabled: boolean;
  onToggleTcp: () => void;
  status: string | null;
}) {
  const gt = useGT();
  const [processesOpen, setProcessesOpen] = useState(false);
  const { favorites, otherThreads, projectCheckouts, otherProcesses } = groups;
  const count =
    favorites.length + otherThreads.length + projectCheckouts.length + otherProcesses.length;
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger render={<ThreadDetailsControl tone="muted" />}>
        <DisclosureIcon open={open} />
        <span className="truncate">
          <T>Other local ports</T>
        </span>
        {count > 0 && (
          <span className="ms-auto rounded bg-muted px-1.5 text-2xs tabular-nums">{count}</span>
        )}
      </CollapsibleTrigger>
      <CollapsiblePanel data-thread-details-server-overflow>
        <div className="flex flex-wrap items-center gap-1 px-2 py-1 text-2xs text-muted-foreground">
          <ThreadDetailsControl
            part="meta"
            aria-pressed={tcpEnabled}
            tone={tcpEnabled ? "primary" : "muted"}
            onClick={onToggleTcp}
          >
            {tcpEnabled && <CheckIcon aria-hidden className="size-3" />}
            <T>API &amp; DB TCP</T>
          </ThreadDetailsControl>
          {status && <span role="status">{status}</span>}
        </div>
        {[
          { label: gt`Pinned`, rows: favorites },
          { label: gt`Other threads`, rows: otherThreads },
          { label: gt`Other checkouts`, rows: projectCheckouts },
        ].map(
          ({ label, rows }) =>
            rows.length > 0 && (
              <div key={label}>
                <h4 className="px-2.5 pt-1 text-2xs font-medium text-muted-foreground">{label}</h4>
                <ul className="m-0 list-none p-0">{rows.map(renderRow)}</ul>
              </div>
            ),
        )}
        {otherProcesses.length > 0 && (
          <Collapsible open={processesOpen} onOpenChange={setProcessesOpen}>
            <CollapsibleTrigger render={<ThreadDetailsControl tone="muted" />}>
              <DisclosureIcon open={processesOpen} />
              <span className="text-2xs">
                <T>
                  Other processes (<Var>{otherProcesses.length}</Var>)
                </T>
              </span>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <ul className="m-0 list-none p-0">{otherProcesses.map(renderRow)}</ul>
            </CollapsiblePanel>
          </Collapsible>
        )}
        {!count && !status && (
          <p className="px-2.5 py-1 text-2xs text-muted-foreground">
            <T>No other local ports</T>
          </p>
        )}
      </CollapsiblePanel>
    </Collapsible>
  );
}
