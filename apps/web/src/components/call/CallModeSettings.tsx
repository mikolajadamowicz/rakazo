import { useLingui } from "@lingui/react/macro";
import { callAutoLanguage } from "../../lib/calls/call-language-preference";
import { liveCalls } from "../../lib/calls/live-call-preference";
import { SettingsSwitchRow } from "../settings/SettingsRows";

/** How this device takes calls. A live call follows the caller's language by itself. */
export function CallModeSettings({ liveCall }: { liveCall: boolean }) {
  const { t } = useLingui();
  const live = liveCalls.use();
  const autoLanguage = callAutoLanguage.use();
  return (
    <>
      {liveCall ? (
        <SettingsSwitchRow
          label={t`Live calls`}
          description={t`Talk over the bot to interrupt it.`}
          checked={live}
          onCheckedChange={(checked) => liveCalls.set(checked)}
        />
      ) : null}
      {liveCall && live ? null : (
        <SettingsSwitchRow
          label={t`Detect call language automatically`}
          checked={autoLanguage}
          onCheckedChange={(checked) => callAutoLanguage.set(checked)}
        />
      )}
    </>
  );
}
