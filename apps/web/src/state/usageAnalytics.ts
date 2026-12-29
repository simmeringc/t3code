import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { resolveUsageAccess } from "@t3tools/client-runtime/state/usage-access";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { UsageProviderKind, UsageSummaryInput } from "@t3tools/contracts/usage";
import type { UsageAnalyticsInput } from "@t3tools/contracts/usageAnalytics";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import {
  analyticsInput,
  mergeUsageAnalytics,
  type EnvironmentAnalytics,
} from "../components/usage/UsageAnalyticsSection.logic";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope } from "./session";

const analyticsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:usage:analytics",
  tag: WS_METHODS.usageGetAnalytics,
  staleTimeMs: 30_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }) =>
    Atom.make((get) => {
      const settings = get(serverEnvironment.settingsValueAtom(environmentId));
      return JSON.stringify([
        settings?.usagePriceOverrides,
        settings?.usageModelAliases,
        Object.entries(settings?.providerInstances ?? {}).map(([id, instance]) => [
          id,
          resolveProviderInstanceEnabled(instance),
          instance.usageAccess,
        ]),
      ]);
    }),
});

interface Selection {
  input: UsageAnalyticsInput;
  ids: readonly EnvironmentId[] | null;
}

const bySelection = Atom.family((key: string) => {
  const { input, ids } = JSON.parse(key) as Selection;
  return Atom.make((get) => {
    const answers: EnvironmentAnalytics[] = [];
    const readable: EnvironmentId[] = [];
    const failed: string[] = [];
    let waiting = false;
    for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
      if (ids && !ids.includes(environmentId)) continue;
      const session = get(environmentSession.sessionStateAtom(environmentId));
      const access = resolveUsageAccess({
        connectionPhase: presentation.connection.phase,
        session: AsyncResult.getOrElse(session, () => null),
        hasSessionError: session._tag === "Failure",
      });
      waiting ||= access.isPending;
      if (!access.canReadDiagnostics || presentation.connection.phase !== "connected") {
        if (!access.isPending) failed.push(presentation.entry.target.label);
        continue;
      }
      readable.push(environmentId);
      const modelFilter = get(serverEnvironment.usageModelFilterAtom(environmentId));
      const result = get(analyticsQuery({ environmentId, input: { ...input, modelFilter } }));
      waiting ||= result.waiting || result._tag === "Initial";
      if (result._tag === "Failure") failed.push(presentation.entry.target.label);
      if (result._tag === "Success") answers.push({ environmentId, summary: result.value });
    }
    return {
      analytics: mergeUsageAnalytics(answers, input.resolution === "hour"),
      readable,
      failed,
      isPending: waiting && answers.length === 0,
      isRefreshing: waiting && answers.length > 0,
    };
  }).pipe(Atom.withLabel("web-usage:analytics-selection"));
});

export function useUsageAnalytics(
  input: UsageSummaryInput,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
  projectKey: string | null,
  heatmapRange: NonNullable<UsageAnalyticsInput["heatmapRange"]> = "13w",
) {
  const gt = useGT();
  const request = (window: UsageSummaryInput) =>
    analyticsInput(window, hiddenProviders, projectKey, heatmapRange);
  const selection: Selection = {
    input: request(input),
    ids: selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds].sort(),
  };
  const { analytics, readable, failed, isPending, isRefreshing } = useAtomValue(
    bySelection(JSON.stringify(selection)),
  );
  function refresh(nextWindow = input) {
    for (const environmentId of readable) {
      if (!readEnvironmentScope(environmentId, AuthDiagnosticsReadScope)) continue;
      const modelFilter = appAtomRegistry.get(
        serverEnvironment.usageModelFilterAtom(environmentId),
      );
      appAtomRegistry.refresh(
        analyticsQuery({ environmentId, input: { ...request(nextWindow), modelFilter } }),
      );
    }
  }
  return {
    analytics,
    isPending,
    isRefreshing,
    refresh,
    error: failed.length
      ? gt`Analytics unavailable for ${{ environments: failed.join(", ") }}.`
      : null,
  };
}
