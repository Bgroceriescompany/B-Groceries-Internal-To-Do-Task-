import axios from "axios";
import { create } from "zustand";
export type User = {
  id: string;
  name: string;
  email: string;
  role: string;
  departmentId: string | null;
  modules?: string[];
  modifyModules?: string[];
  mustChangePassword?: boolean;
  position?: string | null;
  active?: boolean;
  department?: { name: string };
  idleTimeoutMinutes?: 1 | 3 | 5 | 15;
};
export type SessionInfo = {
  id: string;
  idleTimeoutMinutes: 1 | 3 | 5 | 15;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
};
type Auth = {
  user: User | null;
  token: string | null;
  session: SessionInfo | null;
  revision: number;
  reason: "idle" | "expired" | null;
  set: (user: User | null, token: string | null, session?: SessionInfo) => void;
  updateSession: (session: SessionInfo) => void;
};
export const useAuth = create<Auth>((set) => ({
  user: null,
  token: null,
  session: null,
  revision: 0,
  reason: null,
  set: (user, token, session) =>
    set((state) => ({
      user,
      token,
      session: session ?? null,
      revision: state.revision + 1,
      reason: null,
    })),
  updateSession: (session) =>
    set((state) => (state.session?.id === session.id ? { session } : {})),
}));
export const api = axios.create({ baseURL: "/api", withCredentials: true });
api.interceptors.request.use(
  (c) => {
    const { token, session } = useAuth.getState();
    Object.assign(c, { requestSessionId: session?.id });
    if (token) c.headers.Authorization = "Bearer " + token;
    return c;
  },
  undefined,
  { synchronous: true },
);
let pending: Promise<void> | null = null;
export async function restore() {
  if (!pending) {
    const revision = useAuth.getState().revision;
    const refresh = () =>
      axios.post("/api/auth/refresh", {}, { withCredentials: true });
    const getRefresh = async () => {
      if (navigator.locks)
        return await navigator.locks.request(
          "bgroceries-refresh",
          async () => await refresh(),
        );
      return await refresh();
    };
    // Refresh cookies are shared between tabs; serialize rotation to avoid false reuse detection.
    pending = getRefresh()
      .then((r) => {
        if (useAuth.getState().revision === revision)
          useAuth
            .getState()
            .set(r.data.user, r.data.accessToken, r.data.session);
      })
      .catch(() => {
        if (useAuth.getState().revision === revision) {
          useAuth.getState().set(null, null);
          useAuth.setState({ reason: "expired" });
        }
      })
      .finally(() => {
        pending = null;
      });
  }
  await pending;
}

export async function logout(reason: "idle" | "expired" | null = null) {
  const { token, session } = useAuth.getState();
  useAuth.getState().set(null, null);
  useAuth.setState({ reason });
  if (session && typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("bgroceries-session");
    channel.postMessage({ type: "logout", id: session.id, reason });
    channel.close();
  }
  // Bypass refresh/retry logic: a logout must never restore credentials.
  await axios.post(
    "/api/auth/logout",
    {},
    {
      withCredentials: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    },
  );
}
api.interceptors.response.use(
  (r) => r,
  async (e) => {
    const c = e.config;
    if (
      e.response?.status === 401 &&
      c &&
      !c._retry &&
      !c.signal?.aborted &&
      c.requestSessionId &&
      c.requestSessionId === useAuth.getState().session?.id &&
      !["/auth/login", "/auth/refresh", "/auth/logout"].includes(c.url) &&
      useAuth.getState().token
    ) {
      c._retry = true;
      if (c.headers.Authorization === "Bearer " + useAuth.getState().token)
        await restore();
      if (
        !c.signal?.aborted &&
        useAuth.getState().token &&
        c.requestSessionId === useAuth.getState().session?.id
      )
        return api(c);
    }
    return Promise.reject(e);
  },
);
export const errorText = (e: unknown) =>
  axios.isAxiosError(e) ? (e.response?.data?.message ?? e.message) : String(e);
export type Task = {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  startAt: string | null;
  dueAt: string;
  completedAt: string | null;
  weight: number;
  assigneeId: string;
  assignee: User;
  creator: { id: string; name: string };
  department: { name: string };
  approvals?: {
    id: string;
    reviewer: { name: string };
    decision: string;
    comment: string;
    createdAt: string;
  }[];
  history?: { id: string; action: string; createdAt: string }[];
  attachments?: { id: string; name: string; mime: string }[];
};
