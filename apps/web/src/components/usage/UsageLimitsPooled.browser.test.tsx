import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-01-01T00:00:00.000Z");

function claude(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  };
}

it.each([
  ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
  ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
  const providers = [
    claude("claudeAgent", 88, defaultReset),
    claude("claudeAgent_2", 0, secondReset),
  ];
  const entries = deriveProviderInstanceEntries(providers);
  const [defaultBadge, secondBadge] = entries.map((entry) =>
    resolveProviderInstanceInitials(entry, entries),
  );
  expect(defaultBadge).not.toBe(secondBadge);

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        now={now}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />
    </RegistryContext.Provider>,
  );

  const popoverBadge = async (segment: RegExp, left: string) => {
    await screen.getByRole("button", { name: segment }).first().hover();
    // The outgoing segment's panel stays mounted while the shared popover moves.
    const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
    await expect.poll(() => panel()?.textContent).toContain(left);
    return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  };
  expect({
    default: await popoverBadge(/12% left/, "12%"),
    second: await popoverBadge(/100% left/, "100%"),
  }).toEqual({ default: defaultBadge, second: secondBadge });
});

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

it("lists Antigravity Gemini session and weekly windows above Claude & GPT windows", async () => {
  const checkedAt = "2026-05-01T12:00:00.000Z";
  const provider: ServerProvider = {
    driver: ProviderDriverKind.make("antigravity"),
    instanceId: ProviderInstanceId.make("antigravity"),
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
        { id: "3p-5h", kind: "session", label: "5h", usedPercent: 0 },
        { id: "3p-weekly", kind: "weekly", label: "Weekly", usedPercent: 2 },
        { id: "gemini-5h", kind: "session", label: "5h", usedPercent: 1 },
        { id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 0 },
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
  const labels = Array.from(screen.container.querySelectorAll("button"))
    .map((button) => button.textContent ?? "")
    .filter((text) => text.includes("·"))
    .map((text) => text.match(/(?:Gemini|Claude & GPT) · (?:Session|Weekly)/)?.[0])
    .filter((label): label is string => label !== undefined);
  expect(labels).toEqual([
    "Gemini · Session",
    "Gemini · Weekly",
    "Claude & GPT · Session",
    "Claude & GPT · Weekly",
  ]);
});
