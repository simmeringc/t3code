import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { SidebarProfile } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, LayersIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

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
  profileInitial,
  resolveProfileBadges,
  type ProfileBadge,
  getActiveSidebarProfile,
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
  const profile = settings.sidebarProfiles.find((item) => item.id === profileId) ?? null;
  if (profileId !== null && !profile) return;
  if (mountedSwitcher) {
    mountedSwitcher(profile);
    return;
  }
  setActiveSidebarProfileId(profileId);
  useUiStateStore.getState().setSidebarProjectScopeKeys(profile?.projectKeys ?? []);
}

type ProfileHud = {
  readonly key: number;
  readonly name: string;
  readonly profile: SidebarProfile | null;
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly leaving: boolean;
};

export interface SidebarProfileBarProps {
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly projectScopeKeys: readonly string[];
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
}

/**
 * Browser-style profile switcher pinned to the bottom of the sidebar. Each profile remembers a
 * set of projects; switching sets the sidebar's project scope. Double-click or right-click a
 * profile to edit it.
 */
export function SidebarProfileBar({
  scopeGroups,
  projectGroups,
  threads,
  delegatedUnderParent,
  projectScopeKeys,
  onSetProjectScopeKeys,
}: SidebarProfileBarProps) {
  const gt = useGT();
  const profiles = useSidebarProfiles();
  const activeProfileId = useActiveSidebarProfileId();
  const hydrated = useClientSettingsHydrated();
  const hasProfiles = profiles.length > 0;
  const [editing, setEditing] = useState<{ id: string; anchor: HTMLElement } | null>(null);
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
    id === null ? 0 : profiles.findIndex((profile) => profile.id === id) + 1;

  // Clicks deal from the side of the chip picked; swipes pass the swipe's direction.
  const switchTo = useStableCallback((profile: SidebarProfile | null, direction?: 1 | -1) => {
    const id = profile?.id ?? null;
    const previous = getActiveSidebarProfile()?.id ?? null;
    if (id === previous && (id !== null || projectScopeKeys.length === 0)) return;
    setActiveSidebarProfileId(id);
    onSetProjectScopeKeys(profile?.projectKeys ?? []);
    showHud(profile);
    const list = sidebarListOf(rootRef.current);
    if (list) dealList(list, direction ?? (profileIndex(id) > profileIndex(previous) ? 1 : -1));
  });

  const step = useStableCallback((direction: 1 | -1) => {
    if (!hasProfiles) return;
    switchTo(
      cycleSidebarProfile(profiles, getActiveSidebarProfile()?.id ?? null, direction),
      direction,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes shell menu and palette commands to the mounted sidebar
  useEffect(() => {
    mountedSwitcher = switchTo;
    const previous = registerMenuAction("sidebar.previousProfile", () => step(-1));
    const next = registerMenuAction("sidebar.nextProfile", () => step(1));
    return () => {
      previous();
      next();
      if (mountedSwitcher === switchTo) mountedSwitcher = undefined;
    };
  }, [step, switchTo]);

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
  }, [hasProfiles, step]);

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
      data-sidebar-profile-bar={hasProfiles ? "active" : ""}
      // Lines up with the sidebar rows and footer, which pad by the same inset.
      style={{ paddingInline: "var(--sidebar-content-inset)" }}
      className="flex shrink-0 items-center gap-1 overflow-x-auto pt-1.5 pb-0.5 [scrollbar-width:none]"
    >
      {hasProfiles ? (
        <SidebarProfileChipsWithBadges
          profiles={profiles}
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
          const profile = createSidebarProfile(activeProfileId === null ? projectScopeKeys : []);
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
          <PopoverPopup side="top" align="start" anchor={editing.anchor} width="sm">
            <ProfileEditor
              key={editingProfile.id}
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

function AllProjectsChip({
  active,
  switchTo,
  badge,
}: {
  active: boolean;
  switchTo: SwitchProfile;
  badge?: ProfileBadge | undefined;
}) {
  const gt = useGT();
  const visibleBadge = active ? undefined : badge;
  return (
    <ProfileChip
      label={
        visibleBadge ? (
          <span className="flex flex-col gap-0.5">
            <span>{gt`All projects`}</span>
            <BadgeSummary badge={visibleBadge} />
          </span>
        ) : (
          gt`All projects`
        )
      }
      ariaLabel={gt`All projects`}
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
  profiles,
  projectGroups,
  threads,
  delegatedUnderParent,
  activeProfileId,
  switchTo,
  openEditor,
}: Pick<SidebarProfileBarProps, "projectGroups" | "threads" | "delegatedUnderParent"> & {
  profiles: readonly SidebarProfile[];
  activeProfileId: string | null;
  switchTo: SwitchProfile;
  openEditor: ((id: string, anchor: HTMLElement) => void) | undefined;
}) {
  const gt = useGT();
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
        badge={badges.get(null)}
      />
      {profiles.map((profile) => (
        <ProfileChip
          key={profile.id}
          label={
            <span className="flex flex-col gap-0.5">
              <span className="wrap-anywhere">{profile.name}</span>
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
    badge.done > 0 ? gt`${{ count: badge.done }} done` : null,
    badge.waiting > 0 ? gt`${{ count: badge.waiting }} waiting` : null,
    badge.working > 0 ? gt`${{ count: badge.working }} working` : null,
  ].filter((part) => part !== null);
  return <span className="text-muted-foreground">{parts.join(" · ")}</span>;
}

function ProfileChip(props: {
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

function ProfileEditor(props: {
  readonly profile: SidebarProfile;
  readonly isActive: boolean;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { profile } = props;
  const [name, setName] = useState(profile.name);

  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed) updateSidebarProfile(profile.id, { name: trimmed });
    setName(trimmed || profile.name);
  };

  const toggleProject = (key: string) => {
    const projectKeys = profile.projectKeys.includes(key)
      ? profile.projectKeys.filter((candidate) => candidate !== key)
      : [...profile.projectKeys, key];
    updateSidebarProfile(profile.id, { projectKeys });
    if (props.isActive) props.onSetProjectScopeKeys(projectKeys);
  };

  return (
    <div className="flex flex-col gap-3">
      <Input
        size="compact"
        aria-label={gt`Profile name`}
        value={name}
        autoFocus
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
            aria-checked={profile.color === entry.value}
            aria-label={messages(entry.label)}
            onClick={() => updateSidebarProfile(profile.id, { color: entry.value })}
            className={cn(
              "grid size-4 place-items-center rounded-full text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              entry.swatchClassName,
            )}
          >
            {profile.color === entry.value ? (
              <CheckIcon className="size-2.5" strokeWidth={4} aria-hidden />
            ) : null}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {profile.projectKeys.length === 0 ? gt`Projects (none yet)` : gt`Projects`}
        </span>
        <div className="-mx-1 flex max-h-56 flex-col overflow-y-auto">
          {props.scopeGroups.map((project) => {
            const checked = profile.projectKeys.includes(project.projectKey);
            return (
              <button
                key={project.projectKey}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggleProject(project.projectKey)}
                className="flex min-h-7 items-center gap-2 rounded-md px-1 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <ProjectFavicon
                  project={project}
                  fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate">{project.displayName}</span>
                <CheckIcon
                  className={cn("size-3.5 shrink-0", checked ? "opacity-100" : "opacity-0")}
                />
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex items-center justify-between">
        <Button
          size="sm"
          variant="ghost-destructive"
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
