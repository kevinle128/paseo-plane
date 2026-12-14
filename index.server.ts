import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAccount } from "./server/account";
import { ensureDataDir, resolveDataDir } from "./server/data-dir";
import { createStore } from "./server/store";
import { cancelRpc, loginRpc, logoutRpc, statusRpc } from "./shared/rpc";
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
    <Input, Output>(run: () => Promise<Output>) =>
    async (_input: Input): Promise<Output> => {
      const failure = await ready;
      if (failure) throw failure;
      return run();
    };

  server.handle(statusRpc, guarded(() => account.status()));
  server.handle(loginRpc, guarded(() => account.login()));
  server.handle(cancelRpc, guarded(() => account.cancel()));
  server.handle(logoutRpc, guarded(() => account.logout()));

  const unsubscribe = settings.subscribe(() => {
    void account.syncUrl().catch(() => console.error("settings change handling failed"));
  });

  return () => {
    lifetime.abort();
    account.dispose();
    void Promise.resolve(unsubscribe()).catch(() => undefined);
  };
}
