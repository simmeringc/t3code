import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import {
  DEFAULT_MOBILE_PUSH_IDLE_SCOPE,
  DEFAULT_MOBILE_PUSH_IDLE_SECONDS,
  type MobilePushIdleScope,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ServerSettings from "../serverSettings.ts";

export const MIN_WAITING_RECHECK_DELAY_MS = 5_000;

export interface MobilePushIdleSettings {
  readonly mobilePushIdleSeconds: number;
  readonly mobilePushIdleScope: MobilePushIdleScope;
}

export const DEFAULT_MOBILE_PUSH_IDLE_SETTINGS: MobilePushIdleSettings = {
  mobilePushIdleSeconds: DEFAULT_MOBILE_PUSH_IDLE_SECONDS,
  mobilePushIdleScope: DEFAULT_MOBILE_PUSH_IDLE_SCOPE,
};

export function suppressedTerminalKey(
  state: Pick<RelayAgentActivityState, "phase" | "updatedAt"> | null,
  latestRunId: string | null | undefined,
): string | null {
  if (state === null || (state.phase !== "completed" && state.phase !== "failed")) {
    return null;
  }
  return `${state.phase}:${latestRunId ?? state.updatedAt}`;
}

export function shouldIdleGateRelayPhase(
  phase: RelayAgentActivityState["phase"] | null | undefined,
  settings: MobilePushIdleSettings,
): boolean {
  if (settings.mobilePushIdleSeconds <= 0 || phase === null || phase === undefined) {
    return false;
  }
  if (phase === "completed") {
    return true;
  }
  if (phase === "waiting_for_approval" || phase === "waiting_for_input" || phase === "failed") {
    return settings.mobilePushIdleScope === "all";
  }
  return false;
}

export type MobilePushIdleGateDecision =
  | { readonly action: "allow" }
  | { readonly action: "suppress-terminal" }
  | { readonly action: "suppress-waiting"; readonly recheckDelayMs: number };

export function evaluateMobilePushIdleGate(input: {
  readonly phase: RelayAgentActivityState["phase"] | null | undefined;
  readonly settings: MobilePushIdleSettings;
  readonly idleSeconds: number | null;
}): MobilePushIdleGateDecision {
  const { phase, settings, idleSeconds } = input;
  if (!shouldIdleGateRelayPhase(phase, settings)) {
    return { action: "allow" };
  }
  // Fail open when idle time is unavailable or screen is locked/suspended (Infinity).
  if (
    idleSeconds === null ||
    !Number.isFinite(idleSeconds) ||
    idleSeconds >= settings.mobilePushIdleSeconds
  ) {
    return { action: "allow" };
  }
  if (phase === "completed" || phase === "failed") {
    return { action: "suppress-terminal" };
  }
  const remainingSeconds = settings.mobilePushIdleSeconds - Math.max(0, idleSeconds);
  return {
    action: "suppress-waiting",
    recheckDelayMs: Math.max(MIN_WAITING_RECHECK_DELAY_MS, Math.ceil(remainingSeconds * 1_000)),
  };
}

export const readMobilePushIdleSettings = (
  serverSettingsOpt: Option.Option<ServerSettings.ServerSettingsService["Service"]>,
): Effect.Effect<MobilePushIdleSettings> =>
  Option.match(serverSettingsOpt, {
    onNone: () => Effect.succeed(DEFAULT_MOBILE_PUSH_IDLE_SETTINGS),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((settings) => ({
          mobilePushIdleSeconds: settings.mobilePushIdleSeconds,
          mobilePushIdleScope: settings.mobilePushIdleScope,
        })),
        Effect.orElseSucceed(() => DEFAULT_MOBILE_PUSH_IDLE_SETTINGS),
      ),
  });
