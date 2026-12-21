import { describe, expect, it, vi } from "vitest";
import { SkillError, fetchSkill } from "../server/mcp-client";
import { createPlaneClient } from "../server/plane-client";
import { createSkills } from "../server/skills";
import type { CredentialFile } from "../server/store";
import {
  NO_PLANE_TOOLS_TEXT,
  PLANE_UNREACHABLE_TEXT,
  SIGN_IN_REQUIRED_TEXT,
  SKILL_UNAVAILABLE_TEXT,
} from "../shared/messages";
import { fakeFetch, type FakeReply, type FakeRequest } from "./fake-fetch";

const TOKEN = "plane_api_secret_token";
const URL_ = "http://localhost:8001/mcp";
const SKILL = "# New Plane task\n\nSteps...";

const initReply: FakeReply = { status: 200, body: { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } } };
const toolReply = (result: unknown): FakeReply => ({ status: 200, body: { jsonrpc: "2.0", id: 2, result } });
// The shape Plane sends: text content, the same text as structured content, and an explicit isError.
const okTool = toolReply({ content: [{ type: "text", text: SKILL }], structuredContent: { result: SKILL }, isError: false });

/** Answers initialize, the notification and tools/call in order. */
function mcp(init: FakeReply = initReply, tool: FakeReply = okTool, notify: FakeReply = { status: 202 }) {
  return fakeFetch((request: FakeRequest) => {
    const method = (request.body as { method?: string } | undefined)?.method;
    if (method === "initialize") return init;
    if (method === "notifications/initialized") return notify;
    return tool;
  });
}

function run(fake: ReturnType<typeof fakeFetch>, onUnauthorized?: (id: string) => void) {
  const log = vi.fn();
  const client = createPlaneClient({ fetch: fake.fetch, onUnauthorized });
  const promise = fetchSkill({
    client,
    url: URL_,
    token: TOKEN,
    credentialId: "cred-1",
    name: "new-plane-task",
    version: "0.1.0",
    log,
  });
  return { promise, log };
}

describe("fetchSkill", () => {
  it("sends initialize, the initialized notification and tools/call with the exact bodies", async () => {
    const fake = mcp();
    const { promise } = run(fake);
    expect(await promise).toBe(SKILL);
    expect(fake.calls.map((call) => call.body)).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "paseo-plane", version: "0.1.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_skill", arguments: { name: "new-plane-task" } } },
    ]);
    for (const call of fake.calls) {
      expect(call.url).toBe(URL_);
      expect(call.method).toBe("POST");
      expect(call.headers["content-type"]).toBe("application/json");
      expect(call.headers.accept).toBe("application/json, text/event-stream");
      expect(call.headers["x-api-key"]).toBe(TOKEN);
    }
    expect(fake.mock.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("sends the negotiated protocol version on every request after initialize", async () => {
    const fake = mcp({ status: 200, body: { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26" } } });
    const { promise } = run(fake);
    expect(await promise).toBe(SKILL);
    expect(fake.calls.map((call) => call.headers["mcp-protocol-version"])).toEqual([undefined, "2025-03-26", "2025-03-26"]);
  });

  it("stops when initialize names no protocol version", async () => {
    const fake = mcp({ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } });
    await expect(run(fake).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    expect(fake.calls).toHaveLength(1);
  });

  it("stops before any follow-up request when initialize names a version this client does not support", async () => {
    for (const protocolVersion of ["2099-01-01", "2025-06-18\r\nX-Injected: 1"]) {
      const fake = mcp({ status: 200, body: { jsonrpc: "2.0", id: 1, result: { protocolVersion } } });
      await expect(run(fake).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
      expect(fake.calls).toHaveLength(1);
    }
  });

  it("maps a 401 to the sign-in text and reports the credential id", async () => {
    const onUnauthorized = vi.fn();
    const { promise } = run(mcp({ status: 401, body: { error: "invalid_api_key" } }), onUnauthorized);
    await expect(promise).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(onUnauthorized).toHaveBeenCalledWith("cred-1");
  });

  it("maps 503 and a network failure to the unreachable text", async () => {
    await expect(run(mcp({ status: 503 })).promise).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
    await expect(run(mcp(new TypeError("down") as unknown as FakeReply)).promise).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
  });

  it("maps a JSON-RPC error to the unavailable text and logs the code only", async () => {
    const { promise, log } = run(mcp(initReply, { status: 200, body: { jsonrpc: "2.0", id: 2, error: { code: -32602, message: `bad ${TOKEN}` } } }));
    await expect(promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("-32602"));
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("maps a tool error to the unavailable text and logs a fixed line, never the body", async () => {
    const { promise, log } = run(mcp(initReply, toolReply({ isError: true, content: [{ type: "text", text: `unknown skill ${TOKEN}` }] })));
    await expect(promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("never logs a secret that a remote error body echoes", async () => {
    const bodies: FakeReply[] = [
      { status: 400, body: { error: `bad key ${TOKEN}` } },
      { status: 500, body: `echo ${TOKEN}` },
      { status: 200, body: { jsonrpc: "2.0", id: 2, error: { code: -32602, message: `bad ${TOKEN}` } } },
      toolReply({ isError: true, content: [{ type: "text", text: TOKEN }] }),
    ];
    for (const reply of bodies) {
      const { promise, log } = run(mcp(initReply, reply));
      await expect(promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
      expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
    }
  });

  it("ignores a reply that is not JSON-RPC 2.0 or answers another request", async () => {
    const other = { content: [{ type: "text", text: "wrong text" }] };
    await expect(run(mcp(initReply, { status: 200, body: { jsonrpc: "2.0", id: 7, result: other } })).promise).rejects.toThrow(
      SKILL_UNAVAILABLE_TEXT,
    );
    await expect(run(mcp(initReply, { status: 200, body: { id: 2, result: other } })).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    await expect(run(mcp({ status: 200, body: { jsonrpc: "2.0", id: 2, result: {} } })).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    const sse: FakeReply = {
      status: 200,
      body: `data: ${JSON.stringify({ jsonrpc: "2.0", id: 9, result: other })}\n\n`,
      headers: { "content-type": "text/event-stream" },
    };
    await expect(run(mcp(initReply, sse)).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
  });

  it("maps empty content and a result without text to the unavailable text", async () => {
    await expect(run(mcp(initReply, toolReply({ content: [] }))).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    await expect(run(mcp(initReply, toolReply({ content: [{ type: "image" }] }))).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    await expect(run(mcp(initReply, toolReply({ content: [{ type: "text", text: "" }] }))).promise).rejects.toThrow(
      SKILL_UNAVAILABLE_TEXT,
    );
  });

  it("takes the first text item", async () => {
    const tool = toolReply({ content: [{ type: "image" }, { type: "text", text: "first" }, { type: "text", text: "second" }] });
    expect(await run(mcp(initReply, tool)).promise).toBe("first");
  });

  it("reads an event-stream reply", async () => {
    const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: SKILL }] } })}\n\n`;
    const tool: FakeReply = { status: 200, body, headers: { "content-type": "text/event-stream" } };
    expect(await run(mcp(initReply, tool)).promise).toBe(SKILL);
  });

  it("fails on a redirect", async () => {
    await expect(run(mcp({ status: 302, headers: { location: "https://elsewhere.example" } })).promise).rejects.toThrow(
      PLANE_UNREACHABLE_TEXT,
    );
  });

  it("fails when initialize answers an error or something that is not JSON-RPC", async () => {
    await expect(run(mcp({ status: 200, body: { jsonrpc: "2.0", id: 1, error: { code: -32000 } } })).promise).rejects.toThrow(
      SKILL_UNAVAILABLE_TEXT,
    );
    await expect(run(mcp({ status: 200, body: "<html>" })).promise).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
  });

  it("fails with a fixed error type", async () => {
    await expect(run(mcp({ status: 400 })).promise).rejects.toBeInstanceOf(SkillError);
  });
});

describe("skills.get preconditions", () => {
  const credential: CredentialFile = {
    id: "cred-1",
    origin: "http://localhost:8000",
    webOrigin: "http://localhost:3000",
    token: TOKEN,
    userName: "Kevin",
    createdAt: "2026-12-14T00:00:00.000Z",
  };

  function skills(options: { credential?: CredentialFile | null; attached?: string[]; attachedWith?: string } = {}) {
    const fake = mcp();
    const get = createSkills({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => (options.credential === undefined ? credential : options.credential),
      mcpUrl: () => URL_,
      attached: new Map((options.attached ?? ["agent-1"]).map((id) => [id, options.attachedWith ?? "cred-1"])),
      version: "0.1.0",
      log: () => undefined,
    });
    return { get, fake };
  }

  it("returns the skill text for an attached agent", async () => {
    const { get } = skills();
    expect(await get({ name: "new-plane-task", agentId: "agent-1", provider: "claude" })).toEqual({ text: SKILL });
  });

  it("asks to sign in first and makes no request", async () => {
    const { get, fake } = skills({ credential: null });
    await expect(get({ name: "new-plane-task", agentId: "agent-1", provider: "claude" })).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses a pane that was opened without the Plane tools", async () => {
    const { get, fake } = skills({ attached: [] });
    await expect(get({ name: "new-plane-task", agentId: "agent-9", provider: "claude" })).rejects.toThrow(NO_PLANE_TOOLS_TEXT);
    expect(fake.calls).toHaveLength(0);
  });

  it("asks to reopen a pane that holds the key of an earlier sign-in", async () => {
    const { get, fake } = skills({ attachedWith: "cred-0" });
    await expect(get({ name: "new-plane-task", agentId: "agent-1", provider: "claude" })).rejects.toThrow(NO_PLANE_TOOLS_TEXT);
    expect(fake.calls).toHaveLength(0);
  });

  it("returns the module skill text too", async () => {
    const { get } = skills();
    expect(await get({ name: "new-plane-module", agentId: "agent-1", provider: "claude" })).toEqual({ text: SKILL });
  });

  it("requests only the supported skills", async () => {
    const { get, fake } = skills();
    await expect(get({ name: `other-${TOKEN}`, agentId: "agent-1", provider: "claude" })).rejects.toThrow(SKILL_UNAVAILABLE_TEXT);
    expect(fake.calls).toHaveLength(0);
  });

  it("allows a draft pane with a listed provider and refuses any other", async () => {
    const { get } = skills({ attached: [] });
    expect(await get({ name: "new-plane-task", agentId: null, provider: "codex" })).toEqual({ text: SKILL });
    await expect(get({ name: "new-plane-task", agentId: null, provider: "pi" })).rejects.toThrow(NO_PLANE_TOOLS_TEXT);
    await expect(get({ name: "new-plane-task", agentId: null, provider: null })).rejects.toThrow(NO_PLANE_TOOLS_TEXT);
  });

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

  describe.each(["new-plane-task", "new-plane-module"])("draft pane skill %s", (name) => {
    it.each(SLP_ATTACHED)("is given to the SLP seat %s", async (provider) => {
      const { get } = skills({ attached: [] });
      expect(await get({ name, agentId: null, provider })).toEqual({ text: SKILL });
    });

    it.each(SLP_REFUSED)("is refused for the provider id %s", async (provider) => {
      const { get } = skills({ attached: [] });
      await expect(get({ name, agentId: null, provider })).rejects.toThrow(NO_PLANE_TOOLS_TEXT);
    });
  });
});
