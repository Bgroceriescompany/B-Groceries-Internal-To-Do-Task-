import { lazy, Suspense, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { restore, useAuth } from "./api";
import { useIdleSession } from "./useIdleSession";
import Login from "./Login";
import { loadWorkspace } from "./loadWorkspace";

const Workspace = lazy(loadWorkspace);
const loading = (
  <div className="boot">
    <LoaderCircle className="spin" /> B’GROCERIES
  </div>
);
export default function SessionGate() {
  useIdleSession();
  const client = useQueryClient();
  const user = useAuth((state) => state.user);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    restore().finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (!user) {
      void client.cancelQueries();
      client.clear();
    }
  }, [user, client]);
  if (!ready) return loading;
  return user ? (
    <Suspense fallback={loading}>
      <Workspace />
    </Suspense>
  ) : (
    <Login />
  );
}
