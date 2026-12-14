import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlaneClient } from "../server/plane-client";
import { createRecapSender, type RecapSender } from "../server/recap-sender";
import type { CredentialFile } from "../server/store";
import { fakeFetch, type FakeReply, type FakeRequest } from "./fake-fetch";

const API = "http://localhost:8000";
const TOKEN = "plane_api_secret_token";
const RECAP = "SECRET-RECAP-TEXT did the thing";
const credential: CredentialFile = {
  id: "c1",
  origin: API,
  webOrigin: API,
  token: TOKEN,
  userName: "K",
  createdAt: "2026-12-14T00:00:00.000Z",
};
const plane = {
  host: API,
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: "wi-42",
  key: "NT-42",
  title: "Fix rounding",
  url: `${API}/vtc/browse/NT-42/`,
};
const event = (overrides: { metadata?: Record<string, unknown>; text?: string; at?: string; id?: string } = {}) => ({
  agent: { id: overrides.id ?? "agent/1", metadata: overrides.metadata ?? { plane } },
  recap: { text: overrides.text ?? RECAP, at: overrides.at ?? "2026-12-14T10:00:00.000Z" },
});

let signedIn: CredentialFile | null;
let logs: string[];
let sender: RecapSender;
let calls: FakeRequest[];
let onUnauthorized: ReturnType<typeof vi.fn<(credentialId: string) => void>>;

function setup(handler: (request: FakeRequest, index: number) => FakeReply | Promise<FakeReply>) {
  let index = 0;
  const fake = fakeFetch((request) => handler(request, index++));
  calls = fake.calls;
  onUnauthorized = vi.fn<(credentialId: string) => void>();
  sender = createRecapSender({
    client: createPlaneClient({ fetch: fake.fetch, timeoutMs: 10_000, onUnauthorized }),
    currentCredential: async () => signedIn,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: (message) => logs.push(message),
  });
}

/** The handler now lasts as long as the send, so a test starts it and lets the fake clock run. */
const fire = (payload: unknown) => {
  const done = sender.handle(payload);
  pending.push(done);
  return done;
};
let pending: Promise<void>[];

const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  signedIn = credential;
  logs = [];
  pending = [];
});
afterEach(() => {
  sender?.dispose();
  vi.useRealTimers();
});

describe("recap sender", () => {
  it("sends one POST with the exact path, key and body", async () => {
    setup(() => ({ status: 200, body: { stored: true } }));
    void fire(event());
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${API}/api/v1/workspaces/vtc/agent-sessions/agent%2F1/recap/`,
      method: "POST",
      body: { work_item_id: "wi-42", recap: RECAP, recap_at: "2026-12-14T10:00:00.000Z" },
    });
    expect(calls[0]?.headers["x-api-key"]).toBe(TOKEN);
  });

  it("sends nothing without plane metadata, with invalid metadata, when signed out, or for another host", async () => {
    setup(() => ({ status: 200 }));
    void fire(event({ metadata: {} }));
    void fire(event({ metadata: { plane: { key: "NT-1" } } }));
    void fire(event({ metadata: { plane: { ...plane, host: "https://other.example.com" } } }));
    signedIn = null;
    void fire(event());
    await settle(100_000);
    expect(calls).toHaveLength(0);
  });

  it("ignores a payload of another shape with one log line", async () => {
    setup(() => ({ status: 200 }));
    void fire({ agent: { id: 3 }, recap: "x" });
    void fire(event({ text: "" }));
    void fire(event({ at: "not a time" }));
    expect(calls).toHaveLength(0);
    expect(logs).toEqual(["recap event ignored (unexpected shape)"]);
  });

  it("cuts a recap at the length Plane accepts", async () => {
    setup(() => ({ status: 200 }));
    void fire(event({ text: "x".repeat(25_000) }));
    await settle();
    expect((calls[0]?.body as { recap: string }).recap).toHaveLength(20_000);
  });

  it("retries after a 503 and stops on success", async () => {
    setup((_request, index) => (index === 0 ? { status: 503 } : { status: 200 }));
    void fire(event());
    await settle();
    expect(calls).toHaveLength(1);
    await settle(1_000);
    expect(calls).toHaveLength(2);
    await settle(60_000);
    expect(calls).toHaveLength(2);
  });

  it("retries after a network failure", async () => {
    setup((_request, index) => (index === 0 ? (new TypeError(`down ${TOKEN}`) as unknown as FakeReply) : { status: 200 }));
    void fire(event());
    await settle(1_000);
    expect(calls).toHaveLength(2);
  });

  it("gives up after three retries with one log line", async () => {
    setup(() => ({ status: 503 }));
    void fire(event());
    await settle(1_000 + 5_000 + 25_000 + 1);
    expect(calls).toHaveLength(4);
    await settle(100_000);
    expect(calls).toHaveLength(4);
    expect(logs.filter((line) => line.includes("gave up"))).toHaveLength(1);
  });

  it("does not retry a 400, a 404 or a 409", async () => {
    for (const status of [400, 404, 409]) {
      setup(() => ({ status }));
      void fire(event());
      await settle(60_000);
      expect(calls).toHaveLength(1);
    }
  });

  it("reports a 401 for the credential that made the request and does not retry", async () => {
    setup(() => ({ status: 401 }));
    void fire(event());
    await settle(60_000);
    expect(onUnauthorized).toHaveBeenCalledWith("c1");
    expect(calls).toHaveLength(1);
  });

  it("does not retry a redirect", async () => {
    setup(() => ({ status: 302, headers: { location: "https://elsewhere.example" } }));
    void fire(event());
    await settle(60_000);
    expect(calls).toHaveLength(1);
  });

  it("lets a newer recap of the same agent cancel the retry of an older one", async () => {
    setup((request, index) => (index === 0 ? { status: 503 } : { status: 200 }));
    void fire(event({ text: "old recap", at: "2026-12-14T10:00:00.000Z" }));
    await settle();
    void fire(event({ text: "new recap", at: "2026-12-14T10:05:00.000Z" }));
    await settle(60_000);
    expect(calls.map((call) => (call.body as { recap: string }).recap)).toEqual(["old recap", "new recap"]);
  });

  it("keeps recaps of different agents apart", async () => {
    setup((request, index) => (index === 0 ? { status: 503 } : { status: 200 }));
    void fire(event({ id: "a1" }));
    await settle();
    void fire(event({ id: "a2" }));
    await settle(1_000);
    expect(calls).toHaveLength(3);
  });

  it("drops the retry when the user signs out during the wait", async () => {
    setup(() => ({ status: 503 }));
    void fire(event());
    await settle();
    signedIn = null;
    await settle(60_000);
    expect(calls).toHaveLength(1);
  });

  it("drops the retry when another account signs in during the wait", async () => {
    setup(() => ({ status: 503 }));
    void fire(event());
    await settle();
    signedIn = { ...credential, id: "c2", token: "other" };
    await settle(60_000);
    expect(calls).toHaveLength(1);
  });

  it("never throws, and never logs the token, the recap or the body", async () => {
    setup(() => new TypeError(`boom ${TOKEN} ${RECAP}`) as unknown as FakeReply);
    const done = sender.handle(event());
    await settle(100_000);
    await expect(done).resolves.toBeUndefined();
    const failing = createRecapSender({
      client: createPlaneClient({ fetch: (async () => new Response("")) as never }),
      currentCredential: async () => {
        throw new Error(`read ${TOKEN}`);
      },
      setTimer: () => () => undefined,
      log: (message) => logs.push(message),
    });
    await expect(failing.handle(event())).resolves.toBeUndefined();
    const all = JSON.stringify(logs);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("SECRET-RECAP-TEXT");
  });

  it("does not retry a 429", async () => {
    setup(() => ({ status: 429 }));
    void fire(event());
    await settle(60_000);
    expect(calls).toHaveLength(1);
  });

  it("keeps the handler pending until the send and its retries are over, so a shutdown drain waits", async () => {
    setup((_request, index) => (index === 0 ? { status: 503 } : { status: 200 }));
    let done = false;
    void fire(event()).then(() => {
      done = true;
    });
    await settle();
    expect(done).toBe(false);
    await settle(1_000);
    expect(calls).toHaveLength(2);
    expect(done).toBe(true);
  });

  it("starts no retry timer for a recap that was cancelled during its request", async () => {
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => (release = resolve));
    const timers: number[] = [];
    const fake = fakeFetch(() => held);
    calls = fake.calls;
    sender = createRecapSender({
      client: createPlaneClient({ fetch: fake.fetch, timeoutMs: 10_000 }),
      currentCredential: async () => signedIn,
      setTimer: (fn, ms) => {
        timers.push(ms);
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      log: () => undefined,
    });
    const done = sender.handle(event());
    await settle();
    sender.dispose();
    release({ status: 503 });
    await done;
    expect(timers).toEqual([]);
  });

  it("does not let an older recap cancel the retry of a newer one", async () => {
    setup((request, index) => (index === 0 ? { status: 503 } : { status: 200 }));
    void fire(event({ text: "new recap", at: "2026-12-14T10:05:00.000Z" }));
    await settle();
    void fire(event({ text: "old recap", at: "2026-12-14T10:00:00.000Z" }));
    await settle(60_000);
    expect(calls.map((call) => (call.body as { recap: string }).recap)).toEqual(["new recap", "new recap"]);
  });

  it("sends nothing for a recap whose credential read ends after dispose", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = fakeFetch(() => ({ status: 503 }));
    calls = fake.calls;
    sender = createRecapSender({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => {
        await gate;
        return signedIn;
      },
      setTimer: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      log: (message) => logs.push(message),
    });
    const handling = sender.handle(event());
    sender.dispose();
    release();
    await handling;
    await settle(100_000);
    expect(calls).toHaveLength(0);
  });

  it("stops every pending retry on dispose", async () => {
    setup(() => ({ status: 503 }));
    void fire(event());
    await settle();
    sender.dispose();
    await settle(100_000);
    expect(calls).toHaveLength(1);
  });
});
