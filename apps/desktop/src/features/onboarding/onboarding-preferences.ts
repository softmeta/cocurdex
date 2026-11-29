import type { ThemeMode } from "@/features/settings/preferences";
import type { LanguageMode } from "@/i18n/language";

export interface OnboardingPreferences {
  languageMode: LanguageMode;
  themeMode: ThemeMode;
  onLanguageModeChange(languageMode: LanguageMode): void;
  onThemeModeChange(themeMode: ThemeMode): void;
}
