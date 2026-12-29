import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  DEFAULT_MOBILE_PUSH_IDLE_SCOPE,
  DEFAULT_MOBILE_PUSH_IDLE_SECONDS,
  MAX_MOBILE_PUSH_IDLE_SECONDS,
  MIN_MOBILE_PUSH_IDLE_SECONDS,
  type MobilePushIdleScope,
} from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";

import {
  PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE,
  usePrimarySettings,
  usePrimarySettingsAvailable,
  useUpdatePrimarySettings,
} from "../../hooks/useSettings";
import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const MOBILE_PUSH_IDLE_PRESETS = [0, 30, 60, 120, 300, 600] as const;

function formatIdleThresholdLabel(seconds: number, gt: ReturnType<typeof useGT>): string {
  switch (seconds) {
    case 0:
      return gt`Always notify (off)`;
    case 30:
      return gt`30 seconds`;
    case 60:
      return gt`1 minute`;
    case 120:
      return gt`2 minutes`;
    case 300:
      return gt`5 minutes`;
    case 600:
      return gt`10 minutes`;
    default:
      return seconds % 60 === 0
        ? gt`${{ minutes: seconds / 60 }} minutes`
        : gt`${{ seconds }} seconds`;
  }
}

export function MobilePushIdleSettings() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = usePrimarySettings();
  const updatePrimarySettings = useUpdatePrimarySettings();
  const primaryAvailable = usePrimarySettingsAvailable();
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryCanWrite = useEnvironmentScope(
    primaryEnvironment?.environmentId ?? null,
    AuthSettingsWriteScope,
  );
  const primaryPolicy = primaryEnvironment?.serverConfig?.managedPolicy;

  const lockReasonFor = (key: "mobilePushIdleSeconds" | "mobilePushIdleScope") => {
    if (primaryPolicy !== undefined && isManagedSettingPath(primaryPolicy, key)) {
      return gt`Managed by ${{ organization: primaryPolicy.organization }}.`;
    }
    if (!primaryAvailable || primaryEnvironment === null) {
      return m(PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE);
    }
    if (!primaryCanWrite) {
      return gt`This connection lacks permission to change settings on ${{ environments: primaryEnvironment.label }}.`;
    }
    return undefined;
  };

  const idleSecondsLock = lockReasonFor("mobilePushIdleSeconds");
  const idleScopeLock = lockReasonFor("mobilePushIdleScope");
  const idleSeconds = settings.mobilePushIdleSeconds;
  const idleScope = settings.mobilePushIdleScope;
  const hasCustomPreset = !(MOBILE_PUSH_IDLE_PRESETS as readonly number[]).includes(idleSeconds);
  const options = hasCustomPreset
    ? [...MOBILE_PUSH_IDLE_PRESETS, idleSeconds].toSorted((left, right) => left - right)
    : MOBILE_PUSH_IDLE_PRESETS;

  const scopeLabel = (scope: MobilePushIdleScope) =>
    scope === "completed-only" ? gt`Finished turns only` : gt`All alerts`;

  return (
    <>
      <SettingsRow
        {...setting("mobile-push-idle-seconds")}
        managed={idleSecondsLock}
        description={
          <T>
            Wait until this computer is idle before sending T3 Connect mobile alerts. Live
            Activities stay active and dismiss silently when runs finish at your desk. Screen lock
            notifies right away.
          </T>
        }
        resetAction={
          idleSecondsLock === undefined && idleSeconds !== DEFAULT_MOBILE_PUSH_IDLE_SECONDS ? (
            <SettingResetButton
              ariaLabel={gt`Reset mobile alerts when away to default`}
              onClick={() =>
                updatePrimarySettings({
                  mobilePushIdleSeconds: DEFAULT_MOBILE_PUSH_IDLE_SECONDS,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={String(idleSeconds)}
            disabled={idleSecondsLock !== undefined}
            onValueChange={(value) => {
              const parsed = Number(value);
              if (
                Number.isInteger(parsed) &&
                parsed >= MIN_MOBILE_PUSH_IDLE_SECONDS &&
                parsed <= MAX_MOBILE_PUSH_IDLE_SECONDS
              ) {
                updatePrimarySettings({ mobilePushIdleSeconds: parsed });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Mobile alerts when away`}
            >
              <SelectValue>{formatIdleThresholdLabel(idleSeconds, gt)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {options.map((seconds) => (
                <SelectItem key={seconds} hideIndicator value={String(seconds)}>
                  {formatIdleThresholdLabel(seconds, gt)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("mobile-push-idle-scope")}
        managed={idleScopeLock}
        description={
          <T>
            Choose whether approvals, questions, and failures also wait while you are active at this
            computer (re-checking automatically if you step away) or always break through.
          </T>
        }
        resetAction={
          idleScopeLock === undefined && idleScope !== DEFAULT_MOBILE_PUSH_IDLE_SCOPE ? (
            <SettingResetButton
              ariaLabel={gt`Reset mobile idle gate scope to default`}
              onClick={() =>
                updatePrimarySettings({
                  mobilePushIdleScope: DEFAULT_MOBILE_PUSH_IDLE_SCOPE,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={idleScope}
            disabled={idleScopeLock !== undefined || idleSeconds === 0}
            onValueChange={(value) => {
              if (value === "all" || value === "completed-only") {
                updatePrimarySettings({ mobilePushIdleScope: value });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Mobile idle gate scope`}
            >
              <SelectValue>{scopeLabel(idleScope)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="all">
                {scopeLabel("all")}
              </SelectItem>
              <SelectItem hideIndicator value="completed-only">
                {scopeLabel("completed-only")}
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}
