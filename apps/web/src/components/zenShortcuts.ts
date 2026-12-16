import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { useZenModeStore } from "../zenModeStore";

export function registerZenShellCommands() {
  const toggle = useZenModeStore.getState().toggle;
  const stopKeys = registerCommands(
    {
      "workspace.toggleZen": (event) => {
        if (event.key === "Escape") return false;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle();
      },
    },
    { capture: true },
  );
  const stopMenu = registerMenuAction("workspace.toggleZen", toggle);
  return () => {
    stopKeys();
    stopMenu();
  };
}
