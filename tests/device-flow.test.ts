import { describe, expect, it } from "vitest";
import { createDeviceFlow } from "../server/device-flow";
import { PlaneError, createPlaneClient } from "../server/plane-client";
import { fakeFetch, type FakeReply, type FakeRequest } from "./fake-fetch";

const API = "http://localhost:8000";
const startReply = {
  device_code: "dev-code",
  user_code: "ABCD-EFGH",
  verification_uri: "http://localhost:3000/device",
  verification_uri_complete: "http://localhost:3000/device?code=ABCD-EFGH",
  interval: 5,
  expires_in: 600,
};

function flowWith(handler: (request: FakeRequest) => FakeReply) {
  const fake = fakeFetch(handler);
  return { flow: createDeviceFlow(createPlaneClient({ fetch: fake.fetch })), fake };
}

describe("device flow start", () => {
  it("posts the client name and takes the web origin from the verification page", async () => {
    const { flow, fake } = flowWith(() => ({ status: 200, body: startReply }));
    const grant = await flow.start(API);
    expect(fake.calls[0]).toMatchObject({ url: `${API}/auth/device/start/`, method: "POST", body: { client_name: "Paseo" } });
    expect(grant).toMatchObject({
      deviceCode: "dev-code",
      userCode: "ABCD-EFGH",
      verificationUri: "http://localhost:3000/device?code=ABCD-EFGH",
      webOrigin: "http://localhost:3000",
      intervalS: 5,
      expiresInS: 600,
    });
  });

  it("stops on a verification page that is not http or https", async () => {
    const { flow } = flowWith(() => ({ status: 200, body: { ...startReply, verification_uri_complete: "javascript:alert(1)" } }));
    await expect(flow.start(API)).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("rejects a reply that misses a field and a non-200 status", async () => {
    const missing = flowWith(() => ({ status: 200, body: { device_code: "x" } }));
    await expect(missing.flow.start(API)).rejects.toMatchObject({ kind: "bad_response" });
    const down = flowWith(() => ({ status: 503, body: {} }));
    await expect(down.flow.start(API)).rejects.toBeInstanceOf(PlaneError);
  });

  it("fails on a redirect and never follows it", async () => {
    const { flow, fake } = flowWith(() => ({ status: 302, headers: { location: "https://elsewhere.example" } }));
    await expect(flow.start(API)).rejects.toMatchObject({ kind: "redirect" });
    expect(fake.calls).toHaveLength(1);
  });

  it("asks fetch to leave redirects to the client", async () => {
    const { flow, fake } = flowWith(() => ({ status: 200, body: startReply }));
    await flow.start(API);
    expect(fake.mock.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });
});

describe("device flow poll", () => {
  const poll = (reply: FakeReply) => flowWith(() => reply).flow.pollOnce(API, "dev-code");

  it("reads the pending, slow_down and terminal answers", async () => {
    expect(await poll({ status: 400, body: { error: "authorization_pending" } })).toEqual({ kind: "pending" });
    expect(await poll({ status: 400, body: { error: "slow_down" } })).toEqual({ kind: "slow_down" });
    expect(await poll({ status: 400, body: { error: "access_denied" } })).toEqual({ kind: "terminal", reason: "denied" });
    expect(await poll({ status: 400, body: { error: "expired_token" } })).toEqual({ kind: "terminal", reason: "expired" });
    expect(await poll({ status: 400, body: { error: "invalid_grant" } })).toEqual({ kind: "terminal", reason: "invalid" });
    expect(await poll({ status: 400, body: "not json" })).toEqual({ kind: "terminal", reason: "invalid" });
  });

  it("returns the token and the display name, falling back to the email", async () => {
    const approved = {
      status: "approved",
      access_token: "plane_api_secret",
      token_type: "api_key",
      expires_at: null,
    };
    expect(await poll({ status: 200, body: { ...approved, user: { id: "1", email: "a@b.c", display_name: "Kevin Le" } } })).toEqual({
      kind: "approved",
      token: "plane_api_secret",
      userName: "Kevin Le",
    });
    expect(await poll({ status: 200, body: { ...approved, user: { id: "1", email: "a@b.c", display_name: "" } } })).toMatchObject({
      userName: "a@b.c",
    });
  });

  it("keeps polling after a network failure, a 429 or a 5xx", async () => {
    expect(await poll(new TypeError("fetch failed"))).toEqual({ kind: "retry" });
    expect(await poll({ status: 429 })).toEqual({ kind: "retry" });
    expect(await poll({ status: 502 })).toEqual({ kind: "retry" });
  });

  it("treats a 200 that is not an approval as a bad response", async () => {
    await expect(poll({ status: 200, body: { status: "approved" } })).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("sends the device code and no key", async () => {
    const { flow, fake } = flowWith(() => ({ status: 400, body: { error: "authorization_pending" } }));
    await flow.pollOnce(API, "dev-code");
    expect(fake.calls[0]?.body).toEqual({ device_code: "dev-code" });
    expect(fake.calls[0]?.headers["x-api-key"]).toBeUndefined();
  });
});

describe("device flow revoke", () => {
  it("sends the key to the origin it is given", async () => {
    const { flow, fake } = flowWith(() => ({ status: 204 }));
    expect(await flow.revoke("https://plane.example.com", "tok")).toBe(true);
    expect(fake.calls[0]).toMatchObject({ url: "https://plane.example.com/auth/device/revoke/", method: "POST" });
    expect(fake.calls[0]?.headers["x-api-key"]).toBe("tok");
  });

  it("counts a 401 as revoked and reports a failure as false", async () => {
    expect(await flowWith(() => ({ status: 401 })).flow.revoke(API, "tok")).toBe(true);
    expect(await flowWith(() => ({ status: 500 })).flow.revoke(API, "tok")).toBe(false);
    expect(await flowWith(() => new TypeError("down")).flow.revoke(API, "tok")).toBe(false);
  });
});

describe("plane client errors", () => {
  it("never carries the cause, so a token in a header cannot leak through an error", async () => {
    const secret = "plane_api_secret_token";
    const client = createPlaneClient({
      fetch: (async () => {
        throw new TypeError(`failed to fetch http://x/?key=${secret}`);
      }) as unknown as typeof fetch,
    });
    const error = await client.request({ url: "http://x", method: "GET", headers: { "X-Api-Key": secret } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlaneError);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(String((error as Error).message)).not.toContain(secret);
    expect((error as Error).cause).toBeUndefined();
  });

  it("times out", async () => {
    const client = createPlaneClient({
      timeoutMs: 20,
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as unknown as typeof fetch,
    });
    await expect(client.request({ url: "http://x", method: "GET" })).rejects.toMatchObject({ kind: "timeout" });
  });

  it("reports a 401 for a credential even when its body never arrives", async () => {
    const response = {
      status: 401,
      headers: new Headers(),
      text: async () => {
        throw new Error("connection closed");
      },
    };
    const unauthorized: string[] = [];
    const client = createPlaneClient({
      fetch: (async () => response) as unknown as typeof fetch,
      onUnauthorized: (id) => unauthorized.push(id),
    });
    await expect(client.request({ url: "http://x", method: "GET", credentialId: "cred-1" })).rejects.toMatchObject({
      kind: "network",
    });
    expect(unauthorized).toEqual(["cred-1"]);
  });
});
