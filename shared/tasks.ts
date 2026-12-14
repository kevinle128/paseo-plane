import { PluginAttachmentPaneSearchInputSchema, PluginAttachmentSearchPayloadSchema, defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { PlaneMetadata } from "./plane-metadata";

export const TASK_SOURCE_ID = "plane-task";
export const TASK_RESOURCE_TYPE = "plane-task";

/** The search of the "Plane task" attachment source. The host sends the pane context with the query. */
export const tasksSearchRpc = defineRpc({
  name: "tasks.search",
  input: PluginAttachmentPaneSearchInputSchema,
  output: PluginAttachmentSearchPayloadSchema,
});

/** Links a task the search showed to the pane: returns the value of `metadata.plane`. */
export const tasksLinkRpc = defineRpc({
  name: "tasks.link",
  input: z.object({ workItemId: z.string().min(1) }),
  output: PlaneMetadata,
});

/** The live title and state of a linked task, for the popover. */
export const tasksStateRpc = defineRpc({
  name: "tasks.state",
  input: z.object({
    host: z.string().min(1),
    workItemId: z.string().min(1),
    slug: z.string().min(1),
    projectId: z.string().min(1),
  }),
  output: z.object({
    title: z.string(),
    stateName: z.string(),
    stateGroup: z.string(),
  }),
});

/**
 * Who the search was for. The host runs a search per pane and keeps its rows with that pane, so the pane that
 * shows a row is the pane that searched. The tag travels in the row's `text`, which is never attached, because
 * the host hands a picked row to the client without the pane it came from.
 */
const PaneTag = z.object({
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  cwd: z.string().nullable(),
});
export type PaneTag = z.infer<typeof PaneTag>;

export function encodePaneTag(pane: PaneTag): string {
  return JSON.stringify({ agentId: pane.agentId, workspaceId: pane.workspaceId, cwd: pane.cwd });
}

export function decodePaneTag(text: string): PaneTag | null {
  try {
    const parsed = PaneTag.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
