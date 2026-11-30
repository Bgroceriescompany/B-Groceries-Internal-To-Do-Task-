import { lazy, Suspense, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import axios from "axios";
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
  const scope = useAuth((s) =>
    JSON.stringify([
      s.session?.id,
      s.user?.id,
      s.user?.departmentId,
      s.user?.role,
      s.user?.mustChangePassword,
      s.user?.modules,
      s.user?.modifyModules,
    ]),
  );
  const [ready, setReady] = useState(false);
  useEffect(() => {
    restore().finally(() => setReady(true));
  }, []);
  if (!ready) return loading;
  return <ScopedSession key={scope} />;
}
function ScopedSession() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (failures, error) =>
              failures < 1 &&
              !axios.isCancel(error) &&
              (!axios.isAxiosError(error) ||
                !error.response ||
                error.response.status >= 500),
            staleTime: 15000,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <QueryClientProvider client={client}>
      <SessionView />
    </QueryClientProvider>
  );
}
function SessionView() {
  useIdleSession();
  const user = useAuth((s) => s.user);
  return user ? (
    <Suspense fallback={loading}>
      <Workspace />
    </Suspense>
  ) : (
    <Login />
  );
}
