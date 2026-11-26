import { useState, useEffect } from "react";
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
export function useThemePreference() {
  const [light, setLight] = useState(
    () => localStorage.getItem("kpi-theme") === "light",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = light ? "light" : "dark";
    localStorage.setItem("kpi-theme", light ? "light" : "dark");
  }, [light]);
  return { light, setLight };
}
export function ThemeToggle({
  light,
  setLight,
}: ReturnType<typeof useThemePreference>) {
  const { t } = useTranslation();
  const label = t(light ? "darkTheme" : "lightTheme");
  return (
    <Button
      variant="outline"
      size="icon"
      className="theme-toggle"
      onClick={() => setLight(!light)}
      aria-label={label}
      title={label}
    >
      {light ? <Moon size={16} /> : <Sun size={16} />}
    </Button>
  );
}
