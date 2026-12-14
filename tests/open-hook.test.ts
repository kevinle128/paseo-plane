import { describe, expect, it, vi } from "vitest";
import { createOpenHook } from "../server/open-hook";
import type { CredentialFile } from "../server/store";

const TOKEN = "plane_api_secret_token";
const credential: CredentialFile = {
  id: "cred-1",
  origin: "https://plane.example.com",
  webOrigin: "https://plane.example.com",
  token: TOKEN,
  userName: "Kevin",
  createdAt: "2026-12-14T00:00:00.000Z",
};

function setup(current: () => Promise<CredentialFile | null> = async () => credential) {
  const log = vi.fn();
  const open = createOpenHook({ currentCredential: current, mcpUrl: (c) => `${c.origin}/mcp`, log });
  return { ...open, log };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  agentId: "agent-1",
  provider: "claude",
  purpose: "interactive" as const,
  mcpServers: { other: { type: "http", url: "https://other.example.com" } } as Record<string, unknown>,
  ...overrides,
});

describe("open hook", () => {
  it("adds the Plane server for a listed provider and remembers the agent", async () => {
    const { hook, attached } = setup();
    const result = await hook({ request: request() });
    expect(result?.mcpServers).toEqual({
      other: { type: "http", url: "https://other.example.com" },
      "paseo-plane": { type: "http", url: "https://plane.example.com/mcp", headers: { "X-Api-Key": TOKEN } },
    });
    expect(attached.get("agent-1")).toBe("cred-1");
  });

  it("forgets every agent on clear", async () => {
    const { hook, attached, clear } = setup();
    await hook({ request: request() });
    await hook({ request: request({ agentId: "agent-2" }) });
    clear();
    expect(attached.size).toBe(0);
  });

  it.each(["claude", "codex", "omp"])("attaches for %s", async (provider) => {
    const { hook } = setup();
    expect(await hook({ request: request({ provider }) })).toBeDefined();
  });

  it("adds nothing for a provider that is not listed", async () => {
    const { hook, attached } = setup();
    expect(await hook({ request: request({ provider: "pi" }) })).toBeUndefined();
    expect(attached.size).toBe(0);
  });

  it("adds nothing when the open only reads history", async () => {
    const { hook, attached } = setup();
    expect(await hook({ request: request({ purpose: "history" }) })).toBeUndefined();
    expect(attached.size).toBe(0);
  });

  it("keeps the record of a live agent when its history is read", async () => {
    const { hook, attached } = setup();
    await hook({ request: request() });
    expect(await hook({ request: request({ purpose: "history" }) })).toBeUndefined();
    expect(attached.get("agent-1")).toBe("cred-1");
  });

  it("adds nothing without a credential for the current Plane URL", async () => {
    const { hook, attached } = setup(async () => null);
    expect(await hook({ request: request() })).toBeUndefined();
    expect(attached.size).toBe(0);
  });

  it("keeps an existing entry of the same name, logs one line and does not claim the agent", async () => {
    const { hook, attached, log } = setup();
    const existing = { type: "http", url: "https://mine.example.com" };
    const result = await hook({ request: request({ mcpServers: { "paseo-plane": existing } }) });
    expect(result).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(attached.has("agent-1")).toBe(false);
  });

  it("forgets an agent that opens again without the server", async () => {
    let signedIn = true;
    const { hook, attached } = setup(async () => (signedIn ? credential : null));
    await hook({ request: request() });
    expect(attached.has("agent-1")).toBe(true);
    signedIn = false;
    await hook({ request: request() });
    expect(attached.has("agent-1")).toBe(false);
  });

  it("never throws and never logs the token when the reader fails", async () => {
    const { hook, attached, log } = setup(async () => {
      throw new Error(`read failed ${TOKEN}`);
    });
    expect(await hook({ request: request() })).toBeUndefined();
    expect(attached.size).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("changes nothing but the server map", async () => {
    const { hook } = setup();
    const input = request({ appendSystemPrompt: undefined });
    const result = await hook({ request: input });
    expect(result).toMatchObject({ agentId: "agent-1", provider: "claude", purpose: "interactive" });
    expect(Object.keys(result ?? {}).sort()).toEqual(Object.keys(input).sort());
  });
});
