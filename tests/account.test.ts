import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as realSleep } from "node:timers/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccount, resolveMcpUrl, type Account } from "../server/account";
import { createStore, type CredentialFile, type Store } from "../server/store";
import { ERROR_DENIED, ERROR_EXPIRED, ERROR_FAILED, PLANE_UNREACHABLE_TEXT, URL_REQUIRED_TEXT } from "../shared/messages";
import { fakeFetch, type FakeReply, type FakeRequest } from "./fake-fetch";

const API = "http://localhost:8000";
const WEB = "http://localhost:3000";
const TOKEN = "plane_api_super_secret_token";

const startReply = {
  device_code: "dev-code",
  user_code: "ABCD-EFGH",
  verification_uri: `${WEB}/device`,
  verification_uri_complete: `${WEB}/device?code=ABCD-EFGH`,
  interval: 5,
  expires_in: 600,
};
const approved = {
  status: "approved",
  access_token: TOKEN,
  token_type: "api_key",
  expires_at: null,
  user: { id: "u1", email: "kevin@example.com", display_name: "Kevin Le" },
};
const pending = { status: 400, body: { error: "authorization_pending" } };

let dir: string;
let store: Store;
let planeUrl: string | null;
let logs: string[];
let account: Account;

function credential(overrides: Partial<CredentialFile> = {}): CredentialFile {
  return {
    id: "cred-1",
    origin: API,
    webOrigin: WEB,
    token: TOKEN,
    userName: "Kevin Le",
    createdAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

/** Routes by path; a path with a list answers each call with the next item and repeats the last one. */
function plane(routes: Record<string, FakeReply | FakeReply[] | ((request: FakeRequest) => FakeReply | Promise<FakeReply>)>) {
  const used = new Map<string, number>();
  return fakeFetch((request) => {
    const path = new URL(request.url).pathname;
    const route = routes[path];
    if (route === undefined) return { status: 404 };
    if (typeof route === "function") return route(request);
    if (!Array.isArray(route)) return route;
    const index = used.get(path) ?? 0;
    used.set(path, index + 1);
    return route[Math.min(index, route.length - 1)] ?? { status: 404 };
  });
}

function make(fetch: typeof globalThis.fetch, env: NodeJS.ProcessEnv = {}): Account {
  account = createAccount({
    store,
    readPlaneUrl: async () => planeUrl,
    fetch,
    log: (message) => logs.push(message),
    env,
  });
  return account;
}

/** Moves the fake clock, then lets real file I/O that the timers started finish. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await realSleep(40);
}

/** Waits for the credential write an approval starts: it is real file I/O that the fake clock does not drive. */
async function credentialStored(): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (await store.read()) return;
    await realSleep(10);
  }
  throw new Error("the credential was not stored");
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  dir = await mkdtemp(join(tmpdir(), "paseo-plane-account-"));
  store = createStore(dir);
  planeUrl = API;
  logs = [];
});
afterEach(async () => {
  account?.dispose();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe("sign-in", () => {
  it("shows the waiting state with the user code and the verification page", async () => {
    const fake = plane({ "/auth/device/start/": { status: 200, body: startReply } });
    const status = await make(fake.fetch).login();
    expect(status).toEqual({ state: "waiting", userCode: "ABCD-EFGH", verificationUri: `${WEB}/device?code=ABCD-EFGH` });
    expect(await account.status()).toEqual(status);
  });

  it("returns the same attempt when login is called twice while waiting", async () => {
    const fake = plane({ "/auth/device/start/": { status: 200, body: startReply } });
    make(fake.fetch);
    await account.login();
    await account.login();
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/start/"))).toHaveLength(1);
  });

  it("asks for the Plane URL when none is saved", async () => {
    planeUrl = null;
    const fake = plane({});
    expect(await make(fake.fetch).login()).toEqual({ state: "signed_out", error: URL_REQUIRED_TEXT });
    expect(fake.calls).toHaveLength(0);
  });

  it("polls on the timer, stores the token with mode 0600 and the web origin of another port", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": [pending, { status: 200, body: approved }],
      "/api/v1/users/me/workspaces/": { status: 200, body: [{ slug: "vtc", name: "VTC Studio" }] },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    expect(await account.status()).toMatchObject({ state: "waiting" });
    await advance(5_000);
    await credentialStored();
    const status = await account.status();
    expect(status).toEqual({ state: "signed_in", userName: "Kevin Le", workspaceNames: ["VTC Studio"] });
    const saved = await store.read();
    expect(saved).toMatchObject({ origin: API, webOrigin: WEB, token: TOKEN, userName: "Kevin Le" });
    expect((await stat(join(dir, "credential.json"))).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });

  it("polls only from the timer: status reads cause no token request", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    for (let i = 0; i < 5; i += 1) await account.status();
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(0);
    await advance(5_000);
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(1);
  });

  it("adds 5 seconds after slow_down and the next poll waits for them", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": [{ status: 400, body: { error: "slow_down" } }, pending],
    });
    make(fake.fetch);
    await account.login();
    const polls = () => fake.calls.filter((call) => call.url.endsWith("/auth/device/token/")).length;
    await advance(5_000);
    expect(polls()).toBe(1);
    await advance(9_900);
    expect(polls()).toBe(1);
    await advance(200);
    expect(polls()).toBe(2);
  });

  it("stops on a verification page that is not http or https", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: { ...startReply, verification_uri_complete: "javascript:alert(1)" } },
    });
    expect(await make(fake.fetch).login()).toEqual({ state: "signed_out", error: ERROR_FAILED });
  });

  it("reports an unreachable Plane at start", async () => {
    const fake = plane({ "/auth/device/start/": new TypeError("fetch failed") as unknown as FakeReply });
    expect(await make(fake.fetch).login()).toEqual({ state: "signed_out", error: PLANE_UNREACHABLE_TEXT });
  });

  it.each([
    ["access_denied", ERROR_DENIED],
    ["expired_token", ERROR_EXPIRED],
    ["invalid_grant", ERROR_FAILED],
  ])("ends in signed_out with a message on %s", async (error, message) => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": { status: 400, body: { error } },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    expect(await account.status()).toEqual({ state: "signed_out", error: message });
    await advance(60_000);
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(1);
  });

  it("gives up at the local deadline", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    await advance(10 * 60 * 1000 + 6_000);
    expect(await account.status()).toEqual({ state: "signed_out", error: ERROR_EXPIRED });
  });

  it("keeps polling through a failed poll", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": [{ status: 503 }, { status: 200, body: approved }],
      "/api/v1/users/me/workspaces/": { status: 200, body: [] },
    });
    make(fake.fetch);
    await account.login();
    await advance(10_000);
    await credentialStored();
    expect(await account.status()).toMatchObject({ state: "signed_in" });
  });
});

describe("replies that arrive late", () => {
  function held() {
    let release: (reply: FakeReply) => void = () => undefined;
    const reply = new Promise<FakeReply>((resolve) => {
      release = resolve;
    });
    return { reply, release: (value: FakeReply) => release(value) };
  }

  it("drops an approval that arrives after the deadline and revokes its token", async () => {
    const hold = held();
    const fake = plane({
      "/auth/device/start/": { status: 200, body: { ...startReply, expires_in: 8 } },
      "/auth/device/token/": () => hold.reply,
      "/auth/device/revoke/": { status: 204 },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    await advance(4_000);
    hold.release({ status: 200, body: approved });
    await advance(1);
    expect(await store.read()).toBeNull();
    expect(fake.calls.find((call) => call.url.endsWith("/auth/device/revoke/"))?.headers["x-api-key"]).toBe(TOKEN);
    expect(await account.status()).toEqual({ state: "signed_out", error: ERROR_EXPIRED });
  });

  it("drops an approval that arrives after the saved Plane URL changed", async () => {
    const hold = held();
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": () => hold.reply,
      "/auth/device/revoke/": { status: 204 },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    planeUrl = "http://localhost:9000";
    hold.release({ status: 200, body: approved });
    await advance(1);
    expect(await store.read()).toBeNull();
    const revokes = fake.calls.filter((call) => call.url.endsWith("/auth/device/revoke/"));
    expect(revokes.map((call) => [call.url, call.headers["x-api-key"]])).toEqual([[`${API}/auth/device/revoke/`, TOKEN]]);
    expect(fake.calls.filter((call) => !call.url.startsWith(`${API}/`))).toEqual([]);
    expect(await account.status()).toEqual({ state: "signed_out" });
  });

  it("wakes up at the deadline when it falls before the next interval", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: { ...startReply, expires_in: 7 } },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    await advance(2_100);
    expect(await account.status()).toEqual({ state: "signed_out", error: ERROR_EXPIRED });
  });

  it("ends the attempt when a token poll is redirected", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": { status: 302, headers: { location: "https://elsewhere.example" } },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    expect(await account.status()).toEqual({ state: "signed_out", error: ERROR_FAILED });
    await advance(60_000);
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(1);
  });
});

describe("cancel and replacement", () => {
  it("cancel stops the polling and makes no Plane call", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    const before = fake.calls.length;
    expect(await account.cancel()).toEqual({ state: "signed_out" });
    await advance(60_000);
    expect(fake.calls).toHaveLength(before);
  });

  it("drops a reply that arrives after cancel and revokes its token", async () => {
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => {
      release = resolve;
    });
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": () => held,
      "/auth/device/revoke/": { status: 204 },
    });
    make(fake.fetch);
    await account.login();
    await advance(5_000);
    await account.cancel();
    release({ status: 200, body: approved });
    await advance(1);
    expect(await store.read()).toBeNull();
    const revoke = fake.calls.find((call) => call.url.endsWith("/auth/device/revoke/"));
    expect(revoke?.headers["x-api-key"]).toBe(TOKEN);
    expect(await account.status()).toEqual({ state: "signed_out" });
  });

  it("cancels the attempt when the Plane URL changes while waiting", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    planeUrl = "http://localhost:9000";
    expect(await account.status()).toEqual({ state: "signed_out" });
    const before = fake.calls.length;
    await advance(30_000);
    expect(fake.calls).toHaveLength(before);
  });

  it("cancels on the timer when the URL changed and nobody read the status", async () => {
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": pending,
    });
    make(fake.fetch);
    await account.login();
    planeUrl = "http://localhost:9000";
    await advance(5_000);
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(0);
    expect(await account.status()).toEqual({ state: "signed_out" });
  });

  it("keeps a credential for the same Plane URL: Sign in does not revoke a working sign-in", async () => {
    await store.write(credential());
    const fake = plane({ "/api/v1/users/me/workspaces/": { status: 200, body: [] } });
    make(fake.fetch);
    expect(await account.login()).toEqual({ state: "signed_in", userName: "Kevin Le" });
    expect(fake.calls.some((call) => call.url.includes("/auth/device/"))).toBe(false);
    expect((await store.read())?.token).toBe(TOKEN);
  });

  it("answers signed out when Sign in finds its credential rejected and the 401 body never arrives", async () => {
    await store.write(credential());
    const fetch = (async () => ({
      status: 401,
      headers: new Headers(),
      text: async () => {
        throw new Error("connection closed");
      },
    })) as unknown as typeof globalThis.fetch;
    make(fetch);
    expect(await account.login()).toEqual({ state: "signed_out" });
    expect(await store.read()).toBeNull();
  });

  it("drops a grant whose start reply arrives after the Plane URL changed", async () => {
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => {
      release = resolve;
    });
    const fake = plane({ "/auth/device/start/": () => held, "/auth/device/token/": pending });
    make(fake.fetch);
    const login = account.login();
    await advance(1);
    planeUrl = "http://localhost:9000";
    await account.syncUrl();
    release({ status: 200, body: startReply });
    expect(await login).toEqual({ state: "signed_out" });
    await advance(30_000);
    expect(fake.calls.filter((call) => call.url.endsWith("/auth/device/token/"))).toHaveLength(0);
  });

  it("revokes and removes a credential of another Plane URL before a new sign-in starts", async () => {
    await store.write(credential({ origin: "http://localhost:9000", token: "old_token" }));
    const fake = plane({
      "/auth/device/revoke/": { status: 204 },
      "/auth/device/start/": { status: 200, body: startReply },
    });
    make(fake.fetch);
    await account.login();
    const paths = fake.calls.map((call) => new URL(call.url).pathname);
    expect(paths).toEqual(["/auth/device/revoke/", "/auth/device/start/"]);
    expect(fake.calls[0]?.url).toBe("http://localhost:9000/auth/device/revoke/");
    expect(fake.calls[0]?.headers["x-api-key"]).toBe("old_token");
    expect(await store.read()).toBeNull();
  });
});

describe("sign out", () => {
  it("revokes against the stored origin and deletes the file", async () => {
    await store.write(credential({ origin: "https://old.example.com" }));
    planeUrl = API;
    const fake = plane({ "/auth/device/revoke/": { status: 204 } });
    make(fake.fetch);
    expect(await account.logout()).toEqual({ state: "signed_out" });
    expect(fake.calls[0]?.url).toBe("https://old.example.com/auth/device/revoke/");
    expect(await store.read()).toBeNull();
  });

  it("deletes the file even when the revoke fails", async () => {
    await store.write(credential());
    const fake = plane({ "/auth/device/revoke/": new TypeError("offline") as unknown as FakeReply });
    make(fake.fetch);
    await account.logout();
    expect(await store.read()).toBeNull();
  });

  it("clears every cache that holds Plane data", async () => {
    await store.write(credential());
    const fake = plane({ "/auth/device/revoke/": { status: 204 } });
    make(fake.fetch);
    const cleared = vi.fn();
    account.onCleared(cleared);
    await account.logout();
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("shows signed out for another Plane URL but keeps the file so Sign out can still revoke it", async () => {
    await store.write(credential());
    planeUrl = "https://other.example.com";
    const fake = plane({ "/auth/device/revoke/": { status: 204 } });
    make(fake.fetch);
    expect(await account.status()).toEqual({ state: "signed_out" });
    expect(await store.read()).not.toBeNull();
    expect(await account.currentCredential()).toBeNull();
    planeUrl = API;
    expect((await account.currentCredential())?.id).toBe("cred-1");
    await account.logout();
    expect(fake.calls[0]?.headers["x-api-key"]).toBe(TOKEN);
  });
});

describe("unauthorized replies", () => {
  it("keeps the file when the 401 belongs to an older credential", async () => {
    await store.write(credential({ id: "current" }));
    make(plane({}).fetch);
    await account.handleUnauthorized("older");
    expect((await store.read())?.id).toBe("current");
  });

  it("deletes the file when the 401 belongs to the current credential", async () => {
    await store.write(credential({ id: "current" }));
    make(plane({}).fetch);
    const cleared = vi.fn();
    account.onCleared(cleared);
    await account.handleUnauthorized("current");
    expect(await store.read()).toBeNull();
    expect(cleared).toHaveBeenCalled();
  });

  it("deletes the credential when the workspace call answers 401", async () => {
    await store.write(credential());
    make(plane({ "/api/v1/users/me/workspaces/": { status: 401 } }).fetch);
    expect(await account.status()).toEqual({ state: "signed_out" });
    expect(await store.read()).toBeNull();
    await advance(1);
    expect(await account.status()).toEqual({ state: "signed_out" });
  });
});

describe("workspace label", () => {
  const signedIn = async (reply: FakeReply) => {
    await store.write(credential());
    const fake = plane({ "/api/v1/users/me/workspaces/": reply });
    make(fake.fetch);
    return { fake, status: await account.status() };
  };

  it("lists one workspace", async () => {
    const { status } = await signedIn({ status: 200, body: [{ slug: "vtc", name: "VTC Studio" }] });
    expect(status.workspaceNames).toEqual(["VTC Studio"]);
  });

  it("sorts several workspaces by name", async () => {
    const { status } = await signedIn({
      status: 200,
      body: [
        { slug: "b", name: "Beta" },
        { slug: "a", name: "Alpha" },
      ],
    });
    expect(status.workspaceNames).toEqual(["Alpha", "Beta"]);
  });

  it("leaves the workspace part out when the call fails", async () => {
    const { status } = await signedIn({ status: 500 });
    expect(status).toEqual({ state: "signed_in", userName: "Kevin Le" });
  });

  it("asks Plane at most once per five minutes", async () => {
    const { fake } = await signedIn({ status: 200, body: [{ slug: "a", name: "A" }] });
    await account.status();
    await advance(4 * 60 * 1000);
    await account.status();
    const count = () => fake.calls.filter((call) => call.url.endsWith("/workspaces/")).length;
    expect(count()).toBe(1);
    await advance(61 * 1000);
    await account.status();
    expect(count()).toBe(2);
  });
});

describe("MCP url", () => {
  it("is the Plane URL plus /mcp", () => {
    expect(resolveMcpUrl("https://plane.example.com", undefined, () => undefined)).toBe("https://plane.example.com/mcp");
  });

  it("takes the override only when both addresses are loopback", () => {
    const ignored = vi.fn();
    expect(resolveMcpUrl("http://localhost:8000", "http://localhost:8001/mcp", ignored)).toBe("http://localhost:8001/mcp");
    expect(ignored).not.toHaveBeenCalled();
    expect(resolveMcpUrl("https://plane.example.com", "http://localhost:8001/mcp", ignored)).toBe("https://plane.example.com/mcp");
    expect(resolveMcpUrl("http://localhost:8000", "https://evil.example.com/mcp", ignored)).toBe("http://localhost:8000/mcp");
    expect(resolveMcpUrl("http://localhost:8000", "not a url", ignored)).toBe("http://localhost:8000/mcp");
    expect(ignored).toHaveBeenCalledTimes(3);
  });

  it("logs the ignored override once", () => {
    make(plane({}).fetch, { PASEO_PLANE_MCP_URL: "https://evil.example.com/mcp" });
    account.mcpUrl({ origin: "http://localhost:8000" });
    account.mcpUrl({ origin: "http://localhost:8000" });
    expect(logs.filter((line) => line.includes("PASEO_PLANE_MCP_URL"))).toHaveLength(1);
  });
});

describe("secrets", () => {
  it("never appears in a log line, a status or an RPC-visible error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fake = plane({
      "/auth/device/start/": { status: 200, body: startReply },
      "/auth/device/token/": [{ status: 200, body: approved }],
      "/api/v1/users/me/workspaces/": new TypeError(`fetch failed ${TOKEN}`) as unknown as FakeReply,
      "/auth/device/revoke/": new TypeError(`fetch failed ${TOKEN}`) as unknown as FakeReply,
    });
    make(fake.fetch);
    const seen: unknown[] = [await account.login()];
    await advance(5_000);
    await credentialStored();
    seen.push(await account.status(), await account.logout());
    // Both failing requests ran, so their errors were in reach of the logs and the replies checked below.
    const paths = fake.calls.map((call) => new URL(call.url).pathname);
    expect(paths).toContain("/api/v1/users/me/workspaces/");
    expect(paths).toContain("/auth/device/revoke/");
    expect(seen[1]).toEqual({ state: "signed_in", userName: "Kevin Le" });
    const all = JSON.stringify([seen, logs, spy.mock.calls]);
    expect(all).not.toContain(TOKEN);
    spy.mockRestore();
  });
});
