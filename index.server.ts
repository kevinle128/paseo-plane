import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAccount } from "./server/account";
import { ensureDataDir, resolveDataDir } from "./server/data-dir";
import { createLinkTool } from "./server/link-tool";
import { createOpenHook } from "./server/open-hook";
import { createPlaneClient } from "./server/plane-client";
import { createPlaneTasks } from "./server/plane-tasks";
import { createRecapSender } from "./server/recap-sender";
import { createSkills } from "./server/skills";
import { createStore } from "./server/store";
import { createTaskContent } from "./server/task-content";
import { createTurnContextHook } from "./server/turn-context-hook";
import { cancelRpc, loginRpc, logoutRpc, skillsGetRpc, statusRpc } from "./shared/rpc";
import { tasksLinkRpc, tasksSearchRpc, tasksStateRpc } from "./shared/tasks";
import { connection, parsePlaneUrl } from "./shared/settings";
import { PLUGIN_VERSION } from "./shared/version";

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
  const content = createTaskContent(dir);
  const tasks = createPlaneTasks({
    client: account.client,
    currentCredential: () => account.currentCredential(),
    content,
    now: Date.now,
    log,
  });
  // A sign out or a replaced credential drops every cache that holds Plane data. Markers stay on purpose.
  account.onCleared(() => {
    void tasks.clear().catch(() => log("task content could not be cleared"));
  });
  void ready.then((failure) => (failure ? undefined : content.prune(Date.now()))).catch(() => log("task content prune failed"));
  // The search input schema comes from the host's plugin package. An older host does not export it, and a
  // handler with no input schema makes the host process exit on the first search. Leave the search out there:
  // the host answers "Unknown RPC method" and the plugin keeps running.
  if (tasksSearchRpc.input) server.handle(tasksSearchRpc, guarded((input) => tasks.search(input)));
  else log("the task search needs a newer Paseo; update Paseo on this host");
  server.handle(tasksLinkRpc, guarded(({ workItemId }) => tasks.link(workItemId)));
  server.handle(tasksStateRpc, guarded((input) => tasks.state(input)));

  // A host without agent tools cannot build the tool; the plugin still runs and panes keep the picker.
  let linkTool: ReturnType<typeof createLinkTool> | undefined;
  try {
    linkTool = createLinkTool({
      tasks,
      content,
      currentCredential: () => account.currentCredential(),
      ready: async () => {
        const failure = await ready;
        if (failure) throw failure;
      },
      log,
    });
  } catch {
    log("this Paseo has no agent tools; agents cannot link their own panes");
  }
  // The open hook reads local files only. It must not wait for `ready`: an agent can open before the data
  // directory exists, and then simply gets no server.
  const open = createOpenHook({
    currentCredential: () => account.currentCredential(),
    mcpUrl: (credential) => account.mcpUrl(credential),
    linkTool,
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
    version: PLUGIN_VERSION,
    log,
  });
  server.handle(skillsGetRpc, guarded(skills));

  // An older daemon refuses this hook name: the link and the pill still work, and the agent can read the
  // task through the Plane MCP.
  let removeTurnHook: (() => void) | undefined;
  try {
    removeTurnHook = server.addHook(
      "agent.turn.request",
      createTurnContextHook({ currentCredential: () => account.currentCredential(), generation: () => tasks.generation(), content, log }),
    );
  } catch {
    log("this Paseo has no agent.turn.request hook; panes get no task context");
  }

  // Recaps use a client of their own: each request has 10 seconds, and a 401 removes the credential that made it.
  const recaps = createRecapSender({
    client: createPlaneClient({
      signal: lifetime.signal,
      timeoutMs: 10_000,
      onUnauthorized: (credentialId) => {
        void account.handleUnauthorized(credentialId).catch(() => log("credential cleanup failed"));
      },
    }),
    currentCredential: () => account.currentCredential(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
    log,
  });
  // An older daemon refuses this hook name: the plugin runs without sending recaps to Plane.
  let removeRecapHook: (() => void) | undefined;
  try {
    removeRecapHook = server.addHook("agent.recap.after", (payload) => recaps.handle(payload));
  } catch {
    log("this Paseo has no agent.recap.after hook; recaps are not sent to Plane");
  }

  const unsubscribe = settings.subscribe(() => {
    void account.syncUrl().catch(() => console.error("settings change handling failed"));
  });

  return () => {
    lifetime.abort();
    account.dispose();
    removeOpenHook();
    removeTurnHook?.();
    removeRecapHook?.();
    recaps.dispose();
    void Promise.resolve(unsubscribe()).catch(() => undefined);
  };
}
