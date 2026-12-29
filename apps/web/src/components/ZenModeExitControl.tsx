import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { SettingsIcon } from "lucide-react";
import { shortcutLabelForCommand } from "../keybindings";
import { useZenModeStore } from "../zenModeStore";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

export function ZenModeExitControl({ keybindings }: { keybindings: ResolvedKeybindingsConfig }) {
  const gt = useGT();
  const router = useRouter();
  const active = useZenModeStore((state) => state.active);
  if (!active) return null;
  const shortcut = shortcutLabelForCommand(keybindings, "workspace.toggleZen");
  return (
    <div className="mr-2 flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <Button
        size="sm-pill"
        variant="secondary"
        title={shortcut ? gt`Exit Zen (${{ shortcut }})` : undefined}
        onClick={() => useZenModeStore.getState().toggle()}
      >
        {gt`Exit Zen`}
        {shortcut ? <Kbd className="hidden lg:inline-flex">{shortcut}</Kbd> : null}
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Zen mode settings`}
        title={gt`Zen mode settings`}
        onClick={() => void router.navigate({ to: "/settings/appearance", hash: "zen-mode" })}
      >
        <SettingsIcon />
      </Button>
    </div>
  );
}
