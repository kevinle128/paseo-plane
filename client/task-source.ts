import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";
import { TASK_SOURCE_ID, tasksLinkRpc, tasksSearchRpc } from "../shared/tasks";
import { taskMessages } from "./messages";

type AttachmentSource = Parameters<PluginClientContext["addAttachmentSource"]>[0];
/** How long an acknowledged link is trusted while the host has not published it. */
const WRITTEN_KEEP_MS = 30_000;

type Pane = Parameters<PluginClientContext["paneMetadata"]>[0];

/** One key per pane: a running agent by its id, a pane with no agent yet by its draft id. */
const paneKey = (pane: Pane): string => (pane.agentId ? `agent:${pane.agentId}` : `draft:${pane.draftId ?? ""}`);

/**
 * The "Plane task" attachment source. A pick links the task to the pane and adds nothing to the attachment
 * tray: the host waits for `onSelect` and keeps the item out of the message. A pane keeps one task: a second
 * pick for it fails with the reason, and the menu row is disabled.
 *
 * The host says which pane a pick came from. Picks for one pane run one after the other, and each reads the
 * pane's metadata when it is processed, so a pick sees the link an earlier pick made, whatever the focus did in
 * between. Picks for different panes do not wait for each other.
 */
export function createTaskSource(
  client: Pick<PluginClientContext, "rpc" | "paneMetadata">,
  now: () => number = Date.now,
): AttachmentSource {
  const queues = new Map<string, Promise<void>>();
  // The host can acknowledge a metadata write before it publishes the metadata that `paneMetadata` reads. The
  // link this plugin wrote stays here until the host shows a task for the pane, so the next queued pick still
  // sees it. A record that the host never confirms is dropped after a while.
  const written = new Map<string, { plane: PlaneMetadata; at: number }>();

  /** The task of the pane right now: what the host shows, or else the link this plugin has just written. */
  function currentPlane(pane: Pane, composer: PluginComposer): PlaneMetadata | null {
    const key = paneKey(pane);
    const published = readPlaneMetadata(client.paneMetadata(pane) ?? composer.agent.metadata);
    if (published) {
      written.delete(key);
      return published;
    }
    const record = written.get(key);
    if (!record) return null;
    if (now() - record.at > WRITTEN_KEEP_MS) {
      written.delete(key);
      return null;
    }
    return record.plane;
  }

  async function link(itemId: string, composer: PluginComposer, pane: Pane): Promise<void> {
    const linked = currentPlane(pane, composer);
    if (linked) throw new Error(taskMessages.linkedHint(linked.key));
    const plane = await client.rpc(tasksLinkRpc, { workItemId: itemId });
    // The link took a while; nothing but this queue writes the pane, but look once more before the write.
    const after = currentPlane(pane, composer);
    if (after) throw new Error(taskMessages.linkedHint(after.key));
    await composer.setMetadata({ plane });
    written.set(paneKey(pane), { plane, at: now() });
  }

  return {
    id: TASK_SOURCE_ID,
    title: taskMessages.sourceTitle,
    icon: "Plane",
    pickerTitle: taskMessages.pickerTitle,
    searchPlaceholder: taskMessages.searchPlaceholder,
    search: tasksSearchRpc,
    // The plugin answers the query itself, from the repository of the pane.
    wantsPaneContext: true,
    onSelect({ item, composer, pane }) {
      const key = paneKey(pane);
      const result = (queues.get(key) ?? Promise.resolve()).then(() => link(item.id, composer, pane));
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      queues.set(key, tail);
      void tail.then(() => {
        if (queues.get(key) === tail) queues.delete(key);
      });
      return result;
    },
    menuItem(composer, { pane }) {
      const plane = currentPlane(pane, composer);
      return plane ? { disabled: true, hint: taskMessages.linkedHint(plane.key) } : undefined;
    },
  };
}
