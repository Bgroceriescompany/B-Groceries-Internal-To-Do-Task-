import axios from "axios";
import { create } from "zustand";
export type User = {
  id: string;
  name: string;
  email: string;
  role: string;
  departmentId: string | null;
  modules?: string[];
  mustChangePassword?: boolean;
  position?: string | null;
  active?: boolean;
  department?: { name: string };
};
type Auth = {
  user: User | null;
  token: string | null;
  set: (user: User | null, token: string | null) => void;
};
export const useAuth = create<Auth>((set) => ({
  user: null,
  token: null,
  set: (user, token) => set({ user, token }),
}));
export const api = axios.create({ baseURL: "/api", withCredentials: true });
api.interceptors.request.use((c) => {
  const token = useAuth.getState().token;
  if (token) c.headers.Authorization = "Bearer " + token;
  return c;
});
let pending: Promise<void> | null = null;
export async function restore() {
  if (!pending)
    pending = axios
      .post("/api/auth/refresh", {}, { withCredentials: true })
      .then((r) => {
        useAuth.getState().set(r.data.user, r.data.accessToken);
      })
      .catch(() => {
        useAuth.getState().set(null, null);
      })
      .finally(() => {
        pending = null;
      });
  await pending;
}
api.interceptors.response.use(
  (r) => r,
  async (e) => {
    const c = e.config;
    if (e.response?.status === 401 && !c._retry && !c.url.includes("/auth/")) {
      c._retry = true;
      await restore();
      if (useAuth.getState().token) return api(c);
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
