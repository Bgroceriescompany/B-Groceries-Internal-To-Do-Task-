let workspace: Promise<typeof import("./App")> | undefined;
export function loadWorkspace() {
  return (workspace ??= import("./App").catch((error) => {
    workspace = undefined;
    throw error;
  }));
}
