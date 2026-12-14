import type { PluginServerContext } from "@getpaseo/plugin/server";
import pkg from "./package.json";
import { createAccount } from "./server/account";
import { ensureDataDir, resolveDataDir } from "./server/data-dir";
import { createOpenHook } from "./server/open-hook";
import { createSkills } from "./server/skills";
import { createStore } from "./server/store";
import { cancelRpc, loginRpc, logoutRpc, skillsGetRpc, statusRpc } from "./shared/rpc";
import { connection, parsePlaneUrl } from "./shared/settings";

export default function contribute(server: PluginServerContext): () => void {
  const settings = server.registerSettings(connection);
  const lifetime = new AbortController();
  const dir = resolveDataDir();
  const store = createStore(dir);

  // The Plane origin in the saved settings; an empty or invalid value counts as not set.
  const readPlaneUrl = async (): Promise<string | null> => {
    const state = await settings.read();
    if (state.status !== "ready") return null;
    const parsed = parsePlaneUrl(state.values.planeUrl);
    return parsed.ok ? parsed.origin : null;
  };

  const account = createAccount({ store, readPlaneUrl, signal: lifetime.signal });

  // Keep the outcome instead of a rejected promise: an unhandled rejection would exit the plugin process.
  const ready = ensureDataDir(dir).then(
    () => null,
    () => {
      console.error("data directory could not be created");
      return new Error("The Plane plugin could not start; see the plugin logs.");
    },
  );
  const guarded =
    <Input, Output>(run: (input: Input) => Promise<Output>) =>
    async (input: Input): Promise<Output> => {
      const failure = await ready;
      if (failure) throw failure;
      return run(input);
    };

  server.handle(statusRpc, guarded(() => account.status()));
  server.handle(loginRpc, guarded(() => account.login()));
  server.handle(cancelRpc, guarded(() => account.cancel()));
  server.handle(logoutRpc, guarded(() => account.logout()));

  const log = (message: string) => console.error(message);
  // The open hook reads local files only. It must not wait for `ready`: an agent can open before the data
  // directory exists, and then simply gets no server.
  const open = createOpenHook({
    currentCredential: () => account.currentCredential(),
    mcpUrl: (credential) => account.mcpUrl(credential),
    log,
  });
  // A sign out, a new sign-in or a revoked key leaves panes with a key that no longer works.
  account.onCleared(open.clear);
  const removeOpenHook = server.addHook("agent.open.before", open.hook);

  const skills = createSkills({
    client: account.client,
    currentCredential: () => account.currentCredential(),
    mcpUrl: (credential) => account.mcpUrl(credential),
    attached: open.attached,
    version: pkg.version,
    log,
  });
  server.handle(skillsGetRpc, guarded(skills));

  const unsubscribe = settings.subscribe(() => {
    void account.syncUrl().catch(() => console.error("settings change handling failed"));
  });

  return () => {
    lifetime.abort();
    account.dispose();
    removeOpenHook();
    void Promise.resolve(unsubscribe()).catch(() => undefined);
  };
}
