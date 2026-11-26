import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, logout, useAuth, type SessionInfo } from "./api";

export function useIdleSession() {
  const sessionId = useAuth((state) => state.session?.id);
  const client = useQueryClient();
  useEffect(() => {
    if (!sessionId) return;
    const channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("bgroceries-session")
        : null;
    let lastSent = 0;
    let sending = false;
    let stopped = false;
    const initial = useAuth.getState().session!;
    let lastInteraction =
      Date.parse(initial.idleExpiresAt) - initial.idleTimeoutMinutes * 60000;
    let dirty = false;
    const expired = () => {
      const session = useAuth.getState().session;
      return (
        !session ||
        Date.now() >=
          Math.min(
            Math.max(
              Date.parse(session.idleExpiresAt),
              lastInteraction + session.idleTimeoutMinutes * 60000,
            ),
            Date.parse(session.absoluteExpiresAt),
          )
      );
    };
    const endSession = () => {
      if (stopped) return;
      stopped = true;
      void client.cancelQueries();
      client.clear();
      void logout("idle").catch(() => {
        /* Server deadlines still invalidate an offline session. */
      });
    };
    const sendActivity = () => {
      if (sending || stopped || !dirty || Date.now() - lastSent < 10000) return;
      const activityAgeMs = Date.now() - lastInteraction;
      if (activityAgeMs > 15000) {
        dirty = false;
        return;
      }
      sending = true;
      dirty = false;
      lastSent = Date.now();
      void api
        .post<{ session: SessionInfo }>("/auth/activity", { activityAgeMs })
        .then(({ data }) => {
          if (stopped || useAuth.getState().session?.id !== sessionId) return;
          useAuth.getState().updateSession(data.session);
          channel?.postMessage({ type: "session", session: data.session });
        })
        .catch(() => {
          if (expired()) endSession();
        })
        .finally(() => {
          sending = false;
        });
    };
    const check = () => {
      if (expired()) endSession();
      else sendActivity();
    };
    const activity = (event: Event) => {
      if (!event.isTrusted || document.visibilityState !== "visible" || stopped)
        return;
      // Check expiry before accepting a returning user's first interaction.
      if (expired()) return endSession();
      lastInteraction = Date.now();
      dirty = true;
      sendActivity();
    };
    if (channel)
      channel.onmessage = ({ data }) => {
        if (data.type === "logout" && data.id === sessionId) {
          stopped = true;
          useAuth.getState().set(null, null);
          useAuth.setState({ reason: data.reason });
          void client.cancelQueries();
          client.clear();
        } else if (
          data.type === "session" &&
          data.session?.id === sessionId &&
          !stopped
        ) {
          useAuth.getState().updateSession(data.session);
        }
      };
    const events = [
      "pointerdown",
      "pointermove",
      "keydown",
      "scroll",
      "touchstart",
    ];
    for (const event of events)
      window.addEventListener(event, activity, {
        passive: true,
        capture: true,
      });
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const timer = setInterval(check, 1000);
    check();
    return () => {
      stopped = true;
      clearInterval(timer);
      channel?.close();
      for (const event of events)
        window.removeEventListener(event, activity, true);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [sessionId, client]);
}
