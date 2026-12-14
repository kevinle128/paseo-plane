import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";
import { TASK_SOURCE_ID, tasksLinkRpc, tasksSearchRpc } from "../shared/tasks";
import { taskMessages } from "./messages";

type AttachmentSource = Parameters<PluginClientContext["addAttachmentSource"]>[0];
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
export function createTaskSource(client: Pick<PluginClientContext, "rpc" | "paneMetadata">): AttachmentSource {
  const queues = new Map<string, Promise<void>>();

  /** The task of the pane right now; the composer copy is only a fallback for a pane the host cannot read. */
  function currentPlane(pane: Pane, composer: PluginComposer): PlaneMetadata | null {
    return readPlaneMetadata(client.paneMetadata(pane) ?? composer.agent.metadata);
  }

  async function link(itemId: string, composer: PluginComposer, pane: Pane): Promise<void> {
    const linked = currentPlane(pane, composer);
    if (linked) throw new Error(taskMessages.linkedHint(linked.key));
    const plane = await client.rpc(tasksLinkRpc, { workItemId: itemId });
    // The link took a while; nothing but this queue writes the pane, but look once more before the write.
    const now = currentPlane(pane, composer);
    if (now) throw new Error(taskMessages.linkedHint(now.key));
    await composer.setMetadata({ plane });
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
