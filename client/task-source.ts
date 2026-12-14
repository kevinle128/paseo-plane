import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { readPlaneMetadata } from "../shared/plane-metadata";
import { TASK_SOURCE_ID, tasksLinkRpc, tasksSearchRpc } from "../shared/tasks";
import { taskMessages } from "./messages";

type AttachmentSource = Parameters<PluginClientContext["addAttachmentSource"]>[0];

// A second pick for the same composer while the first one is pending joins it, so one pick makes one link.
const pending = new WeakMap<PluginComposer, Promise<void>>();

/**
 * The "Plane task" attachment source. A pick links the task to the pane and adds nothing to the attachment
 * tray: the host waits for `onSelect` and keeps the item out of the message. A pane that is already linked
 * keeps its task; the menu row is disabled with the reason.
 */
export function createTaskSource(client: Pick<PluginClientContext, "rpc" | "composers">): AttachmentSource {
  // The host hands out a new composer object for each selection, so the object cannot tell whether two picks
  // belong to one pane. The live composer of the focused pane can: it is read again before the write.
  // Picks from different composer wrappers run one after the other: a wrapper is no stable pane id, so the next
  // pick may only check the live pane after the previous metadata write has settled.
  let queue: Promise<void> = Promise.resolve();
  const linkedNow = (composer: PluginComposer): boolean => {
    if (readPlaneMetadata(composer.agent.metadata)) return true;
    try {
      return client
        .composers({ focused: true })
        .some((live) => live.context === composer.context && readPlaneMetadata(live.agent.metadata) !== null);
    } catch {
      return false;
    }
  };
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
      const inFlight = pending.get(composer);
      if (inFlight) return inFlight;
      const run = queue.then(async () => {
        if (linkedNow(composer)) return;
        const plane = await client.rpc(tasksLinkRpc, { workItemId: item.id });
        // Another pick for this pane may have finished while the link was made; the first one stays.
        if (linkedNow(composer)) return;
        await composer.setMetadata({ plane });
      }).finally(() => {
        pending.delete(composer);
      });
      pending.set(composer, run);
      queue = run.catch(() => undefined);
      return run;
    },
    menuItem(composer) {
      const plane = readPlaneMetadata(composer.agent.metadata);
      return plane ? { disabled: true, hint: taskMessages.linkedHint(plane.key) } : undefined;
    },
  };
}
