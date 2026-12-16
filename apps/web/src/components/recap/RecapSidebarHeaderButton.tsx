import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { InboxIcon } from "lucide-react";
import { useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useTriageAttentionCount } from "../../state/triageWorkspace";
import type { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";

type Props = { readonly Button: typeof SidebarHeaderIconButton };
export function RecapSidebarHeaderButton(props: Props) {
  return useClientSettings((s) => s.recapSidebarBadgeEnabled) ? (
    <AttentionButton {...props} />
  ) : null;
}

function AttentionButton({ Button }: Props) {
  const count = useTriageAttentionCount();
  const gt = useGT();
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "recap.toggle",
  );
  const label =
    count === 1
      ? gt`Open Recap (1 thread needs attention)`
      : count > 1
        ? gt`Open Recap (${{ count }} threads need attention)`
        : gt`Open Recap`;
  return (
    <Button
      label={label}
      tooltip={shortcut ? `${label} · ${shortcut}` : label}
      onClick={(event) =>
        useRecapOverlayStore
          .getState()
          .openOverlay({ tab: "needs-you", returnFocusElement: event.currentTarget })
      }
    >
      <InboxIcon />
      {count > 0 && (
        <span
          aria-hidden
          className="absolute top-0 right-0 min-w-3 rounded-full bg-secondary px-0.5 text-center text-3xs leading-3 font-medium text-sidebar-foreground tabular-nums"
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Button>
  );
}
