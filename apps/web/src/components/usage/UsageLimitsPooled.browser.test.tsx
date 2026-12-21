import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

it("shows untimed prepaid dollars and breaks down the balance without a pace target", async () => {
  const checkedAt = "2026-05-01T12:00:00.000Z";
  const provider: ServerProvider = {
    driver: ProviderDriverKind.make("opencode"),
    instanceId: ProviderInstanceId.make("opencode"),
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    checkedAt,
    auth: { status: "authenticated" },
    models: [],
    skills: [],
    slashCommands: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "openrouter_credits",
          kind: "other",
          label: "OpenRouter credits",
          usedPercent: 7.5,
          providerIds: ["openrouter"],
          creditBalance: { remainingUsd: 9.25, usedUsd: 0.75, limitUsd: 10 },
        },
      ],
    },
  };
  const presentations = new Map([
    [
      EnvironmentId.make("local"),
      { entry: { target: { label: "Local" } }, serverConfig: { providers: [provider] } },
    ],
  ]);
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("$9.25 left · $0.75 / $10.00")).toBeVisible();
  await screen.getByRole("button", { name: /\$9\.25 left/ }).click();
  await expect.element(screen.getByText("Spent", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("$0.75", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Pace target")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Resets", { exact: true })).not.toBeInTheDocument();
});
