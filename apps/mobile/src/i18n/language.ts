import { matchSupportedLocale } from "@windilo/shared";
import { getLocales } from "expo-localization";

export function getSystemLocale() {
  return matchSupportedLocale(getLocales().map((locale) => locale.languageTag));
}
