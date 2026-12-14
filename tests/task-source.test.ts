import { PluginAttachmentPaneSearchInputSchema } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { createTaskSource } from "../client/task-source";
import { encodePaneTag } from "../shared/tasks";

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

/** A fake host: panes keep their metadata; wrappers are snapshots taken when a pick is made. */
function setup(link: (workItemId: string) => Promise<unknown> = async (id) => planeFor(Number(id.slice(3)))) {
  const panes = new Map<string, { context: "agent" | "draft"; metadata: Record<string, unknown> }>();
  const rpc = vi.fn(async (_contract: unknown, input: { workItemId: string }) => link(input.workItemId));
  const focusedUsed = vi.fn();
  const composers = vi.fn((selector: { agentId?: string; focused?: boolean }) => {
    if (selector.focused) {
      focusedUsed();
      return [];
    }
    const pane = selector.agentId ? panes.get(selector.agentId) : undefined;
    return pane ? [{ context: pane.context, agent: { metadata: pane.metadata } }] : [];
  });
  const source = createTaskSource({ rpc: rpc as never, composers: composers as never });

  /** The pick of task `n` in a pane, as the host delivers it: a row tagged by the search, a snapshot wrapper. */
  function pick(paneId: string, n: number, pane: { agentId: string | null; workspaceId: string | null; cwd: string | null }) {
    const state = panes.get(paneId) ?? { context: pane.agentId ? ("agent" as const) : ("draft" as const), metadata: {} };
    panes.set(paneId, state);
    const wrapper = {
      context: state.context,
      agent: { metadata: { ...state.metadata } },
      setMetadata: vi.fn(async (patch: Record<string, unknown>) => {
        state.metadata = { ...state.metadata, ...patch };
      }),
    };
    const item = { id: `wi-${n}`, text: encodePaneTag(pane) };
    return { promise: source.onSelect?.({ item: item as never, composer: wrapper as never }), wrapper };
  }
  return { source, rpc, panes, pick, composers, focusedUsed };
}

const running = (agentId: string) => ({ agentId, workspaceId: "w1", cwd: "/repo" });
const draft = (workspaceId = "w1") => ({ agentId: null, workspaceId, cwd: "/repo" });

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
    const first = pick("a1", 42, running("a1"));
    await first.promise;
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "tasks.link" }), { workItemId: "wi-42" });
    expect(first.wrapper.setMetadata).toHaveBeenCalledWith({ plane: planeFor(42) });
  });

  it("links the first of two back-to-back picks for one pane and refuses the second with the reason", async () => {
    let release: (value: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => (release = resolve));
    const { pick, panes } = setup(async (id) => {
      await gate;
      return planeFor(Number(id.slice(3)));
    });
    const one = pick("a1", 1, running("a1"));
    const two = pick("a1", 2, running("a1"));
    const rejected = expect(two.promise).rejects.toThrow(LINKED(1));
    release(undefined);
    await one.promise;
    await rejected;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
    expect(two.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("refuses a pick of the same task sent twice", async () => {
    const { pick } = setup();
    const one = pick("a1", 1, running("a1"));
    const two = pick("a1", 1, running("a1"));
    await one.promise;
    await expect(two.promise).rejects.toThrow(LINKED(1));
  });

  it("does not overwrite when focus moves to another pane while the first link is pending", async () => {
    let release: (value: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => (release = resolve));
    const { pick, panes, focusedUsed } = setup(async (id) => {
      await gate;
      return planeFor(Number(id.slice(3)));
    });
    // Pane A links task 1 (pending); the user moves to pane B, which has its own task; pane A picks again.
    panes.set("b1", { context: "agent", metadata: { plane: planeFor(9) } });
    const first = pick("a1", 1, running("a1"));
    const second = pick("a1", 2, running("a1"));
    const rejected = expect(second.promise).rejects.toThrow(LINKED(1));
    release(undefined);
    await first.promise;
    await rejected;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
    expect(panes.get("b1")?.metadata.plane).toEqual(planeFor(9));
    expect(focusedUsed).not.toHaveBeenCalled();
  });

  it("reads the current task of the pane, not the stale copy of the pick", async () => {
    const { pick, panes } = setup();
    const stale = pick("a1", 2, running("a1"));
    // The pane was linked after the host took its copy and before the pick runs.
    panes.get("a1")!.metadata = { plane: planeFor(1) };
    await expect(stale.promise).rejects.toThrow(LINKED(1));
    expect(stale.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("links both when two different panes each pick", async () => {
    const { pick, panes } = setup();
    const one = pick("a1", 1, running("a1"));
    const two = pick("a2", 2, running("a2"));
    await Promise.all([one.promise, two.promise]);
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
    expect(panes.get("a2")?.metadata.plane).toEqual(planeFor(2));
  });

  it("links one task and refuses the other for two picks in the same draft pane", async () => {
    const { pick, panes } = setup();
    const one = pick("d1", 1, draft());
    const two = pick("d1", 2, draft());
    await one.promise;
    await expect(two.promise).rejects.toThrow(LINKED(1));
    expect(panes.get("d1")?.metadata.plane).toEqual(planeFor(1));
  });

  it("links draft panes of different workspaces independently, and a later draft pane in the same place anew", async () => {
    const { pick, panes } = setup();
    await Promise.all([pick("d1", 1, draft("w1")).promise, pick("d2", 2, draft("w2")).promise]);
    expect(panes.get("d1")?.metadata.plane).toEqual(planeFor(1));
    expect(panes.get("d2")?.metadata.plane).toEqual(planeFor(2));
    // A new draft pane in workspace w1 (the earlier one became an agent): its pick is newer than the link.
    panes.delete("d1");
    const later = pick("d3", 3, draft("w1"));
    await later.promise;
    expect(panes.get("d3")?.metadata.plane).toEqual(planeFor(3));
  });

  it("keeps working after a failed link", async () => {
    let fail = true;
    const { pick, panes } = setup(async (id) => {
      if (fail) throw new Error("Search again to attach this task");
      return planeFor(Number(id.slice(3)));
    });
    await expect(pick("a1", 1, running("a1")).promise).rejects.toThrow("Search again");
    fail = false;
    await pick("a1", 1, running("a1")).promise;
    expect(panes.get("a1")?.metadata.plane).toEqual(planeFor(1));
  });

  it("falls back to the copy of the pick when the row has no pane tag", async () => {
    const { source, panes } = setup();
    const wrapper = { context: "draft", agent: { metadata: { plane: planeFor(5) } }, setMetadata: vi.fn() };
    await expect(source.onSelect?.({ item: { id: "wi-1", text: "" } as never, composer: wrapper as never })).rejects.toThrow(LINKED(5));
    expect(wrapper.setMetadata).not.toHaveBeenCalled();
    expect(panes.size).toBe(0);
  });

  it("does not write metadata when the link fails", async () => {
    const { pick } = setup(async () => {
      throw new Error("Sign in to Plane to attach tasks.");
    });
    const one = pick("a1", 1, running("a1"));
    await expect(one.promise).rejects.toThrow("Sign in to Plane");
    expect(one.wrapper.setMetadata).not.toHaveBeenCalled();
  });

  it("disables the row with the reason for a linked pane, and shows it normally otherwise", () => {
    const { source } = setup();
    const linked = { agent: { metadata: { plane: planeFor(42) } } };
    expect(source.menuItem?.(linked as never)).toEqual({ disabled: true, hint: LINKED(42) });
    expect(source.menuItem?.({ agent: { metadata: {} } } as never)).toBeUndefined();
    expect(source.menuItem?.({ agent: { metadata: { plane: { key: "x" } } } } as never)).toBeUndefined();
  });
});
