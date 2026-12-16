import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const START_HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const END_HOURS = Array.from({ length: 24 }, (_, index) => index + 1);
const RETENTION_PRESETS = [30, 92, 180, 365] as const;

function formatHourOption(
  hour: number,
  locale: string | undefined,
  timestampFormat: "locale" | "12-hour" | "24-hour",
): string {
  const date = new Date(2026, 0, 1, hour === 24 ? 0 : hour, 0);
  const formatted = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(timestampFormat === "locale" ? {} : { hour12: timestampFormat === "12-hour" }),
  }).format(date);
  return hour === 24 && timestampFormat === "24-hour" ? "24:00" : formatted;
}

export function UsageSettingsPanel() {
  const gt = useGT();
  const navigate = useNavigate();
  const locale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const retentionMixed = useScopedSettingsMixed(["usageHistoryRetentionDays"]);

  const startHour = settings.usageActiveHoursStart;
  const endHour = Math.max(startHour + 1, settings.usageActiveHoursEnd);
  const activeHoursDirty =
    settings.usageActiveHoursStart !== DEFAULT_UNIFIED_SETTINGS.usageActiveHoursStart ||
    settings.usageActiveHoursEnd !== DEFAULT_UNIFIED_SETTINGS.usageActiveHoursEnd;

  const retention = settings.usageHistoryRetentionDays;
  const retentionValue = retention === "unlimited" ? "unlimited" : String(retention);
  const customRetention =
    typeof retention === "number" &&
    !RETENTION_PRESETS.includes(retention as (typeof RETENTION_PRESETS)[number])
      ? retention
      : null;
  const sourceCount = Object.keys(settings.usageLimitSources).length;

  const retentionLabel = (value: number | "unlimited") =>
    value === "unlimited"
      ? gt`Unlimited`
      : value === DEFAULT_UNIFIED_SETTINGS.usageHistoryRetentionDays
        ? gt`${{ days: value }} days (default)`
        : gt`${{ days: value }} days`;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="limits-and-sidebar"
        title={gt`Limits & sidebar`}
        headerAction={
          <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/usage" })}>
            {gt`Open Usage`}
          </Button>
        }
      >
        <SettingsRow
          devicePreference
          {...setting("usage-limits-show-used")}
          description={
            <T>
              Fill usage limit bars from 0% to 100% used instead of draining the remaining
              allowance.
            </T>
          }
          resetAction={
            settings.usageLimitsShowUsed !== DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed ? (
              <SettingResetButton
                ariaLabel={gt`Reset usage limit bar direction to default`}
                onClick={() =>
                  updateSettings({
                    usageLimitsShowUsed: DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.usageLimitsShowUsed}
              onCheckedChange={(checked) =>
                updateSettings({ usageLimitsShowUsed: Boolean(checked) })
              }
              aria-label={gt`Show usage consumed`}
            />
          }
        />
        <SettingsRow
          devicePreference
          {...setting("thread-details-usage-all-providers")}
          description={
            <T>
              Show usage limits for every enabled provider in the thread details panel instead of
              only the current thread's provider.
            </T>
          }
          resetAction={
            settings.threadDetailsUsageShowAllProviders !==
            DEFAULT_UNIFIED_SETTINGS.threadDetailsUsageShowAllProviders ? (
              <SettingResetButton
                ariaLabel={gt`Reset all-provider thread details limits to default`}
                onClick={() =>
                  updateSettings({
                    threadDetailsUsageShowAllProviders:
                      DEFAULT_UNIFIED_SETTINGS.threadDetailsUsageShowAllProviders,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.threadDetailsUsageShowAllProviders}
              onCheckedChange={(checked) =>
                updateSettings({ threadDetailsUsageShowAllProviders: Boolean(checked) })
              }
              aria-label={gt`Show all providers in thread details`}
            />
          }
        />
        <SettingsRow
          devicePreference
          {...setting("thread-details-usage-sub-pools")}
          description={
            <T>
              Split provider model pools (such as Antigravity Gemini and Claude &amp; GPT) into
              separate rows in the thread details panel. Full breakdowns always appear in Usage.
            </T>
          }
          resetAction={
            settings.threadDetailsUsageShowSubPools !==
            DEFAULT_UNIFIED_SETTINGS.threadDetailsUsageShowSubPools ? (
              <SettingResetButton
                ariaLabel={gt`Reset thread details model pools to default`}
                onClick={() =>
                  updateSettings({
                    threadDetailsUsageShowSubPools:
                      DEFAULT_UNIFIED_SETTINGS.threadDetailsUsageShowSubPools,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.threadDetailsUsageShowSubPools}
              disabled={!settings.threadDetailsUsageShowAllProviders}
              onCheckedChange={(checked) =>
                updateSettings({ threadDetailsUsageShowSubPools: Boolean(checked) })
              }
              aria-label={gt`Show model pools in thread details`}
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="forecasting-and-analytics" title={gt`Forecasting & analytics`}>
        <SettingsRow
          devicePreference
          {...setting("usage-active-hours")}
          description={
            <T>
              Daily working hours used to pace quota ticks and run-out forecasts. Set 12:00 AM to
              12:00 AM (24:00) for continuous 24-hour pacing.
            </T>
          }
          resetAction={
            activeHoursDirty ? (
              <SettingResetButton
                ariaLabel={gt`Reset active pace hours to default`}
                onClick={() =>
                  updateSettings({
                    usageActiveHoursStart: DEFAULT_UNIFIED_SETTINGS.usageActiveHoursStart,
                    usageActiveHoursEnd: DEFAULT_UNIFIED_SETTINGS.usageActiveHoursEnd,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <Select
                value={String(startHour)}
                onValueChange={(value) => {
                  const nextStart = Number(value);
                  if (!Number.isInteger(nextStart) || nextStart < 0 || nextStart > 23) return;
                  const nextEnd = Math.max(nextStart + 1, endHour);
                  updateSettings({
                    usageActiveHoursStart: nextStart,
                    ...(nextEnd !== settings.usageActiveHoursEnd
                      ? { usageActiveHoursEnd: nextEnd }
                      : {}),
                  });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-28 min-w-28!"
                  aria-label={gt`Active hours start`}
                >
                  <SelectValue>{formatHourOption(startHour, locale, timestampFormat)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {START_HOURS.map((hour) => (
                    <SelectItem key={hour} value={String(hour)}>
                      {formatHourOption(hour, locale, timestampFormat)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <span aria-hidden className="text-xs text-muted-foreground">
                –
              </span>
              <Select
                value={String(endHour)}
                onValueChange={(value) => {
                  const nextEnd = Number(value);
                  if (!Number.isInteger(nextEnd) || nextEnd < 1 || nextEnd > 24) return;
                  const nextStart = Math.min(startHour, nextEnd - 1);
                  updateSettings({
                    usageActiveHoursEnd: nextEnd,
                    ...(nextStart !== settings.usageActiveHoursStart
                      ? { usageActiveHoursStart: nextStart }
                      : {}),
                  });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-28 min-w-28!"
                  aria-label={gt`Active hours end`}
                >
                  <SelectValue>{formatHourOption(endHour, locale, timestampFormat)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {END_HOURS.map((hour) => (
                    <SelectItem key={hour} value={String(hour)}>
                      {formatHourOption(hour, locale, timestampFormat)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          devicePreference
          {...setting("usage-heatmap-range")}
          description={<T>Choose how many weeks the Usage activity calendar shows by default.</T>}
          resetAction={
            settings.usageHeatmapRange !== DEFAULT_UNIFIED_SETTINGS.usageHeatmapRange ? (
              <SettingResetButton
                ariaLabel={gt`Reset activity heatmap range to default`}
                onClick={() =>
                  updateSettings({ usageHeatmapRange: DEFAULT_UNIFIED_SETTINGS.usageHeatmapRange })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.usageHeatmapRange}
                onValueChange={(value) => {
                  if (value === "13w" || value === "53w") {
                    updateSettings({ usageHeatmapRange: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Activity heatmap range`}
                >
                  <SelectValue>
                    {settings.usageHeatmapRange === "53w" ? gt`53 weeks` : gt`13 weeks (default)`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="13w">{gt`13 weeks (default)`}</SelectItem>
                  <SelectItem value="53w">{gt`53 weeks`}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection id="history-and-sources" title={gt`History & sources`}>
        <SettingsRow
          serverScoped
          {...setting("usage-history-retention")}
          settingKeys={["usageHistoryRetentionDays"]}
          description={
            <T>
              How long this environment keeps scanned usage history in its local cache. Saved in
              server settings.
            </T>
          }
          resetAction={
            retentionMixed || retention !== DEFAULT_UNIFIED_SETTINGS.usageHistoryRetentionDays ? (
              <SettingResetButton
                ariaLabel={gt`Reset usage history retention to default`}
                onClick={() =>
                  updateSettings({
                    usageHistoryRetentionDays: DEFAULT_UNIFIED_SETTINGS.usageHistoryRetentionDays,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-44">
              <Select
                value={retentionMixed ? null : retentionValue}
                onValueChange={(value) => {
                  if (value === "unlimited") {
                    updateSettings({ usageHistoryRetentionDays: "unlimited" });
                    return;
                  }
                  const days = Number(value);
                  if (Number.isInteger(days) && days > 0) {
                    updateSettings({ usageHistoryRetentionDays: days });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`Usage history retention`}
                >
                  <SelectValue>
                    {retentionMixed
                      ? gt({ context: "values differ across targets" })`Mixed`
                      : retentionLabel(retention)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {RETENTION_PRESETS.map((days) => (
                    <SelectItem key={days} value={String(days)}>
                      {retentionLabel(days)}
                    </SelectItem>
                  ))}
                  {customRetention !== null ? (
                    <SelectItem value={String(customRetention)}>
                      {retentionLabel(customRetention)}
                    </SelectItem>
                  ) : null}
                  <SelectItem value="unlimited">{retentionLabel("unlimited")}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...setting("usage-external-sources")}
          description={
            sourceCount === 0
              ? gt`No CLI Proxy or HTTP quota sources configured on this environment.`
              : gt`${plural(
                  { count: sourceCount },
                  {
                    one: part`${{ count: sourceCount }} external quota source configured on this environment.`,
                    other: part`${{ count: sourceCount }} external quota sources configured on this environment.`,
                  },
                )}`
          }
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/providers", hash: "usage-providers" })}
            >
              {gt`Manage in Providers`}
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
