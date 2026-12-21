import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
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

const linkTool = { name: "link_plane_task" } as AgentToolDefinition;

const SLP_ATTACHED = ["claude", "codex", "omp"].flatMap((family) =>
  ["supervisor", "lead", "peer"].map((role) => `slp-${family}-${role}`),
);
const SLP_REFUSED = [
  "slp-pi-peer",
  "slp-devin-peer",
  "slp-opencode-peer",
  "slp-cursor-peer",
  "slp-antigravity-peer",
  "slp-claude",
  "slp-claude-",
  "slp-claude-owner",
  "slp-claude-lead-x",
  "xslp-claude-lead",
  "SLP-claude-lead",
  "claude-lead",
  "slp--lead",
];

function setup(current: () => Promise<CredentialFile | null> = async () => credential) {
  const log = vi.fn();
  const open = createOpenHook({ currentCredential: current, mcpUrl: (c) => `${c.origin}/mcp`, linkTool, log });
  return { ...open, log };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  agentId: "agent-1",
  provider: "claude",
  purpose: "interactive" as const,
  tools: [] as AgentToolDefinition[],
  appendSystemPrompt: undefined as string[] | undefined,
  metadata: {} as Record<string, JsonValue>,
  mcpServers: { other: { type: "http", url: "https://other.example.com" } } as Record<string, unknown>,
  ...overrides,
});

const linked = {
  host: "https://plane.example.com",
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: "wi-267",
  key: "NT-267",
  title: "Closing test",
  url: "https://plane.example.com/vtc/browse/NT-267/",
};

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

  it.each(SLP_ATTACHED)("attaches the server, link tool and one prompt line for the SLP seat %s", async (provider) => {
    const { hook, attached } = setup();
    const result = await hook({ request: request({ provider }) });
    expect(result?.mcpServers).toHaveProperty("paseo-plane");
    expect(result?.tools).toEqual([linkTool]);
    expect(result?.appendSystemPrompt).toHaveLength(1);
    expect(attached.get("agent-1")).toBe("cred-1");
  });

  it.each(SLP_REFUSED)("adds nothing for the provider id %s", async (provider) => {
    const { hook, attached } = setup();
    expect(await hook({ request: request({ provider }) })).toBeUndefined();
    expect(attached.size).toBe(0);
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

  it("adds the link tool and one prompt line next to the server, and keeps what is there", async () => {
    const { hook } = setup();
    const result = await hook({ request: request({ tools: [{ name: "other_tool" } as AgentToolDefinition], appendSystemPrompt: ["Be brief."] }) });
    expect(result?.tools).toEqual([{ name: "other_tool" }, linkTool]);
    expect(result?.appendSystemPrompt).toHaveLength(2);
    expect(result?.appendSystemPrompt?.[0]).toBe("Be brief.");
    expect(result?.appendSystemPrompt?.[1]).toContain("call link_plane_task with its key before anything else");
    expect(result?.appendSystemPrompt?.[1]).toContain("ask for a new pane");
    expect(result?.appendSystemPrompt?.[1]).toContain("the same key and the new agent_id right after you create it");
  });

  it("names the task in the prompt line when the pane is linked already", async () => {
    const { hook } = setup();
    const result = await hook({ request: request({ metadata: { plane: linked } as Record<string, JsonValue> }) });
    const line = result?.appendSystemPrompt?.[0];
    expect(line).toContain("linked to Plane task NT-267");
    expect(line).not.toContain("before anything else");
    expect(line).toContain("with NT-267 and the new agent_id");
  });

  it("gives no tool and no prompt line to an agent that gets no Plane server", async () => {
    const { hook } = setup(async () => null);
    expect(await hook({ request: request() })).toBeUndefined();
    const other = setup();
    expect(await other.hook({ request: request({ provider: "pi" }) })).toBeUndefined();
    const taken = await other.hook({ request: request({ mcpServers: { "paseo-plane": {} } }) });
    expect(taken).toBeUndefined();
  });

  it("still attaches the server, with no tool and no prompt line, on a host that sends no tools", async () => {
    const { hook } = setup();
    const { tools: _tools, ...bare } = request();
    const result = await hook({ request: bare as unknown as ReturnType<typeof request> });
    expect(result?.mcpServers).toHaveProperty("paseo-plane");
    expect(result).not.toHaveProperty("tools");
    expect(result?.appendSystemPrompt).toBeUndefined();
  });
});
