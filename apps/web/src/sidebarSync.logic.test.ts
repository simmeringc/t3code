import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { joinUnsyncedProfiles, planSidebarSync, stampSidebarEdit } from "./sidebarSync.logic";

const mac = EnvironmentId.make("mac");
const windows = EnvironmentId.make("windows");
type Copy = { readonly updatedAt: number; readonly value: string };

it("spreads edits both ways when only one computer can write the other", () => {
  const servers = new Map<EnvironmentId, Copy | null>([
    [mac, null],
    [windows, null],
  ]);
  const clients = {
    mac: { local: { updatedAt: 0, value: "" }, writes: new Set([mac, windows]) },
    // Windows is paired with the Mac read-only.
    windows: { local: { updatedAt: 0, value: "" }, writes: new Set([windows]) },
  };
  const sync = (name: keyof typeof clients) => {
    const client = clients[name];
    const plan = planSidebarSync<Copy>(
      client.local,
      [...servers].map(([environmentId, saved]) => ({
        environmentId,
        saved,
        writable: client.writes.has(environmentId),
      })),
    );
    for (const id of plan.outdated) servers.set(id, plan.newest);
    if (plan.adopt) client.local = plan.adopt;
  };
  const values = () => [
    clients.mac.local.value,
    clients.windows.local.value,
    ...[...servers.values()].map((copy) => copy?.value),
  ];

  clients.mac.local = { updatedAt: 1, value: "from mac" };
  sync("mac");
  sync("windows");
  expect(values()).toEqual(Array(4).fill("from mac"));

  clients.windows.local = { updatedAt: 2, value: "from windows" };
  sync("windows");
  expect(servers.get(mac)?.value).toBe("from mac");
  sync("mac");
  expect(values()).toEqual(Array(4).fill("from windows"));
});

it("dates local edits after the last known edit and leaves received copies alone", () => {
  const ahead = Number.MAX_SAFE_INTEGER - 10;
  const current = { ...DEFAULT_CLIENT_SETTINGS, sidebarProfilesUpdatedAt: ahead };
  expect(stampSidebarEdit({ sidebarProfiles: [] }, current).sidebarProfilesUpdatedAt).toBe(
    ahead + 1,
  );
  expect(
    stampSidebarEdit({ sidebarProjectSortOrder: "manual" }, current).sidebarProjectOrderUpdatedAt,
  ).toBeGreaterThan(0);
  const received = { sidebarProfiles: [], sidebarProfilesUpdatedAt: 5 };
  expect(stampSidebarEdit(received, current)).toBe(received);
});

it("joins the parts each computer held before syncing, with this computer's name first", () => {
  const profile = { id: "games", color: "red" as const };
  expect(
    joinUnsyncedProfiles([
      [{ ...profile, name: "Game Dev", projectKeys: ["shared", "mac-only"] }],
      [{ ...profile, name: "data", projectKeys: ["shared", "windows-only"] }],
    ]),
  ).toEqual([
    { ...profile, name: "Game Dev", projectKeys: ["shared", "mac-only", "windows-only"] },
  ]);
});
