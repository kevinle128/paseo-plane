import { PluginAttachmentPaneSearchInputSchema } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { createTaskSource } from "../client/task-source";

const planeFor = (n: number) => ({
  host: "http://localhost:8000",
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: `wi-${n}`,
  key: `NT-${n}`,
  title: `Task ${n}`,
  url: `http://localhost:3000/vtc/browse/NT-${n}/`,
});
const LINKED = (n: number) => `This pane is linked to NT-${n}. Open a new pane for another task`;

interface PaneId {
  workspaceId: string | null;
  agentId: string | null;
  draftId: string | null;
}
const running = (agentId: string): PaneId => ({ workspaceId: "w1", agentId, draftId: null });
const draft = (draftId: string): PaneId => ({ workspaceId: "w1", agentId: null, draftId });

/**
 * A fake host. Each pane keeps its metadata; `paneMetadata` reads it now; a composer copy is a snapshot taken
 * when the pick is made. Nothing here knows about focus, so a pick cannot depend on it.
 */
function setup(link: (workItemId: string) => Promise<unknown> = async (id) => planeFor(Number(id.slice(3)))) {
  const panes = new Map<string, { metadata: Record<string, unknown> }>();
  const keyOf = (pane: { agentId: string | null; draftId: string | null }) => pane.agentId ?? `draft:${pane.draftId}`;
  const stateOf = (pane: { agentId: string | null; draftId: string | null }) => {
    const key = keyOf(pane);
    const state = panes.get(key) ?? { metadata: {} };
    panes.set(key, state);
    return state;
  };
  const rpc = vi.fn(async (_contract: unknown, input: { workItemId: string }) => link(input.workItemId));
  const paneMetadata = vi.fn((pane: { agentId: string | null; draftId: string | null }) => stateOf(pane).metadata);
  const source = createTaskSource({ rpc: rpc as never, paneMetadata: paneMetadata as never });

  function pick(pane: PaneId, n: number) {
    const state = stateOf(pane);
    const wrapper = {
      agent: { metadata: { ...state.metadata } },
      setMetadata: vi.fn(async (patch: Record<string, unknown>) => {
        state.metadata = { ...state.metadata, ...patch };
      }),
    };
    const promise = source.onSelect?.({ item: { id: `wi-${n}` } as never, composer: wrapper as never, pane: pane as never });
    return { promise, wrapper };
  }
  return { source, rpc, panes, pick, paneMetadata, stateOf };
}

const gated = () => {
  let release: (value?: unknown) => void = () => undefined;
  const gate = new Promise((resolve) => (release = resolve));
  return { gate, release: () => release() };
};

/** A host that acknowledges `setMetadata` first and publishes the metadata `paneMetadata` reads only on `flush`. */
function slowHost() {
  const published = new Map<string, Record<string, unknown>>();
  const waiting: (() => void)[] = [];
  const paneMetadata = (pane: { agentId: string | null; draftId: string | null }) => published.get(pane.agentId ?? `draft:${pane.draftId}`) ?? {};
  let clock = 0;
  const rpc = vi.fn(async (_contract: unknown, input: { workItemId: string }) => planeFor(Number(input.workItemId.slice(3))));
  const source = createTaskSource({ rpc: rpc as never, paneMetadata: paneMetadata as never }, () => clock);
  const pick = (pane: PaneId, n: number) => {
    const wrapper = {
      agent: { metadata: {} },
      setMetadata: vi.fn(async (patch: Record<string, unknown>) => {
        waiting.push(() => published.set(pane.agentId ?? `draft:${pane.draftId}`, patch));
      }),
    };
    return { promise: source.onSelect?.({ item: { id: `wi-${n}` } as never, composer: wrapper as never, pane: pane as never }), wrapper };
  };
  return { pick, flush: () => waiting.splice(0).forEach((publish) => publish()), published, advance: (ms: number) => (clock += ms), rpc };
}

describe("a host that acknowledges the write before it publishes the metadata", () => {
  it("still refuses the second queued pick and keeps the first link", async () => {
    const host = slowHost();
    const one = host.pick(running("a1"), 1);
    const two = host.pick(running("a1"), 2);
    await one.promise;
    await expect(two.promise).rejects.toThrow(LINKED(1));
    expect(two.wrapper.setMetadata).not.toHaveBeenCalled();
    host.flush();
    expect(host.published.get("a1")).toEqual({ plane: planeFor(1) });
  });

  it("hands over to the host once it shows a task, even a different one", async () => {
    const host = slowHost();
    await host.pick(running("a1"), 1).promise;
    host.published.set("a1", { plane: planeFor(9) });
    await expect(host.pick(running("a1"), 3).promise).rejects.toThrow(LINKED(9));
  });

  it("forgets a link the host never shows after a while", async () => {
    const host = slowHost();
    await host.pick(running("a1"), 1).promise;
    host.advance(31_000);
    await host.pick(running("a1"), 2).promise;
    expect(host.rpc).toHaveBeenCalledTimes(2);
  });

  it("keeps panes apart", async () => {
    const host = slowHost();
    await host.pick(running("a1"), 1).promise;
    await host.pick(running("a2"), 2).promise;
    expect(host.rpc).toHaveBeenCalledTimes(2);
  });
});

describe("task source", () => {
  it("describes the picker of mockup screen 1", () => {
    const { source } = setup();
    expect(source).toMatchObject({
      id: "plane-task",
      title: "Plane task",
      icon: "Plane",
      pickerTitle: "Plane task",
      searchPlaceholder: "Search Plane tasks...",
      wantsPaneContext: true,
    });
    expect(source.search).toMatchObject({ name: "tasks.search" });
  });

  it("takes the pane context the host sends, in every key", () => {
    expect(PluginAttachmentPaneSearchInputSchema.safeParse({ query: "x", workspaceId: "w", agentId: null, cwd: "/repo" }).success).toBe(true);
  });

  it("links the picked task and writes metadata.plane exactly", async () => {
    const { pick, rpc } = setup();
    const one = pick(running("a1"), 42);
    await one.promise;
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "tasks.link" }), { workItemId: "wi-42" });
    expect(one.wrapper.setMetadata).toHaveBeenCalledWith({ plane: planeFor(42) });
  });

  it("links the first of two back-to-back picks for one pane and refuses the second with the reason", async () => {
    const { gate, release } = gated();
    const { pick, panes } = setup(async (id) => {
      await gate;
      return planeFor(Number(id.slice(3)));
    });
    const one = pick(running("a1"), 1);
    const two = pick(running("a1"), 2);
    const rejected = expect(two.promise).rejects.toThrow(LINKED(1));
    release();
    await one.promise;
    await rejected;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
    expect(two.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("refuses the same task sent twice", async () => {
    const { pick } = setup();
    const one = pick(running("a1"), 1);
    const two = pick(running("a1"), 1);
    await one.promise;
    await expect(two.promise).rejects.toThrow(LINKED(1));
  });

  it("reads the pane when the pick is processed, not the copy taken at the pick", async () => {
    const { pick, panes } = setup();
    const stale = pick(running("a1"), 2);
    panes.get("a1")!.metadata = { plane: planeFor(1) };
    await expect(stale.promise).rejects.toThrow(LINKED(1));
    expect(stale.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("does not depend on focus: another pane that is linked changes nothing", async () => {
    const { pick, panes, paneMetadata } = setup();
    panes.set("b1", { metadata: { plane: planeFor(9) } });
    const one = pick(running("a1"), 1);
    await one.promise;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
    expect(panes.get("b1")?.metadata.plane).toEqual(planeFor(9));
    expect(paneMetadata.mock.calls.every(([pane]) => (pane as PaneId).agentId === "a1")).toBe(true);
  });

  it("links both when two different panes each pick, without one waiting for the other", async () => {
    const { gate, release } = gated();
    const { pick, panes } = setup(async (id) => {
      if (id === "wi-1") await gate;
      return planeFor(Number(id.slice(3)));
    });
    const one = pick(running("a1"), 1);
    const two = pick(running("a2"), 2);
    await two.promise;
    expect(panes.get("a2")?.metadata.plane).toEqual(planeFor(2));
    expect(panes.get("a1")?.metadata.plane).toBeUndefined();
    release();
    await one.promise;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
  });

  it("queues draft panes by their draft id: two picks in one draft, and two drafts side by side", async () => {
    const { pick, panes } = setup();
    const one = pick(draft("d1"), 1);
    const two = pick(draft("d1"), 2);
    const other = pick(draft("d2"), 3);
    await one.promise;
    await other.promise;
    await expect(two.promise).rejects.toThrow(LINKED(1));
    expect(panes.get("draft:d1")?.metadata.plane).toEqual(planeFor(1));
    expect(panes.get("draft:d2")?.metadata.plane).toEqual(planeFor(3));
  });

  it("keeps working after a failed link", async () => {
    let fail = true;
    const { pick, panes } = setup(async (id) => {
      if (fail) throw new Error("Search again to attach this task");
      return planeFor(Number(id.slice(3)));
    });
    await expect(pick(running("a1"), 1).promise).rejects.toThrow("Search again");
    fail = false;
    await pick(running("a1"), 1).promise;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
  });

  it("does not write metadata when the link fails", async () => {
    const { pick } = setup(async () => {
      throw new Error("Sign in to Plane to attach tasks.");
    });
    const one = pick(running("a1"), 1);
    await expect(one.promise).rejects.toThrow("Sign in to Plane");
    expect(one.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("disables the row with the reason for a linked pane, reading the pane now", () => {
    const { source, panes } = setup();
    const copy = { agent: { metadata: {} } } as never;
    expect(source.menuItem?.(copy, { pane: running("a1") as never })).toBeUndefined();
    panes.set("a1", { metadata: { plane: planeFor(42) } });
    expect(source.menuItem?.(copy, { pane: running("a1") as never })).toEqual({ disabled: true, hint: LINKED(42) });
    panes.set("a2", { metadata: { plane: { key: "x" } } });
    expect(source.menuItem?.(copy, { pane: running("a2") as never })).toBeUndefined();
  });
});
