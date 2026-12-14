import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";
import { TASK_SOURCE_ID, decodePaneTag, tasksLinkRpc, tasksSearchRpc, type PaneTag } from "../shared/tasks";
import { taskMessages } from "./messages";

type AttachmentSource = Parameters<PluginClientContext["addAttachmentSource"]>[0];

interface PickJob {
  itemId: string;
  composer: PluginComposer;
  pane: PaneTag | null;
  /** Position in the order of events: picks and finished links share one counter. */
  stamp: number;
}

/**
 * The "Plane task" attachment source. A pick links the task to the pane and adds nothing to the attachment
 * tray: the host waits for `onSelect` and keeps the item out of the message. A pane keeps one task: a second
 * pick for it fails with the reason, and the menu row is disabled.
 *
 * Picks run one at a time. Each reads the current task of its own pane by the pane's identity, not the focused
 * pane and not the composer copy the host handed over, which is a snapshot from the moment of the pick.
 */
export function createTaskSource(client: Pick<PluginClientContext, "rpc" | "composers">): AttachmentSource {
  let queue: Promise<void> = Promise.resolve();
  let clock = 0;
  // A pane with no agent yet has no id to read by. Its link is remembered here, with the time it finished: a
  // pick made before that time holds a composer copy older than the link, and must see the link.
  const draftLinks = new Map<string, { plane: PlaneMetadata; stamp: number }>();

  const draftKey = (pane: PaneTag | null) => (pane ? `${pane.workspaceId ?? ""}\n${pane.cwd ?? ""}` : "");

  /** The task of the pane right now, or `null` when it has none. */
  function currentPlane(pick: PickJob): PlaneMetadata | null {
    const { pane, composer } = pick;
    if (pane?.agentId) {
      try {
        const live = client.composers({ agentId: pane.agentId });
        if (live.length > 0) {
          return live.map((entry) => readPlaneMetadata(entry.agent.metadata)).find((plane) => plane !== null) ?? null;
        }
      } catch {
        // The composer of the agent is not reachable; the copy of the pick is all there is.
      }
      return readPlaneMetadata(composer.agent.metadata);
    }
    const remembered = draftLinks.get(draftKey(pane));
    if (remembered && pick.stamp < remembered.stamp) return remembered.plane;
    return readPlaneMetadata(composer.agent.metadata);
  }

  async function run(pick: PickJob): Promise<void> {
    const linked = currentPlane(pick);
    if (linked) throw new Error(taskMessages.linkedHint(linked.key));
    const plane = await client.rpc(tasksLinkRpc, { workItemId: pick.itemId });
    // Nothing else writes between the check and here but the pane itself; look once more before the write.
    const now = currentPlane(pick);
    if (now) throw new Error(taskMessages.linkedHint(now.key));
    await pick.composer.setMetadata({ plane });
    if (!pick.pane?.agentId) draftLinks.set(draftKey(pick.pane), { plane, stamp: ++clock });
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
    onSelect({ item, composer }) {
      const pick: PickJob = { itemId: item.id, composer, pane: decodePaneTag(item.text), stamp: ++clock };
      const result = queue.then(() => run(pick));
      queue = result.catch(() => undefined);
      return result;
    },
    menuItem(composer) {
      const plane = readPlaneMetadata(composer.agent.metadata);
      return plane ? { disabled: true, hint: taskMessages.linkedHint(plane.key) } : undefined;
    },
  };
}
