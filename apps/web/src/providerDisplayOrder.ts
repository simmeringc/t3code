import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export interface ProviderDisplayOrderEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly isDefault: boolean;
}

export function compareProviderLabels(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: "base" });
}

export function sortByProviderLabel<T>(
  items: ReadonlyArray<T>,
  getLabel: (item: T) => string,
  getTieBreak?: (item: T) => string,
): ReadonlyArray<T> {
  return items.toSorted(
    (left, right) =>
      compareProviderLabels(getLabel(left), getLabel(right)) ||
      (getTieBreak ? getTieBreak(left).localeCompare(getTieBreak(right)) : 0),
  );
}

/**
 * Orders provider instances alphabetically by display name while keeping each built-in driver's
 * default instance before its custom instances. ACP Registry entries represent independent agents
 * and sort individually by their own display name.
 */
export function sortProviderInstancesAlphabetically<T extends ProviderDisplayOrderEntry>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<T> {
  if (entries.length < 2) return entries;
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const groupKey =
      entry.driverKind === "acpRegistry"
        ? `acpRegistry:${entry.instanceId}`
        : `driver:${entry.driverKind}`;
    const bucket = groups.get(groupKey);
    if (bucket) {
      bucket.push(entry);
    } else {
      groups.set(groupKey, [entry]);
    }
  }
  const orderedGroups = [...groups.values()].map((bucket) => {
    const orderedBucket = bucket.toSorted((left, right) => {
      if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
      return (
        compareProviderLabels(left.displayName, right.displayName) ||
        left.instanceId.localeCompare(right.instanceId)
      );
    });
    const lead = orderedBucket[0]!;
    return {
      leadLabel: lead.displayName,
      leadDriver: lead.driverKind,
      leadInstanceId: lead.instanceId,
      items: orderedBucket,
    };
  });
  orderedGroups.sort(
    (left, right) =>
      compareProviderLabels(left.leadLabel, right.leadLabel) ||
      left.leadDriver.localeCompare(right.leadDriver) ||
      left.leadInstanceId.localeCompare(right.leadInstanceId),
  );
  return orderedGroups.flatMap((group) => group.items);
}
