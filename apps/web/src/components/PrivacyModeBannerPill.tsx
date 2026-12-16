import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { SettingsIcon, ShieldIcon } from "lucide-react";
import { shortcutLabelForCommand } from "../keybindings";
import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrationStatus,
} from "../hooks/useSettings";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

export function PrivacyModeBannerPill({ keybindings }: { keybindings: ResolvedKeybindingsConfig }) {
  const gt = useGT();
  const router = useRouter();
  const active = useClientSettings((settings) => settings.privacyModeEnabled);
  const hydrationStatus = useClientSettingsHydrationStatus();
  if (!active && hydrationStatus !== "failed") return null;
  const shortcut = shortcutLabelForCommand(keybindings, "privacy.toggle");
  return (
    <div className="mr-2 flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <Button
        size="sm-pill"
        variant="secondary"
        aria-label={gt`Privacy on. Turn off screen-share privacy mode`}
        title={
          shortcut
            ? gt`Turn off screen-share privacy mode (${{ shortcut }})`
            : gt`Turn off screen-share privacy mode`
        }
        onClick={() => void updateClientSettings({ privacyModeEnabled: false })}
      >
        <ShieldIcon />
        {gt`Privacy on`}
        {shortcut ? <Kbd className="hidden lg:inline-flex">{shortcut}</Kbd> : null}
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Screen-share privacy settings`}
        title={gt`Screen-share privacy settings`}
        onClick={() => void router.navigate({ to: "/settings/general", hash: "privacy-mode" })}
      >
        <SettingsIcon />
      </Button>
    </div>
  );
}
