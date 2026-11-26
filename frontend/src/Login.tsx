import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck, LoaderCircle } from "lucide-react";
import { api, useAuth, errorText } from "./api";
import {
  Brand,
  Language,
  useThemePreference,
  ThemeToggle,
} from "./components/Account";
import { Button } from "./components/ui/button";
import { loadWorkspace } from "./loadWorkspace";
export default function Login() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const theme = useThemePreference();
  const { t } = useTranslation();
  const reason = useAuth((state) => state.reason);
  return (
    <div className="login">
      <section className="login-story">
        <Brand />
        <div>
          <span className="eyebrow">{t("brandCaption")}</span>
          <h1>{t("accountability")}</h1>
          <p>{t("brandSub")}</p>
        </div>
        <small>B’GROCERIES · INTERNAL WORKSPACE</small>
      </section>
      <section className="login-form">
        <div className="login-language">
          <ThemeToggle {...theme} />
          <Language />
        </div>
        <div
          className="login-content"
          onFocusCapture={() => {
            void loadWorkspace().catch(() => {});
          }}
        >
          <Brand />
          <h1>{t("signInTitle")}</h1>
          <p>{t("signInSub")}</p>
          {reason && (
            <p role="status">
              {t(reason === "idle" ? "idleSignedOut" : "sessionExpired")}
            </p>
          )}
          <form
            className="data-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (pending) return;
              const values = new FormData(event.currentTarget);
              setPending(true);
              setError("");
              try {
                const r = await api.post("/auth/login", {
                  email: values.get("email"),
                  password: values.get("password"),
                });
                useAuth
                  .getState()
                  .set(r.data.user, r.data.accessToken, r.data.session);
              } catch (err) {
                setError(errorText(err));
              } finally {
                setPending(false);
              }
            }}
          >
            <label>
              {t("email")}
              <input
                name="email"
                type="email"
                autoComplete="username"
                required
              />
            </label>
            <label>
              {t("password")}
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                maxLength={200}
                required
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <Button disabled={pending}>
              {pending && <LoaderCircle className="spin" size={16} />}
              {t("signIn")}
            </Button>
          </form>
          <p className="login-recovery">
            {t("forgotPassword")}{" "}
            <a
              href="https://t.me/BGroceriesIT"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("contactItTelegram")}
            </a>
          </p>
        </div>
        <small>
          <ShieldCheck size={16} />
          {t("scope")}
        </small>
      </section>
    </div>
  );
}
