import { useState, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { Moon, Sun } from "lucide-react";
import { Button } from "./ui/button";
export function Brand() {
  return (
    <div className="brand">
      <img src="/brand/Logo1.png" alt="B’GROCERIES" width={140} height={36} />
    </div>
  );
}
export function Language() {
  const { i18n, t } = useTranslation();
  return (
    <div className="language-switch" role="group" aria-label={t("language")}>
      <button
        type="button"
        lang="en"
        aria-pressed={i18n.language === "en"}
        onClick={() => i18n.changeLanguage("en")}
      >
        EN
      </button>
      <button
        type="button"
        lang="km"
        aria-pressed={i18n.language === "km"}
        onClick={() => i18n.changeLanguage("km")}
      >
        ខ្មែរ
      </button>
    </div>
  );
}
export const themeOptions = [
  { id: "light", mode: "light" },
  { id: "dark", mode: "dark" },
  { id: "ocean", mode: "light" },
  { id: "forest", mode: "dark" },
  { id: "lavender", mode: "light" },
  { id: "sand", mode: "light" },
  { id: "midnight", mode: "dark" },
] as const;

export function useThemePreference() {
  const [choice, setChoice] = useState(() => {
    const saved = localStorage.getItem("kpi-theme");
    return themeOptions.find(option => option.id === saved) ?? themeOptions[1];
  });
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = choice.mode;
    if (choice.id === choice.mode) delete root.dataset.palette;
    else root.dataset.palette = choice.id;
    localStorage.setItem("kpi-theme", choice.id);
  }, [choice]);
  return { choice, setChoice };
}
export function ThemeToggle({
  choice,
  setChoice,
}: ReturnType<typeof useThemePreference>) {
  const { t } = useTranslation();
  const light = choice.mode === "light";
  const label = t(light ? "darkTheme" : "lightTheme");
  return (
    <Button
      variant="outline"
      size="icon"
      className="theme-toggle"
      onClick={() => setChoice(light ? themeOptions[1] : themeOptions[0])}
      aria-label={label}
      title={label}
    >
      {light ? <Moon size={16} /> : <Sun size={16} />}
    </Button>
  );
}
