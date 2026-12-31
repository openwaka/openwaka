"use client";

import { useAppearance } from "@/components/appearance";
import { SettingRow, SettingsSection, settingsPanel } from "@/components/settings-panel";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsMobile } from "@/hooks/use-mobile";
import { APPEARANCE_OPTIONS, isAppearanceValue, type Appearance, type AppearanceKey } from "@/lib/appearance";
import { useLocale, type TranslationKey } from "@/lib/i18n";

const LABELS: { [Key in AppearanceKey]: { name: TranslationKey; values: Record<Appearance[Key], TranslationKey> } } = {
  theme: { name: "appearanceTheme", values: { light: "appearanceThemeLight", dark: "appearanceThemeDark", system: "appearanceThemeSystem" } },
  font: { name: "appearanceFont", values: { inter: "appearanceFontInter", system: "appearanceFontSystem" } },
  sidebar: { name: "appearanceSidebar", values: { narrow: "appearanceSidebarNarrow", wide: "appearanceSidebarWide", icons: "appearanceSidebarIcons" } },
  chatWidth: { name: "appearanceChatWidth", values: { standard: "appearanceChatWidthStandard", wide: "appearanceChatWidthWide" } },
};

/** How the console looks in this browser. A phone has a drawer and a full-width chat, so it offers only theme and font. */
export function AppearanceSettings() {
  const { t } = useLocale();
  const isMobile = useIsMobile();
  return (
    <SettingsSection title={t("appearanceTitle")} hint={t("appearanceHint")}>
      <div className={settingsPanel}>
        <AppearanceRow setting="theme" />
        <AppearanceRow setting="font" />
        {isMobile ? null : <><AppearanceRow setting="sidebar" /><AppearanceRow setting="chatWidth" /></>}
      </div>
    </SettingsSection>
  );
}

function AppearanceRow<Key extends AppearanceKey>({ setting }: { setting: Key }) {
  const { t } = useLocale();
  const { appearance, change } = useAppearance();
  const name = t(LABELS[setting].name);
  const values = (APPEARANCE_OPTIONS[setting] as readonly unknown[]).filter((value) => isAppearanceValue(setting, value));
  const text = (value: Appearance[Key]) => t(LABELS[setting].values[value]);
  return (
    <SettingRow label={name}>
      <Select value={appearance[setting]} onValueChange={(next) => { if (isAppearanceValue(setting, next)) change(setting, next); }}>
        <SelectTrigger className="w-full" aria-label={name}>
          <SelectValue>{(value) => isAppearanceValue(setting, value) ? text(value) : ""}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">
          {values.map((value) => <SelectItem key={value} value={value}>{text(value)}</SelectItem>)}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}
