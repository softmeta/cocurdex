import { Monitor, Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui";
import type { ThemeMode } from "../theme";

const THEME_MODES = [
  { icon: Sun, value: "light" },
  { icon: Moon, value: "dark" },
  { icon: Monitor, value: "system" },
] as const satisfies readonly { icon: unknown; value: ThemeMode }[];

function isThemeMode(value: string): value is ThemeMode {
  return THEME_MODES.some((mode) => mode.value === value);
}

export function ThemeModeToggle({
  value,
  onChange,
}: {
  value: ThemeMode;
  onChange(value: ThemeMode): void;
}) {
  const { t } = useTranslation("settings");
  return (
    <ToggleGroup
      spacing={0.5}
      type="single"
      value={value}
      variant="segmented"
      onValueChange={(next) => {
        if (isThemeMode(next)) onChange(next);
      }}
    >
      {THEME_MODES.map(({ icon: Icon, value: mode }) => (
        <ToggleGroupItem
          aria-label={t(`appearance.modes.${mode}`)}
          key={mode}
          value={mode}
        >
          <Icon className="me-1.5 size-3.5" />
          {t(`appearance.modes.${mode}`)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
