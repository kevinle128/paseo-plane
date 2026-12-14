import { describe, expect, it, vi } from "vitest";
import { commandMessage, createNewModuleCommand, createNewTaskCommand } from "../client/new-task-command";

interface CommandShape {
  name: string;
  context: string;
  argumentHint: string;
  onSubmit(context: unknown): Promise<void>;
  draft?: { onSubmit(context: unknown): Promise<{ text: string; attachments?: { title: string; text: string }[] } | void> };
}

function setup(options: { withDraft?: boolean; rpc?: (contract: unknown, input: unknown) => Promise<unknown> } = {}) {
  const rpc = vi.fn(options.rpc ?? (async () => ({ text: "SKILL TEXT" })));
  const command = createNewTaskCommand({
    withDraft: options.withDraft ?? true,
    client: { rpc: rpc as never },
  }) as unknown as CommandShape;
  const send = vi.fn(async () => undefined);
  const paseo = { agents: { ref: vi.fn(() => ({ send })) } };
  const context = (args: string) => ({ agent: { id: "agent-1", provider: "claude" }, args, rpc, paseo });
  return { command, rpc, send, paseo, context };
}

describe("/new-plane-task", () => {
  it("describes itself for the command list", () => {
    const { command } = setup();
    expect(command).toMatchObject({ name: "new-plane-task", context: "agent", argumentHint: "what the task is about" });
  });

  it("reads the skill for the pane and sends the message with one text attachment", async () => {
    const { command, rpc, send, paseo, context } = setup();
    await command.onSubmit(context("add a retry to the sync job"));
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "skills.get" }), {
      name: "new-plane-task",
      agentId: "agent-1",
      provider: "claude",
    });
    expect(paseo.agents.ref).toHaveBeenCalledWith("agent-1");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("/new-plane-task add a retry to the sync job", {
      attachments: [{ type: "text", mimeType: "text/plain", title: "new-plane-task skill", text: "SKILL TEXT" }],
    });
  });

  it("sends nothing and lets the error reach the host when the skill cannot be read", async () => {
    const { command, send, context } = setup({
      rpc: async () => {
        throw new Error("Sign in to Plane to attach tasks.");
      },
    });
    await expect(command.onSubmit(context("x"))).rejects.toThrow("Sign in to Plane");
    expect(send).not.toHaveBeenCalled();
  });

  it("returns the first message and its attachment for a pane with no agent", async () => {
    const { command, rpc } = setup();
    const result = await command.draft?.onSubmit({
      workspaceId: "w1",
      args: "fix login",
      composer: { agent: { provider: "codex" } },
    });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "skills.get" }), {
      name: "new-plane-task",
      agentId: null,
      provider: "codex",
    });
    expect(result).toEqual({
      text: "/new-plane-task fix login",
      attachments: [{ title: "new-plane-task skill", text: "SKILL TEXT" }],
    });
  });

  it("returns nothing to send when the draft skill cannot be read", async () => {
    const { command } = setup({
      rpc: async () => {
        throw new Error("This pane has no Plane tools.");
      },
    });
    await expect(command.draft?.onSubmit({ workspaceId: "w1", args: "x", composer: { agent: { provider: "pi" } } })).rejects.toThrow(
      "no Plane tools",
    );
  });

  it("has no draft member when the app lacks the capability", () => {
    const { command } = setup({ withDraft: false });
    expect(command.draft).toBeUndefined();
  });

  it("builds the message in one place and trims an empty argument", () => {
    expect(commandMessage("do it")).toBe("/new-plane-task do it");
    expect(commandMessage("")).toBe("/new-plane-task");
  });
});

describe("/new-plane-module", () => {
  function moduleSetup() {
    const rpc = vi.fn(async () => ({ text: "MODULE SKILL" }));
    const command = createNewModuleCommand({ withDraft: true, client: { rpc: rpc as never } }) as unknown as CommandShape;
    const send = vi.fn(async () => undefined);
    const paseo = { agents: { ref: vi.fn(() => ({ send })) } };
    return { command, rpc, send, paseo };
  }

  it("reads the module skill and sends it with the message", async () => {
    const { command, rpc, send, paseo } = moduleSetup();
    expect(command).toMatchObject({ name: "new-plane-module", context: "agent" });
    await command.onSubmit({ agent: { id: "agent-1", provider: "claude" }, args: "software factory", rpc, paseo });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "skills.get" }), {
      name: "new-plane-module",
      agentId: "agent-1",
      provider: "claude",
    });
    expect(send).toHaveBeenCalledWith("/new-plane-module software factory", {
      attachments: [{ type: "text", mimeType: "text/plain", title: "new-plane-module skill", text: "MODULE SKILL" }],
    });
  });

  it("returns the first message and its attachment for a pane with no agent", async () => {
    const { command } = moduleSetup();
    const result = await command.draft?.onSubmit({ workspaceId: "w1", args: "", composer: { agent: { provider: "codex" } } });
    expect(result).toEqual({ text: "/new-plane-module", attachments: [{ title: "new-plane-module skill", text: "MODULE SKILL" }] });
  });
});
