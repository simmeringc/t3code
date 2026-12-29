import { createFileRoute } from "@tanstack/react-router";

import { UsageSettingsPanel } from "../components/settings/UsageSettingsPanel";

function SettingsUsageRoute() {
  return <UsageSettingsPanel />;
}

export const Route = createFileRoute("/_chat/settings/usage")({
  component: SettingsUsageRoute,
});
