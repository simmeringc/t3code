import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  sortByProviderLabel,
  sortProviderInstancesAlphabetically,
  type ProviderDisplayOrderEntry,
} from "./providerDisplayOrder";

function entry(input: {
  instanceId: string;
  driverKind: string;
  displayName: string;
  isDefault?: boolean;
}): ProviderDisplayOrderEntry {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driverKind: ProviderDriverKind.make(input.driverKind),
    displayName: input.displayName,
    isDefault: input.isDefault ?? true,
  };
}

describe("sortProviderInstancesAlphabetically", () => {
  it("orders providers alphabetically by display name", () => {
    const ordered = sortProviderInstancesAlphabetically([
      entry({ instanceId: "codex", driverKind: "codex", displayName: "Codex" }),
      entry({ instanceId: "claudeAgent", driverKind: "claudeAgent", displayName: "Claude" }),
      entry({ instanceId: "cursor", driverKind: "cursor", displayName: "Grok Build" }),
      entry({ instanceId: "opencode", driverKind: "opencode", displayName: "OpenCode" }),
      entry({ instanceId: "antigravity", driverKind: "antigravity", displayName: "Antigravity" }),
    ]);

    expect(ordered.map((item) => item.displayName)).toEqual([
      "Antigravity",
      "Claude",
      "Codex",
      "Grok Build",
      "OpenCode",
    ]);
  });

  it("keeps each driver's default instance ahead of its custom instances and sorts ACP registry agents individually", () => {
    const ordered = sortProviderInstancesAlphabetically([
      entry({ instanceId: "codex", driverKind: "codex", displayName: "Codex" }),
      entry({
        instanceId: "claude_work",
        driverKind: "claudeAgent",
        displayName: "Claude Work",
        isDefault: false,
      }),
      entry({
        instanceId: "claude_alpha",
        driverKind: "claudeAgent",
        displayName: "Alpha Claude",
        isDefault: false,
      }),
      entry({ instanceId: "claudeAgent", driverKind: "claudeAgent", displayName: "Claude" }),
      entry({
        instanceId: "acp_zed",
        driverKind: "acpRegistry",
        displayName: "Zed Agent",
        isDefault: false,
      }),
      entry({
        instanceId: "acp_cline",
        driverKind: "acpRegistry",
        displayName: "Cline",
        isDefault: false,
      }),
    ]);

    expect(ordered.map((item) => item.instanceId)).toEqual([
      "claudeAgent",
      "claude_alpha",
      "claude_work",
      "acp_cline",
      "codex",
      "acp_zed",
    ]);
  });
});

describe("sortByProviderLabel", () => {
  it("sorts case-insensitively with a tie-breaker", () => {
    const ordered = sortByProviderLabel(
      [
        { id: "b", label: "codex" },
        { id: "a", label: "Antigravity" },
        { id: "c", label: "Codex" },
      ],
      (item) => item.label,
      (item) => item.id,
    );

    expect(ordered.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });
});
