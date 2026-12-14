import { describe, expect, it, vi } from "vitest";
import { badgeTone, shortLink, startTaskPills } from "../client/task-pill-manager";

const plane = (n: number) => ({
  host: "http://localhost:8000",
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: `wi-${n}`,
  key: `NT-${n}`,
  title: `Task ${n}`,
  url: `http://localhost:3000/vtc/browse/NT-${n}/`,
});

const agent = (id: string, metadata: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id,
  workspaceId: "w1",
  metadata,
  ...extra,
});

function setup(entries: ReturnType<typeof agent>[] = []) {
  let handler: (update: unknown) => void = () => undefined;
  const unsubscribe = vi.fn();
  const release = vi.fn(async () => undefined);
  const registrations: { remove: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> }[] = [];
  const addComposerPill = vi.fn(() => {
    const registration = { remove: vi.fn(), update: vi.fn() };
    registrations.push(registration);
    return registration;
  });
  const client = {
    addComposerPill,
    paseo: {
      agents: {
        subscribe: (next: (update: unknown) => void) => {
          handler = next;
          return unsubscribe;
        },
        list: vi.fn(async () => ({ entries: entries.map((a) => ({ agent: a })), subscription: { release } })),
      },
    },
  };
  const popover = () => function Popover() { return null; };
  const stop = startTaskPills(client as never, popover as never);
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { addComposerPill, registrations, send: (update: unknown) => handler(update), stop, unsubscribe, release, flush, client };
}

describe("task pill", () => {
  it("adds a pill with the key, the title tooltip and a popover for a linked agent", async () => {
    const { addComposerPill, flush } = setup([agent("a1", { plane: plane(42) })]);
    await flush();
    expect(addComposerPill).toHaveBeenCalledTimes(1);
    expect(addComposerPill).toHaveBeenCalledWith({
      id: "plane-task",
      workspaceId: "w1",
      agentId: "a1",
      button: {
        title: "Plane task NT-42: Task 42",
        label: "NT-42",
        icon: "Plane",
        behavior: { kind: "popover", Content: expect.any(Function) },
      },
    });
  });

  it("adds nothing for an agent without a valid link or without a workspace", async () => {
    const { addComposerPill, flush } = setup([
      agent("a1"),
      agent("a2", { plane: { key: "NT-1" } }),
      { id: "a3", metadata: { plane: plane(3) } } as never,
    ]);
    await flush();
    expect(addComposerPill).not.toHaveBeenCalled();
  });

  it("adds the pill when an update links an agent, and does not add it twice for the same task", async () => {
    const { addComposerPill, send, flush } = setup();
    await flush();
    send({ kind: "upsert", agent: agent("a1", { plane: plane(42) }) });
    send({ kind: "upsert", agent: agent("a1", { plane: plane(42) }) });
    expect(addComposerPill).toHaveBeenCalledTimes(1);
  });

  it("removes the pill when the agent is removed, archived or loses the link", async () => {
    const { registrations, send, flush } = setup([
      agent("a1", { plane: plane(1) }),
      agent("a2", { plane: plane(2) }),
      agent("a3", { plane: plane(3) }),
    ]);
    await flush();
    send({ kind: "remove", agentId: "a1" });
    send({ kind: "upsert", agent: agent("a2", { plane: plane(2) }, { archivedAt: "2026-12-14T00:00:00Z" }) });
    send({ kind: "upsert", agent: agent("a3", {}) });
    expect(registrations.map((r) => r.remove.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("removes every pill and stops listening on cleanup", async () => {
    const { registrations, stop, unsubscribe, release, send, addComposerPill, flush } = setup([agent("a1", { plane: plane(1) })]);
    await flush();
    stop();
    expect(registrations[0]?.remove).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    send({ kind: "upsert", agent: agent("a9", { plane: plane(9) }) });
    expect(addComposerPill).toHaveBeenCalledTimes(1);
  });

  it("releases the subscription when the list answers after cleanup", async () => {
    const { stop, release, addComposerPill, flush } = setup([agent("a1", { plane: plane(1) })]);
    stop();
    await flush();
    expect(release).toHaveBeenCalledTimes(1);
    expect(addComposerPill).not.toHaveBeenCalled();
  });

  it("logs and goes on when a pill cannot be added", async () => {
    const log = vi.fn();
    const base = setup();
    base.client.addComposerPill.mockImplementationOnce(() => {
      throw new Error("refused");
    });
    base.stop();
    const stop = startTaskPills(base.client as never, (() => () => null) as never, log);
    base.send({ kind: "upsert", agent: agent("a1", { plane: plane(1) }) });
    expect(log).toHaveBeenCalledWith("task pill could not be added");
    stop();
  });

  it("updates the pill in place when the task details change and keeps it when nothing changed", async () => {
    const { addComposerPill, registrations, send, flush } = setup([agent("a1", { plane: plane(1) })]);
    await flush();
    send({ kind: "upsert", agent: agent("a1", { plane: plane(1) }) });
    expect(registrations[0]?.update).not.toHaveBeenCalled();
    send({ kind: "upsert", agent: agent("a1", { plane: { ...plane(1), title: "Renamed" } }) });
    expect(registrations[0]?.update).toHaveBeenCalledTimes(1);
    expect(registrations[0]?.update).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Plane task NT-1: Renamed", label: "NT-1" }),
    );
    expect(addComposerPill).toHaveBeenCalledTimes(1);
  });

  it("registers a new pill when the workspace of the agent changes", async () => {
    const { addComposerPill, registrations, send, flush } = setup([agent("a1", { plane: plane(1) })]);
    await flush();
    send({ kind: "upsert", agent: { ...agent("a1", { plane: plane(1) }), workspaceId: "w2" } });
    expect(registrations[0]?.remove).toHaveBeenCalledTimes(1);
    expect(addComposerPill).toHaveBeenCalledTimes(2);
    expect(addComposerPill).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: "w2" }));
  });

  it("picks the badge tone from the state group", () => {
    expect(badgeTone("started")).toBe("info");
    expect(badgeTone("completed")).toBe("success");
    expect(badgeTone("backlog")).toBe("muted");
  });

  it("shows the link without its scheme", () => {
    expect(shortLink("https://plane.example.com/vtc/browse/NT-42/")).toBe("plane.example.com/vtc/browse/NT-42/");
  });
});
