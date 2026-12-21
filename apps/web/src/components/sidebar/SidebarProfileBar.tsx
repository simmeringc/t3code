import { useAtomValue } from "@effect/atom-react";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import {
  scopedProjectKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  SIDEBAR_PROFILE_JUMP_KEYBINDING_COMMANDS,
  type EnvironmentId,
  type SidebarProfile,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, LayersIcon, PlusIcon, SettingsIcon, Trash2Icon } from "lucide-react";
import {
  type PointerEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn, isMacPlatform } from "~/lib/utils";
import { PROJECT_ICON_COLORS, projectIconColorClassName } from "~/projectIconColors";
import { getClientSettings, useClientSettingsHydrated } from "~/hooks/useSettings";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import { useUiStateStore } from "~/uiStateStore";
import {
  useSidebarProfiles,
  useActiveSidebarProfileId,
  setActiveSidebarProfileId,
  createSidebarProfile,
  updateSidebarProfile,
  deleteSidebarProfile,
  cycleSidebarProfile,
  filterVisibleSidebarProfiles,
  profileInitial,
  reorderSidebarProfiles,
  resolveProfileBadges,
  type ProfileBadge,
  getActiveSidebarProfile,
  getSidebarProfiles,
  useCanEditSidebarProfile,
} from "~/sidebarProfilesStore";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Horizontal travel that switches profile, and vertical travel that marks the gesture as a scroll.
const SWIPE_SWITCH_DISTANCE = 60;
const SWIPE_SCROLL_LOCK_DISTANCE = 30;
// A gap this long between wheel events ends the gesture, momentum included.
const SWIPE_IDLE_MS = 180;
const HUD_VISIBLE_MS = 550;
const HUD_FADE_MS = 200;

// Stack motion: the list follows the fingers a little, then the next profile's list slides in
// from the other side, growing as if dealt from a stack. Transforms only, no React renders.
const DRAG_MAX_OFFSET = 18;
const DRAG_MIN_SCALE = 0.985;
const DEAL_OFFSET = 28;
const DEAL_SCALE = 0.96;
const DEAL_MS = 260;
const SETTLE_MS = 160;
const STACK_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function sidebarListOf(root: HTMLElement | null) {
  return (
    root
      ?.closest('[data-slot="sidebar"]')
      ?.querySelector<HTMLElement>('[data-sidebar="content"]') ?? null
  );
}

/** Moves the list with the swipe: `progress` runs from -1 to 1 toward a switch. */
function dragList(list: HTMLElement, progress: number) {
  const clamped = Math.max(-1, Math.min(1, progress));
  const scale = 1 - (1 - DRAG_MIN_SCALE) * Math.abs(clamped);
  list.style.transform = `translateX(${-clamped * DRAG_MAX_OFFSET}px) scale(${scale})`;
  list.style.opacity = String(1 - 0.2 * Math.abs(clamped));
}

/** Returns a dragged list to rest when the swipe falls short. */
function settleList(list: HTMLElement) {
  if (!list.style.transform) return;
  const from = { transform: list.style.transform, opacity: list.style.opacity };
  list.style.transform = "";
  list.style.opacity = "";
  if (prefersReducedMotion()) return;
  list.animate([from, { transform: "none", opacity: 1 }], {
    duration: SETTLE_MS,
    easing: STACK_EASING,
  });
}

/** Slides the new profile's list in from the side the swipe came from. */
function dealList(list: HTMLElement, direction: 1 | -1) {
  list.style.transform = "";
  list.style.opacity = "";
  if (prefersReducedMotion()) return;
  list.animate(
    [
      {
        transform: `translateX(${direction * DEAL_OFFSET}px) scale(${DEAL_SCALE})`,
        opacity: 0.35,
      },
      { transform: "none", opacity: 1 },
    ],
    { duration: DEAL_MS, easing: STACK_EASING },
  );
}

type SwitchProfile = (profile: SidebarProfile | null, direction?: 1 | -1) => void;
let mountedSwitcher: SwitchProfile | undefined;

export function selectSidebarProfile(profileId: string | null): void {
  const settings = getClientSettings();
  if (!settings.sidebarProfilesEnabled) return;
  const profile = getSidebarProfiles().find((item) => item.id === profileId) ?? null;
  if (profileId !== null && !profile) return;
  if (mountedSwitcher) {
    mountedSwitcher(profile);
    return;
  }
  setActiveSidebarProfileId(profileId);
  useUiStateStore.getState().setSidebarProjectScopeKeys(profile?.projectKeys ?? []);
}

function buildProjectKeyEnvironments(
  scopeGroups: readonly SidebarProjectSnapshot[],
): ReadonlyMap<string, ReadonlySet<EnvironmentId>> {
  const map = new Map<string, Set<EnvironmentId>>();
  for (const group of scopeGroups) {
    const envs = map.get(group.projectKey) ?? new Set<EnvironmentId>();
    for (const ref of group.memberProjectRefs) {
      envs.add(ref.environmentId);
    }
    map.set(group.projectKey, envs);
  }
  return map;
}

type ProfileHud = {
  readonly key: number;
  readonly name: string;
  readonly profile: SidebarProfile | null;
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly leaving: boolean;
};

export interface SidebarProfileBarProps {
  readonly onOpenProjectSettings?: (projectGroup: SidebarProjectSnapshot) => void;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly projectScopeKeys: readonly string[];
  readonly hasTemporaryFilter?: boolean;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
}

/**
 * Browser-style profile switcher pinned to the bottom of the sidebar. Each profile remembers a
 * set of projects; switching sets the sidebar's project scope. Double-click or right-click a
 * profile to edit it.
 */
export function SidebarProfileBar({
  onOpenProjectSettings,
  scopeGroups,
  projectGroups,
  threads,
  delegatedUnderParent,
  projectScopeKeys,
  hasTemporaryFilter,
  onSetProjectScopeKeys,
}: SidebarProfileBarProps) {
  const gt = useGT();
  const profiles = useSidebarProfiles();
  const activeProfileId = useActiveSidebarProfileId();
  const hydrated = useClientSettingsHydrated();
  const [editing, setEditing] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const visibleProfiles = filterVisibleSidebarProfiles({
    profiles,
    scopeGroups,
    activeProfileId,
    editingProfileId: editing?.id ?? null,
  });
  const hasProfiles = visibleProfiles.length > 0;
  const { drag, isDragging, handlers } = useProfileDrag(hydrated && visibleProfiles.length > 1);
  const editingProfile =
    hydrated && editing ? profiles.find((profile) => profile.id === editing.id) : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const [hud, setHud] = useState<ProfileHud | null>(null);

  const showHud = (profile: SidebarProfile | null) => {
    const sidebar = rootRef.current?.closest('[data-slot="sidebar"]');
    if (!sidebar) return;
    const { left, top, width, height } = sidebar.getBoundingClientRect();
    setHud((current) => ({
      key: (current?.key ?? 0) + 1,
      name: profile?.name ?? gt`All projects`,
      profile,
      rect: { left, top, width, height },
      leaving: false,
    }));
  };

  const profileIndex = (id: string | null) =>
    id === null ? 0 : visibleProfiles.findIndex((profile) => profile.id === id) + 1;

  // Clicks deal from the side of the chip picked; swipes pass the swipe's direction.
  const switchTo = useStableCallback((profile: SidebarProfile | null, direction?: 1 | -1) => {
    const id = profile?.id ?? null;
    const previous = getActiveSidebarProfile()?.id ?? null;
    const clearableFilter = hasTemporaryFilter ?? (id === null && projectScopeKeys.length > 0);
    if (id === previous && !clearableFilter) return;
    setActiveSidebarProfileId(id);
    onSetProjectScopeKeys(profile?.projectKeys ?? []);
    showHud(profile);
    const list = sidebarListOf(rootRef.current);
    if (list) dealList(list, direction ?? (profileIndex(id) > profileIndex(previous) ? 1 : -1));
  });

  const step = useStableCallback((direction: 1 | -1) => {
    if (!hasProfiles) return;
    switchTo(
      cycleSidebarProfile(visibleProfiles, getActiveSidebarProfile()?.id ?? null, direction),
      direction,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes shell menu and palette commands to the mounted sidebar
  useEffect(() => {
    mountedSwitcher = switchTo;
    const previous = registerMenuAction("sidebar.previousProfile", () => step(-1));
    const next = registerMenuAction("sidebar.nextProfile", () => step(1));
    const jumps = SIDEBAR_PROFILE_JUMP_KEYBINDING_COMMANDS.map((command, index) =>
      registerMenuAction(command, () => {
        if (index === 0) {
          if (visibleProfiles.length) switchTo(null);
          return;
        }
        const target = visibleProfiles[index - 1];
        if (target) switchTo(target);
      }),
    );
    return () => {
      for (const dispose of jumps) dispose();
      previous();
      next();
      if (mountedSwitcher === switchTo) mountedSwitcher = undefined;
    };
  }, [visibleProfiles, step, switchTo]);

  // Two-finger horizontal swipes over the sidebar cycle through profiles, one per gesture.
  // History swipe navigation skips the sidebar while this bar is mounted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to trackpad wheel events on the sidebar element
  useEffect(() => {
    if (!hasProfiles || !isMacPlatform(navigator.platform)) return;
    const sidebar = rootRef.current?.closest<HTMLElement>('[data-slot="sidebar"]');
    if (!sidebar) return;
    let sumX = 0;
    let sumY = 0;
    let done = false;
    let idleTimer: number | undefined;
    const reset = () => {
      const list = sidebarListOf(sidebar);
      if (list && !done) settleList(list);
      sumX = 0;
      sumY = 0;
      done = false;
    };
    // A new swipe can start while the last one's momentum is still streaming wheel events, so
    // the idle gap alone would swallow it. The desktop app reports when fingers touch down.
    const unsubscribeScrollBegin = window.desktopBridge?.onTrackpadScrollBegin?.(() => {
      window.clearTimeout(idleTimer);
      reset();
    });
    const onWheel = (event: WheelEvent) => {
      if (isDragging()) return;
      if (event.ctrlKey || event.shiftKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return;
      const bar = rootRef.current;
      if (
        bar &&
        event.target instanceof Node &&
        bar.contains(event.target) &&
        bar.scrollWidth > bar.clientWidth
      ) {
        return;
      }
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(reset, SWIPE_IDLE_MS);
      if (done) return;
      sumX += event.deltaX;
      sumY += event.deltaY;
      if (Math.abs(sumX) < 2 * Math.abs(sumY)) {
        if (Math.abs(sumY) >= SWIPE_SCROLL_LOCK_DISTANCE) {
          const list = sidebarListOf(sidebar);
          if (list) settleList(list);
          done = true;
        }
        return;
      }
      if (!prefersReducedMotion() && Math.abs(sumX) < SWIPE_SWITCH_DISTANCE) {
        const list = sidebarListOf(sidebar);
        if (list) dragList(list, sumX / SWIPE_SWITCH_DISTANCE);
      }
      if (Math.abs(sumX) >= SWIPE_SWITCH_DISTANCE) {
        done = true;
        // Fingers moving left scroll right: go to the next profile, like turning a page.
        step(sumX > 0 ? 1 : -1);
      }
    };
    sidebar.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.clearTimeout(idleTimer);
      unsubscribeScrollBegin?.();
      sidebar.removeEventListener("wheel", onWheel);
      reset();
    };
  }, [hasProfiles, isDragging, step]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the profile name overlay's fade and removal
  useEffect(() => {
    if (hud === null) return;
    const timer = window.setTimeout(
      () =>
        hud.leaving
          ? setHud((current) => (current?.key === hud.key ? null : current))
          : setHud((current) =>
              current?.key === hud.key ? { ...current, leaving: true } : current,
            ),
      hud.leaving ? HUD_FADE_MS : HUD_VISIBLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [hud]);

  const openEditor = (id: string, anchor: HTMLElement) => setEditing({ id, anchor });

  return (
    <div
      ref={rootRef}
      {...handlers}
      data-sidebar-profile-bar={hasProfiles ? "active" : ""}
      // Lines up with the sidebar rows and footer, which pad by the same inset.
      style={{ paddingInline: "var(--sidebar-content-inset)" }}
      className="flex shrink-0 items-center gap-1 overflow-x-auto pt-1.5 pb-0.5 [scrollbar-width:none]"
    >
      {hasProfiles ? (
        <SidebarProfileChipsWithBadges
          drag={drag}
          profiles={visibleProfiles}
          projectGroups={projectGroups}
          threads={threads}
          delegatedUnderParent={delegatedUnderParent}
          activeProfileId={activeProfileId}
          switchTo={switchTo}
          openEditor={hydrated ? openEditor : undefined}
        />
      ) : (
        <AllProjectsChip active switchTo={switchTo} />
      )}
      <ProfileChip
        label={gt`New profile`}
        disabled={!hydrated}
        active={false}
        className="text-muted-foreground"
        onClick={(anchor) => {
          // Starting from "All projects" with a filter applied turns that filter into the profile.
          const profile = createSidebarProfile(activeProfileId === null ? projectScopeKeys : [], {
            projectKeyEnvironments: buildProjectKeyEnvironments(scopeGroups),
          });
          onSetProjectScopeKeys(profile.projectKeys);
          showHud(profile);
          openEditor(profile.id, anchor);
        }}
      >
        <PlusIcon className="size-3.5" />
      </ProfileChip>
      <Popover
        open={editingProfile != null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        {editingProfile && editing ? (
          <PopoverPopup side="top" align="start" anchor={editing.anchor} width="md">
            <ProfileEditor
              key={editingProfile.id}
              profiles={profiles}
              projectGroups={projectGroups}
              threads={threads}
              delegatedUnderParent={delegatedUnderParent}
              onOpenProjectSettings={onOpenProjectSettings}
              profile={editingProfile}
              isActive={editingProfile.id === activeProfileId}
              scopeGroups={scopeGroups}
              onSetProjectScopeKeys={onSetProjectScopeKeys}
              onDone={() => setEditing(null)}
            />
          </PopoverPopup>
        ) : null}
      </Popover>
      {hud ? createPortal(<ProfileSwitchHud hud={hud} />, document.body) : null}
    </div>
  );
}

type ProfileDrag = {
  id: string;
  targetId: string | undefined;
  edge: "before" | "after";
};

const DRAG_VERTICAL_TOLERANCE = 48;

function profileDropAt(event: PointerEvent<HTMLDivElement>, id: string): ProfileDrag {
  const bar = event.currentTarget;
  const barRect = bar.getBoundingClientRect();
  if (
    event.clientY < barRect.top - DRAG_VERTICAL_TOLERANCE ||
    event.clientY > barRect.bottom + DRAG_VERTICAL_TOLERANCE
  ) {
    return { id, targetId: undefined, edge: "before" };
  }
  const chips = [...bar.querySelectorAll<HTMLElement>("[data-profile-id]")];
  const fromIndex = chips.findIndex((chip) => chip.dataset.profileId === id);
  if (fromIndex < 0 || chips.length < 2) {
    return { id, targetId: undefined, edge: "before" };
  }
  let targetIndex = chips.length - 1;
  let edge: "before" | "after" = "after";
  for (let index = 0; index < chips.length; index++) {
    const rect = chips[index]!.getBoundingClientRect();
    if (event.clientX < rect.left + rect.width / 2) {
      targetIndex = index;
      edge = "before";
      break;
    }
  }
  const targetId = chips[targetIndex]?.dataset.profileId;
  const isNoOp =
    targetIndex === fromIndex ||
    (targetIndex === fromIndex + 1 && edge === "before") ||
    (targetIndex === fromIndex - 1 && edge === "after");
  if (!targetId || isNoOp) {
    return { id, targetId: undefined, edge };
  }
  return { id, targetId, edge };
}

function useProfileDrag(enabled: boolean) {
  const [drag, setDrag] = useState<ProfileDrag | null>(null);
  const press = useRef<{
    id: string;
    chip: HTMLElement;
    pointerId: number;
    startX: number;
    active: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const isDragging = useStableCallback(() => press.current?.active === true);
  const cancel = useStableCallback(() => {
    press.current = null;
    setDrag(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel captured chip drags even when keyboard focus is elsewhere
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !press.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, cancel]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = false;
    const chip =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-profile-id]")
        : null;
    const id = chip?.dataset.profileId;
    if (!enabled || !chip || !id) return;
    chip.setPointerCapture(event.pointerId);
    press.current = { id, chip, pointerId: event.pointerId, startX: event.clientX, active: false };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!enabled || !start || start.pointerId !== event.pointerId) return;
    if (!start.active && Math.abs(event.clientX - start.startX) < 5) return;
    start.active = true;
    suppressClick.current = true;
    const { targetId, edge } = profileDropAt(event, start.id);
    setDrag((previous) =>
      previous && previous.targetId === targetId && previous.edge === edge
        ? previous
        : { id: start.id, targetId, edge },
    );
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current?.pointerId !== event.pointerId) return;
    if (enabled && current.active) {
      const { id, targetId, edge } = profileDropAt(event, current.id);
      if (targetId) reorderSidebarProfiles(id, targetId, edge);
    } else {
      const rect = current.chip.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        suppressClick.current = true;
      }
    }
    cancel();
  };
  const onCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (press.current?.pointerId === event.pointerId) cancel();
  };
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return {
    drag,
    isDragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onCancel,
      onLostPointerCapture: onCancel,
      onClickCapture,
      onDoubleClickCapture: onClickCapture,
    },
  };
}

function AllProjectsChip({
  active,
  switchTo,
  shortcut,
  badge,
}: {
  active: boolean;
  switchTo: SwitchProfile;
  shortcut?: string | null;
  badge?: ProfileBadge | undefined;
}) {
  const gt = useGT();
  const label = gt`All projects`;
  const title = shortcut ? `${label} (${shortcut})` : label;
  const visibleBadge = active ? undefined : badge;
  return (
    <ProfileChip
      label={
        visibleBadge ? (
          <span className="flex flex-col gap-0.5">
            <span>{title}</span>
            <BadgeSummary badge={visibleBadge} />
          </span>
        ) : (
          title
        )
      }
      ariaLabel={label}
      active={active}
      badge={visibleBadge}
      className="text-muted-foreground"
      onClick={() => switchTo(null)}
    >
      <LayersIcon className="size-3.5" />
    </ProfileChip>
  );
}

function SidebarProfileChipsWithBadges({
  drag,
  profiles,
  projectGroups,
  threads,
  delegatedUnderParent,
  activeProfileId,
  switchTo,
  openEditor,
}: Pick<SidebarProfileBarProps, "projectGroups" | "threads" | "delegatedUnderParent"> & {
  drag: ProfileDrag | null;
  profiles: readonly SidebarProfile[];
  activeProfileId: string | null;
  switchTo: SwitchProfile;
  openEditor: ((id: string, anchor: HTMLElement) => void) | undefined;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcuts = SIDEBAR_PROFILE_JUMP_KEYBINDING_COMMANDS.map((command) =>
    shortcutLabelForCommand(keybindings, command),
  );
  const visits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const badges = resolveProfileBadges({
    profiles,
    projectGroups,
    threads,
    isListed: (thread) =>
      !delegatedUnderParent.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
    lastVisitedAt: (thread) =>
      resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        visits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
  });
  return (
    <>
      <AllProjectsChip
        active={activeProfileId === null}
        switchTo={switchTo}
        shortcut={shortcuts[0] ?? null}
        badge={badges.get(null)}
      />
      {profiles.map((profile, index) => (
        <ProfileChip
          key={profile.id}
          profileId={profile.id}
          dragging={profile.id === drag?.id}
          edge={profile.id === drag?.targetId ? drag.edge : undefined}
          label={
            <span className="flex flex-col gap-0.5">
              <span className="wrap-anywhere">
                {profile.name}
                {shortcuts[index + 1] ? ` (${shortcuts[index + 1]})` : ""}
              </span>
              <BadgeSummary badge={badges.get(profile.id)} />
              {openEditor && (
                <span className="text-muted-foreground">{gt`Double-click or right-click to edit`}</span>
              )}
            </span>
          }
          ariaLabel={profile.name}
          active={profile.id === activeProfileId}
          badge={profile.id === activeProfileId ? undefined : badges.get(profile.id)}
          className={projectIconColorClassName(profile.color)}
          tinted
          onClick={() => switchTo(profile)}
          onEdit={openEditor ? (anchor) => openEditor(profile.id, anchor) : undefined}
        >
          <span className="text-2xs leading-none font-semibold">
            {profileInitial(profile.name)}
          </span>
        </ProfileChip>
      ))}
    </>
  );
}

/** A brief, see-through name card centered on the sidebar after a switch. Never takes input. */
function ProfileSwitchHud({ hud }: { readonly hud: ProfileHud }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed z-100 grid grid-cols-1 place-items-center px-2"
      style={hud.rect}
    >
      <div
        key={hud.key}
        className={cn(
          "flex max-w-full items-center gap-2 rounded-full border border-foreground/10 bg-popover/60 py-1.5 ps-1.5 pe-3.5 text-sm font-medium text-foreground shadow-lg backdrop-blur-md transition-[opacity,scale] duration-200 ease-out motion-reduce:transition-none motion-safe:starting:scale-95 motion-safe:starting:opacity-0",
          hud.leaving && "scale-95 opacity-0",
        )}
      >
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full",
            hud.profile ? projectIconColorClassName(hud.profile.color) : "text-muted-foreground",
          )}
          style={{ backgroundColor: "color-mix(in srgb, currentColor 18%, transparent)" }}
        >
          {hud.profile ? (
            <span className="text-2xs leading-none font-semibold">
              {profileInitial(hud.profile.name)}
            </span>
          ) : (
            <LayersIcon className="size-3.5" />
          )}
        </span>
        <span className="truncate">{hud.name}</span>
      </div>
    </div>
  );
}

function BadgeSummary({ badge }: { readonly badge: ProfileBadge | undefined }) {
  const gt = useGT();
  if (!badge) return null;
  const parts = [
    badge.attention > 0 ? gt`${{ count: badge.attention }} need you` : null,
    badge.failed > 0 ? gt`${{ count: badge.failed }} failed` : null,
    badge.working > 0 ? gt`${{ count: badge.working }} working` : null,
    badge.waiting > 0 ? gt`${{ count: badge.waiting }} waiting` : null,
    badge.done > 0 ? gt`${{ count: badge.done }} done` : null,
  ].filter((part) => part !== null);
  return <span className="text-muted-foreground">{parts.join(" · ")}</span>;
}

function ProfileChip(props: {
  readonly profileId?: string;
  readonly dragging?: boolean;
  readonly edge?: "before" | "after" | undefined;
  readonly label: ReactNode;
  readonly badge?: ProfileBadge | undefined;
  readonly ariaLabel?: string;
  readonly active: boolean;
  readonly tinted?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
  readonly onClick: (anchor: HTMLElement) => void;
  readonly disabled?: boolean;
  readonly onEdit?: ((anchor: HTMLElement) => void) | undefined;
}) {
  const ariaLabel = props.ariaLabel ?? (typeof props.label === "string" ? props.label : undefined);
  return (
    <SharedTooltipTrigger
      label={props.label}
      side="top"
      render={
        <button
          type="button"
          aria-label={ariaLabel}
          data-profile-id={props.profileId}
          data-dragging-profile={props.dragging || undefined}
          disabled={props.disabled}
          aria-pressed={props.active}
          onClick={(event) => props.onClick(event.currentTarget)}
          onDoubleClick={props.onEdit ? (event) => props.onEdit?.(event.currentTarget) : undefined}
          onContextMenu={
            props.onEdit
              ? (event) => {
                  event.preventDefault();
                  props.onEdit?.(event.currentTarget);
                }
              : undefined
          }
          className={cn(
            "relative grid size-6 disabled:opacity-50 shrink-0 place-items-center rounded-full outline-none transition-[box-shadow,background-color] duration-100",
            "hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            props.profileId && "touch-pan-y select-none",
            props.dragging && "opacity-40",
            props.active && "ring-2 ring-inset ring-current",
            props.className,
          )}
          style={
            props.tinted
              ? { backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)" }
              : undefined
          }
        />
      }
    >
      {props.children}
      {props.edge && (
        <span
          aria-hidden
          data-drop-edge={props.edge}
          className={cn(
            "pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-primary",
            props.edge === "before" ? "-left-[3px]" : "-right-[3px]",
          )}
        />
      )}
      {props.badge ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar",
            props.badge.dotClass,
            props.badge.pulse && "motion-safe:animate-status-pulse",
          )}
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}

type ProjectListProps = Pick<
  SidebarProfileBarProps,
  "threads" | "projectGroups" | "delegatedUnderParent" | "scopeGroups"
> & {
  readonly profiles: readonly SidebarProfile[];
  readonly profile: SidebarProfile;
  readonly onOpenProjectSettings: SidebarProfileBarProps["onOpenProjectSettings"];
};

function activeProjectCounts({ threads, projectGroups, delegatedUnderParent }: ProjectListProps) {
  const groupByMember = new Map<string, string>();
  for (const group of projectGroups) {
    for (const member of group.memberProjectRefs) {
      groupByMember.set(scopedProjectKey(member), group.projectKey);
    }
  }
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.settledOverride === "settled" ||
      delegatedUnderParent.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))
    )
      continue;
    const key = groupByMember.get(scopedProjectKey(thread));
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function projectMemberships(profiles: readonly SidebarProfile[], editedId: string) {
  const otherProfilesByProjectKey = new Map<string, SidebarProfile[]>();
  const assignedProjectKeys = new Set<string>();
  for (const profile of profiles) {
    for (const key of profile.projectKeys) {
      assignedProjectKeys.add(key);
      if (profile.id === editedId) continue;
      const owners = otherProfilesByProjectKey.get(key) ?? [];
      owners.push(profile);
      otherProfilesByProjectKey.set(key, owners);
    }
  }
  return { otherProfilesByProjectKey, assignedProjectKeys };
}

function ProfileMembershipBadges({ others }: { readonly others: readonly SidebarProfile[] }) {
  const gt = useGT();
  const overflow = others
    .slice(3)
    .map((other) => other.name)
    .join(", ");
  return (
    <>
      {others.slice(0, 3).map((other) => (
        <SharedTooltipTrigger
          key={other.id}
          label={other.name}
          render={
            <span
              aria-label={other.name}
              role="img"
              className={cn(
                "grid size-4 place-items-center rounded-full text-3xs font-semibold",
                projectIconColorClassName(other.color),
              )}
              style={{ backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)" }}
            />
          }
        >
          <span className="scale-90">{profileInitial(other.name)}</span>
        </SharedTooltipTrigger>
      ))}
      {others.length > 3 && (
        <SharedTooltipTrigger
          label={overflow}
          render={<span className="text-2xs text-muted-foreground" aria-label={overflow} />}
        >
          {gt`+${{ count: others.length - 3 }}`}
        </SharedTooltipTrigger>
      )}
    </>
  );
}

function ProfileProjectList(
  props: ProjectListProps & {
    readonly onToggle: (key: string) => void;
    readonly onDone: () => void;
  },
) {
  const gt = useGT();
  const { profiles, profile, scopeGroups, onOpenProjectSettings } = props;
  const [filter, setFilter] = useState<"all" | "unassigned" | "selected">("all");
  const [query, setQuery] = useState("");
  const { otherProfilesByProjectKey, assignedProjectKeys } = projectMemberships(
    profiles,
    profile.id,
  );
  const activeThreadCountByProjectKey = activeProjectCounts(props);
  const selectedKeys = new Set(profile.projectKeys);
  const selected = scopeGroups.filter((group) => selectedKeys.has(group.projectKey));
  const unassigned = scopeGroups.filter((group) => !assignedProjectKeys.has(group.projectKey));
  const filters = [
    { id: "all", label: gt`All`, groups: scopeGroups },
    { id: "unassigned", label: gt`Unassigned`, groups: unassigned },
    { id: "selected", label: gt`In profile`, groups: selected },
  ] as const;
  const showSearch = scopeGroups.length > 5;
  const search = showSearch ? query.trim().toLocaleLowerCase() : "";
  const filtered =
    filter === "selected" ? selected : filter === "unassigned" ? unassigned : scopeGroups;
  const sections =
    filter === "all" && !search
      ? [
          { title: gt`In this profile`, groups: selected },
          { title: gt`Unassigned`, groups: unassigned },
          {
            title: gt`In other profiles`,
            groups: scopeGroups.filter(
              (group) =>
                !selectedKeys.has(group.projectKey) && assignedProjectKeys.has(group.projectKey),
            ),
          },
        ]
      : [
          {
            title: null,
            groups: filtered.filter((group) =>
              group.displayName.toLocaleLowerCase().includes(search),
            ),
          },
        ];

  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label={gt`Projects`} className="flex flex-wrap gap-1">
        {filters.map(({ id, label, groups }) => (
          <Button
            key={id}
            size="xs-pill"
            variant={filter === id ? "secondary" : "ghost"}
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {label} <span className="tabular-nums text-muted-foreground">{groups.length}</span>
          </Button>
        ))}
      </div>
      {showSearch && (
        <Input
          size="compact"
          aria-label={gt`Filter projects`}
          placeholder={gt`Filter projects...`}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      )}
      <div className="-mx-1 max-h-56 overflow-y-auto">
        {sections.every(({ groups }) => !groups.length) && (
          <div className="px-1 py-3 text-center text-xs text-muted-foreground">
            {filter === "unassigned" && !search
              ? gt`All projects are assigned to a profile`
              : gt`No matching projects`}
          </div>
        )}
        {sections.map(
          ({ title, groups }) =>
            groups.length > 0 && (
              <div key={title} className="not-first:mt-2">
                {title && (
                  <h3 className="px-1 py-1 text-xs font-medium text-muted-foreground">{title}</h3>
                )}
                {groups.map((project) => {
                  const key = project.projectKey;
                  const checked = selectedKeys.has(key);
                  const others = otherProfilesByProjectKey.get(key) ?? [];
                  return (
                    <div
                      key={key}
                      className="group/project relative flex items-center rounded-md px-1 hover:bg-accent focus-within:bg-accent"
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-label={project.displayName}
                        aria-description={
                          others.length
                            ? gt`Also in ${{ profiles: others.map((other) => other.name).join(", ") }}`
                            : undefined
                        }
                        aria-checked={checked}
                        onClick={() => props.onToggle(key)}
                        className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <ProjectFavicon
                          project={project}
                          fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                          className="size-4 shrink-0"
                        />
                        <span className="truncate">{project.displayName}</span>
                        {!activeThreadCountByProjectKey.has(key) && (
                          <span className="shrink-0 text-2xs text-muted-foreground">{gt`0 active`}</span>
                        )}
                        <span className="ms-auto flex shrink-0 items-center gap-0.5">
                          <ProfileMembershipBadges others={others} />
                        </span>
                        <CheckIcon
                          aria-hidden
                          className={cn(
                            "pointer-events-none size-3.5 shrink-0",
                            onOpenProjectSettings && "ms-6",
                            checked ? "opacity-100" : "opacity-0",
                          )}
                        />
                      </button>
                      {onOpenProjectSettings && (
                        <span className="absolute end-5 opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100 pointer-coarse:opacity-100">
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Project settings for ${{ name: project.displayName }}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onDone();
                              onOpenProjectSettings(project);
                            }}
                          >
                            <SettingsIcon />
                          </Button>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ),
        )}
      </div>
    </div>
  );
}

function ProfileEditor(
  props: ProjectListProps & {
    readonly isActive: boolean;
    readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
    readonly onDone: () => void;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const { profile } = props;
  const canEdit = useCanEditSidebarProfile(profile.id);
  const [name, setName] = useState(profile.name);

  const commitName = () => {
    if (!canEdit) return;
    const trimmed = name.trim();
    if (trimmed) updateSidebarProfile(profile.id, { name: trimmed });
    setName(trimmed || profile.name);
  };

  const toggleProject = (key: string) => {
    const projectKeys = profile.projectKeys.includes(key)
      ? profile.projectKeys.filter((candidate) => candidate !== key)
      : [...profile.projectKeys, key];
    updateSidebarProfile(
      profile.id,
      { projectKeys },
      { projectKeyEnvironments: buildProjectKeyEnvironments(props.scopeGroups) },
    );
    if (props.isActive) props.onSetProjectScopeKeys(projectKeys);
  };

  return (
    <div className="flex flex-col gap-3">
      <Input
        size="compact"
        aria-label={gt`Profile name`}
        value={name}
        disabled={!canEdit}
        autoFocus={canEdit}
        onChange={(event) => setName(event.currentTarget.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            commitName();
            props.onDone();
          }
        }}
      />
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={gt`Profile color`}>
        {PROJECT_ICON_COLORS.map((entry) => (
          <button
            key={entry.value}
            type="button"
            role="radio"
            disabled={!canEdit}
            aria-checked={profile.color === entry.value}
            aria-label={messages(entry.label)}
            onClick={() => updateSidebarProfile(profile.id, { color: entry.value })}
            className={cn(
              "grid size-4 place-items-center rounded-full text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45",
              entry.swatchClassName,
            )}
          >
            {profile.color === entry.value ? (
              <CheckIcon className="size-2.5" strokeWidth={4} aria-hidden />
            ) : null}
          </button>
        ))}
      </div>
      {!canEdit && (
        <p className="text-xs text-muted-foreground">
          {gt`Managed by a read-only environment; rename and delete are unavailable.`}
        </p>
      )}
      <ProfileProjectList {...props} onToggle={toggleProject} />
      <div className="flex items-center justify-between">
        <Button
          size="sm"
          variant="ghost-destructive"
          disabled={!canEdit}
          onClick={() => {
            deleteSidebarProfile(profile.id);
            if (props.isActive) props.onSetProjectScopeKeys([]);
            props.onDone();
          }}
        >
          <Trash2Icon />
          {gt`Delete`}
        </Button>
        <Button size="sm" variant="outline" onClick={props.onDone}>
          {gt`Done`}
        </Button>
      </div>
    </div>
  );
}
