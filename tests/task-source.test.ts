import { PluginAttachmentPaneSearchInputSchema } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { createTaskSource } from "../client/task-source";

const plane = {
  host: "http://localhost:8000",
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: "wi-42",
  key: "NT-42",
  title: "Fix rounding",
  url: "http://localhost:3000/vtc/browse/NT-42/",
};

function composer(metadata: Record<string, unknown> = {}) {
  return { context: "draft", agent: { metadata }, setMetadata: vi.fn(async (_patch: Record<string, unknown>) => undefined) };
}

/** `live` is what the host reports for the focused pane; a write to any wrapper of that pane updates it. */
function setup(link: () => Promise<unknown> = async () => plane) {
  const rpc = vi.fn(link);
  const live = { metadata: {} as Record<string, unknown> };
  const composers = vi.fn(() => [{ context: "draft", agent: { metadata: live.metadata } }]);
  const source = createTaskSource({ rpc: rpc as never, composers: composers as never });
  const wrapper = () => {
    const target = composer();
    target.setMetadata = vi.fn(async (patch: Record<string, unknown>) => {
      live.metadata = { ...live.metadata, ...patch };
    });
    return target;
  };
  return { source, rpc, live, composers, wrapper };
}

const item = { id: "wi-42" } as never;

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
    const parsed = PluginAttachmentPaneSearchInputSchema.safeParse({ query: "x", workspaceId: "w", agentId: null, cwd: "/repo" });
    expect(parsed.success).toBe(true);
  });

  it("links the picked task and writes metadata.plane exactly", async () => {
    const { source, rpc } = setup();
    const target = composer();
    await source.onSelect?.({ item, composer: target as never });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ name: "tasks.link" }), { workItemId: "wi-42" });
    expect(target.setMetadata).toHaveBeenCalledWith({ plane });
  });

  it("makes one link and one metadata write for two picks in a row on one composer", async () => {
    let release: (value: unknown) => void = () => undefined;
    const { source, rpc } = setup(() => new Promise((resolve) => (release = resolve)));
    const target = composer();
    const first = source.onSelect?.({ item, composer: target as never });
    const second = source.onSelect?.({ item, composer: target as never });
    // Picks run in order, so the link starts on a later tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release(plane);
    await Promise.all([first, second]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(target.setMetadata).toHaveBeenCalledTimes(1);
  });

  it("keeps the first task when a second wrapper of the pane picks while the first metadata write is pending", async () => {
    let publish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (publish = resolve));
    const { source, rpc, live, wrapper } = setup();
    rpc.mockImplementation((async (_rpc: unknown, input: { workItemId: string }) => ({ ...plane, work_item_id: input.workItemId })) as never);
    const first = wrapper();
    // The host has not published the first write to the live pane yet.
    first.setMetadata = vi.fn(async (patch: Record<string, unknown>) => {
      await held;
      live.metadata = { ...live.metadata, ...patch };
    });
    const second = wrapper();
    const one = source.onSelect?.({ item, composer: first as never });
    const two = source.onSelect?.({ item: { id: "wi-43" } as never, composer: second as never });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(first.setMetadata).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    publish();
    await Promise.all([one, two]);
    expect(second.setMetadata).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect((live.metadata.plane as { work_item_id: string }).work_item_id).toBe("wi-42");
  });

  it("skips the link when the live pane is already linked although the wrapper is stale", async () => {
    const { source, rpc, live, wrapper } = setup();
    live.metadata = { plane };
    const stale = wrapper();
    await source.onSelect?.({ item, composer: stale as never });
    expect(rpc).not.toHaveBeenCalled();
    expect(stale.setMetadata).not.toHaveBeenCalled();
  });

  it("allows a new pick after the first one settled or failed", async () => {
    let fail = true;
    const { source, rpc } = setup(async () => {
      if (fail) throw new Error("Search again to attach this task");
      return plane;
    });
    const target = composer();
    await expect(source.onSelect?.({ item, composer: target as never })).rejects.toThrow("Search again");
    fail = false;
    await source.onSelect?.({ item, composer: target as never });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(target.setMetadata).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a pane that is already linked", async () => {
    const { source, rpc } = setup();
    const target = composer({ plane });
    await source.onSelect?.({ item, composer: target as never });
    expect(rpc).not.toHaveBeenCalled();
    expect(target.setMetadata).not.toHaveBeenCalled();
  });

  it("does not write metadata when the link fails", async () => {
    const { source } = setup(async () => {
      throw new Error("Sign in to Plane to attach tasks.");
    });
    const target = composer();
    await expect(source.onSelect?.({ item, composer: target as never })).rejects.toThrow("Sign in to Plane");
    expect(target.setMetadata).not.toHaveBeenCalled();
  });

  it("disables the row with the reason for a linked pane, and shows it normally otherwise", () => {
    const { source } = setup();
    expect(source.menuItem?.(composer({ plane }) as never)).toEqual({
      disabled: true,
      hint: "This pane is linked to NT-42. Open a new pane for another task",
    });
    expect(source.menuItem?.(composer() as never)).toBeUndefined();
    expect(source.menuItem?.(composer({ plane: { key: "x" } }) as never)).toBeUndefined();
  });
});
