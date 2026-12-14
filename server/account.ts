import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DEVICE_DEADLINE_MS, DEVICE_SLOW_DOWN_STEP_S, WORKSPACE_REFRESH_MS } from "../shared/constants";
import {
  ERROR_DENIED,
  ERROR_EXPIRED,
  ERROR_FAILED,
  PLANE_UNREACHABLE_TEXT,
  URL_REQUIRED_TEXT,
} from "../shared/messages";
import { isLoopback } from "../shared/settings";
import type { AccountStatus } from "../shared/status";
import { createDeviceFlow, type DeviceGrant, type PollResult } from "./device-flow";
import { PlaneError, createPlaneClient, parseJson } from "./plane-client";
import type { CredentialFile, Store } from "./store";

export interface AccountDeps {
  store: Store;
  /** The Plane origin in the saved settings, or `null` when it is empty or invalid. Local state only. */
  readPlaneUrl(): Promise<string | null>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  now?(): number;
  /** Runs `fn` once after `ms`; the result cancels it. */
  setTimer?(fn: () => void, ms: number): () => void;
  log?(message: string): void;
  env?: NodeJS.ProcessEnv;
}

interface Attempt {
  id: string;
  apiOrigin: string;
  grant: DeviceGrant;
  intervalMs: number;
  deadline: number;
  cancelTimer: () => void;
}

const WorkspaceList = z.array(z.object({ slug: z.string(), name: z.string().nullish() }));

function defaultTimer(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/**
 * `<Plane URL>/mcp`. `PASEO_PLANE_MCP_URL` may replace it for local runs, where the MCP server has a port of
 * its own, but only when both addresses are loopback: a remote override would send the token to any host.
 */
export function resolveMcpUrl(origin: string, override: string | undefined, onIgnored: () => void): string {
  const fallback = `${origin}/mcp`;
  if (!override) return fallback;
  try {
    const base = new URL(origin);
    const next = new URL(override);
    if ((next.protocol === "http:" || next.protocol === "https:") && isLoopback(base.hostname) && isLoopback(next.hostname)) {
      return next.toString();
    }
  } catch {
    // Falls through to the ignored case.
  }
  onIgnored();
  return fallback;
}

export function createAccount(deps: AccountDeps) {
  const log = deps.log ?? ((message: string) => console.error(message));
  const now = deps.now ?? Date.now;
  const schedule = deps.setTimer ?? defaultTimer;
  const env = deps.env ?? process.env;

  const client = createPlaneClient({
    fetch: deps.fetch,
    signal: deps.signal,
    // A 401 reaches here from any request that used a credential. The handler is queued, never awaited, so a
    // transition that already runs cannot wait for itself.
    onUnauthorized: (credentialId) => {
      void handleUnauthorized(credentialId).catch(() => log("credential cleanup failed"));
    },
  });
  const flow = createDeviceFlow(client);

  // Every transition runs on this chain. Network waits for polls stay outside it, so Cancel never waits for one.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  let attempt: Attempt | null = null;
  let lastError: string | undefined;
  let workspaceCache: { credentialId: string; at: number; names: string[] } | null = null;
  let mcpOverrideLogged = false;
  const clearListeners: (() => void)[] = [];

  async function planeUrl(): Promise<string | null> {
    try {
      return await deps.readPlaneUrl();
    } catch {
      return null;
    }
  }

  async function readCredential(): Promise<CredentialFile | null> {
    try {
      return await deps.store.read();
    } catch {
      log("credential read failed");
      return null;
    }
  }

  function endAttempt(): void {
    attempt?.cancelTimer();
    attempt = null;
  }

  function clearCaches(): void {
    workspaceCache = null;
    for (const listener of clearListeners) {
      try {
        listener();
      } catch {
        log("cache clear failed");
      }
    }
  }

  /** Revokes against the origin that issued the token, then deletes the file whatever Plane answered. */
  async function removeCredential(): Promise<void> {
    const credential = await readCredential();
    if (credential) await flow.revoke(credential.origin, credential.token);
    await deps.store.remove();
    clearCaches();
  }

  /** Deletes the credential only when the file still holds the one that got the 401. */
  async function dropCredential(credentialId: string): Promise<boolean> {
    const credential = await readCredential();
    // A 401 for an older credential says nothing about the current one.
    if (credential?.id !== credentialId) return false;
    await deps.store.remove();
    clearCaches();
    return true;
  }

  function handleUnauthorized(credentialId: string): Promise<void> {
    return serial(async () => {
      await dropCredential(credentialId);
    });
  }

  async function workspaceNames(credential: CredentialFile): Promise<string[] | undefined | "unauthorized"> {
    if (workspaceCache?.credentialId === credential.id && now() - workspaceCache.at < WORKSPACE_REFRESH_MS) {
      return workspaceCache.names;
    }
    try {
      const response = await client.request({
        url: `${credential.origin}/api/v1/users/me/workspaces/`,
        method: "GET",
        headers: { "X-Api-Key": credential.token },
        credentialId: credential.id,
      });
      if (response.status === 401) return "unauthorized";
      if (response.status !== 200) return undefined;
      const list = WorkspaceList.parse(parseJson(response));
      const names = list.map((item) => item.name || item.slug).sort((a, b) => a.localeCompare(b));
      workspaceCache = { credentialId: credential.id, at: now(), names };
      return names;
    } catch {
      return undefined;
    }
  }

  /** The credential counts only for the Plane URL it was issued for. */
  async function matchingCredential(url: string | null): Promise<CredentialFile | null> {
    if (!url) return null;
    const credential = await readCredential();
    return credential && credential.origin === url ? credential : null;
  }

  async function buildStatus(url: string | null): Promise<AccountStatus> {
    if (attempt) {
      return { state: "waiting", userCode: attempt.grant.userCode, verificationUri: attempt.grant.verificationUri };
    }
    const credential = await matchingCredential(url);
    if (credential) {
      const names = await workspaceNames(credential);
      if (names === "unauthorized") {
        // Answer from the state after the 401, so the screen does not keep showing a connection that is gone.
        // This can run inside a transition, so it does not queue on the chain.
        await dropCredential(credential.id);
        return { state: "signed_out" };
      }
      return {
        state: "signed_in",
        userName: credential.userName,
        ...(names && names.length > 0 ? { workspaceNames: names } : {}),
      };
    }
    return { state: "signed_out", ...(lastError ? { error: lastError } : {}) };
  }

  /** A change of the Plane URL while waiting cancels the attempt. */
  async function dropAttemptOnUrlChange(url: string | null): Promise<void> {
    if (!attempt || attempt.apiOrigin === url) return;
    await serial(async () => {
      if (attempt && attempt.apiOrigin !== url) endAttempt();
    });
  }

  function schedulePoll(current: Attempt): void {
    const untilDeadline = Math.max(0, current.deadline - now());
    current.cancelTimer = schedule(() => {
      void tick(current.id).catch(() => log("sign-in poll failed"));
    }, Math.min(current.intervalMs, untilDeadline));
  }

  function finishWithError(id: string, message: string): Promise<void> {
    return serial(async () => {
      if (attempt?.id !== id) return;
      endAttempt();
      lastError = message;
    });
  }

  async function tick(id: string): Promise<void> {
    const current = attempt;
    if (!current || current.id !== id) return;
    const url = await planeUrl();
    if (url !== current.apiOrigin) return dropAttemptOnUrlChange(url);
    if (now() >= current.deadline) return finishWithError(id, ERROR_EXPIRED);
    let result: PollResult;
    try {
      result = await flow.pollOnce(current.apiOrigin, current.grant.deviceCode);
    } catch (error) {
      log(`sign-in poll failed (${error instanceof PlaneError ? error.kind : "unknown"})`);
      result = { kind: "terminal", reason: "invalid" };
    }
    await serial(() => apply(current, result));
  }

  async function apply(current: Attempt, result: PollResult): Promise<void> {
    if (attempt?.id !== current.id) {
      // The attempt was canceled or replaced while the poll ran: the token, if any, is never stored.
      if (result.kind === "approved") void flow.revoke(current.apiOrigin, result.token);
      return;
    }
    // The reply may have waited on the network past the deadline, or across a save of another Plane URL whose
    // notification this chain has not handled yet. Neither may store a token.
    const url = await planeUrl();
    const expired = now() >= current.deadline;
    if (url !== current.apiOrigin || expired) {
      if (result.kind === "approved") void flow.revoke(current.apiOrigin, result.token);
      endAttempt();
      if (expired) lastError = ERROR_EXPIRED;
      return;
    }
    switch (result.kind) {
      case "pending":
      case "retry":
        schedulePoll(current);
        return;
      case "slow_down":
        current.intervalMs += DEVICE_SLOW_DOWN_STEP_S * 1000;
        schedulePoll(current);
        return;
      case "terminal":
        endAttempt();
        lastError = result.reason === "expired" ? ERROR_EXPIRED : result.reason === "denied" ? ERROR_DENIED : ERROR_FAILED;
        return;
      case "approved": {
        const credential: CredentialFile = {
          id: randomUUID(),
          origin: current.apiOrigin,
          webOrigin: current.grant.webOrigin,
          token: result.token,
          userName: result.userName,
          createdAt: new Date(now()).toISOString(),
        };
        endAttempt();
        try {
          await deps.store.write(credential);
        } catch {
          log("credential write failed");
          lastError = ERROR_FAILED;
          void flow.revoke(current.apiOrigin, result.token);
          return;
        }
        lastError = undefined;
        workspaceCache = null;
      }
    }
  }

  async function status(): Promise<AccountStatus> {
    const url = await planeUrl();
    await dropAttemptOnUrlChange(url);
    return buildStatus(url);
  }

  function login(): Promise<AccountStatus> {
    return serial(async () => {
      const url = await planeUrl();
      if (!url) {
        lastError = URL_REQUIRED_TEXT;
        return buildStatus(url);
      }
      if (attempt) {
        if (attempt.apiOrigin === url) return buildStatus(url);
        endAttempt();
      }
      // A credential for this Plane URL stays: replacing it takes Sign out first, so a stray Sign in press
      // (for example before the screen has read the status) cannot revoke a working sign-in.
      if (await matchingCredential(url)) {
        lastError = undefined;
        return buildStatus(url);
      }
      await removeCredential();
      lastError = undefined;
      let grant: DeviceGrant;
      try {
        grant = await flow.start(url);
      } catch (error) {
        log(`sign-in start failed (${error instanceof PlaneError ? error.kind : "unknown"})`);
        lastError = error instanceof PlaneError && error.kind !== "bad_response" ? PLANE_UNREACHABLE_TEXT : ERROR_FAILED;
        return buildStatus(url);
      }
      // The URL may have changed while the start request ran. The settings notification found no attempt to
      // cancel then, so this grant would send the browser to the previous Plane server.
      const latestUrl = await planeUrl();
      if (latestUrl !== url) return buildStatus(latestUrl);
      const started: Attempt = {
        id: randomUUID(),
        apiOrigin: url,
        grant,
        intervalMs: grant.intervalS * 1000,
        deadline: now() + Math.min(grant.expiresInS * 1000, DEVICE_DEADLINE_MS),
        cancelTimer: () => {},
      };
      attempt = started;
      schedulePoll(started);
      return buildStatus(url);
    });
  }

  /** Drops the attempt without a Plane call; the grant expires on Plane. */
  function cancel(): Promise<AccountStatus> {
    return serial(async () => {
      endAttempt();
      lastError = undefined;
      return buildStatus(await planeUrl());
    });
  }

  function logout(): Promise<AccountStatus> {
    return serial(async () => {
      endAttempt();
      lastError = undefined;
      await removeCredential();
      return buildStatus(await planeUrl());
    });
  }

  /** The credential for the Plane URL in the settings now; `null` when signed out or for another URL. */
  async function currentCredential(): Promise<CredentialFile | null> {
    return matchingCredential(await planeUrl());
  }

  function mcpUrl(credential: Pick<CredentialFile, "origin">): string {
    return resolveMcpUrl(credential.origin, env.PASEO_PLANE_MCP_URL, () => {
      if (mcpOverrideLogged) return;
      mcpOverrideLogged = true;
      log("PASEO_PLANE_MCP_URL ignored: it needs a loopback Plane URL and a loopback override");
    });
  }

  /** Registers a function that drops data cached from Plane; it runs on sign out and when a credential goes. */
  function onCleared(listener: () => void): void {
    clearListeners.push(listener);
  }

  function dispose(): void {
    endAttempt();
  }

  return {
    status,
    login,
    cancel,
    logout,
    currentCredential,
    mcpUrl,
    onCleared,
    dispose,
    /** Called when the saved Plane URL changes. */
    syncUrl: async () => dropAttemptOnUrlChange(await planeUrl()),
    handleUnauthorized,
    client,
  };
}

export type Account = ReturnType<typeof createAccount>;
