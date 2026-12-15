import { z } from "zod";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import {
  LINK_FAILED_TEXT,
  NOT_YOUR_PANE_TEXT,
  NO_PROJECT_TEXT,
  NO_SUCH_TASK_TEXT,
  PLANE_UNREACHABLE_TEXT,
  SEARCH_AGAIN_TEXT,
  SIGN_IN_REQUIRED_TEXT,
  WORKSPACE_NEEDED_TEXT,
  linkedHint,
} from "../shared/messages";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";
import type { PlaneTasks } from "./plane-tasks";
import type { CredentialFile } from "./store";
import type { TaskContent } from "./task-content";

export const LINK_TOOL_NAME = "link_plane_task";
/** The label that Paseo puts on an agent that another agent created. */
const PARENT_AGENT_LABEL = "paseo.parent-agent-id";

/** The texts of the plugin that an agent may read. Any other error is reported with a fixed text. */
const KNOWN_TEXTS: ReadonlySet<string> = new Set([
  SIGN_IN_REQUIRED_TEXT,
  PLANE_UNREACHABLE_TEXT,
  NO_PROJECT_TEXT,
  NO_SUCH_TASK_TEXT,
  WORKSPACE_NEEDED_TEXT,
  SEARCH_AGAIN_TEXT,
]);

const Input = z.object({
  key: z.string().min(1).max(64).describe("The key of the Plane task, for example NT-267"),
  workspace_slug: z.string().min(1).max(128).optional().describe("The Plane workspace, only when two workspaces have a project with this key"),
  agent_id: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe("A pane that you created, to link it to the same task. Leave it out to link your own pane"),
});

export interface LinkToolDeps {
  tasks: Pick<PlaneTasks, "resolve" | "link">;
  content: Pick<TaskContent, "readContent" | "claimMarker">;
  currentCredential(): Promise<CredentialFile | null>;
  /** Rejects when the data directory could not be created. */
  ready(): Promise<void>;
  log(message: string): void;
}

/** A refusal with a text that is safe to show to the agent. */
class Refusal extends Error {}

interface TargetAgent {
  cwd?: string | null;
  labels: Readonly<Record<string, string>>;
  metadata: Readonly<Record<string, import("@getpaseo/protocol/agent-types").JsonValue>>;
}

const sameKey = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** The pane's link answers this call when it names the same task; a workspace given in the call must match too. */
const sameTask = (linked: PlaneMetadata, input: { key: string; workspace_slug?: string }) =>
  sameKey(linked.key, input.key) && (input.workspace_slug === undefined || linked.workspace_slug === input.workspace_slug);

/**
 * The agent tool that links a pane to a Plane task, with the same link as the picker: `metadata.plane` and the
 * task text on disk. A pane keeps one task. An agent may link its own pane, or a pane that it created.
 */
export function createLinkTool(deps: LinkToolDeps): AgentToolDefinition {
  // Calls for one pane run one after the other: the second reads the metadata that the first wrote.
  const queues = new Map<string, Promise<unknown>>();

  function serialized<Result>(agentId: string, run: () => Promise<Result>): Promise<Result> {
    const result = (queues.get(agentId) ?? Promise.resolve()).then(run);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    queues.set(agentId, tail);
    void tail.then(() => {
      if (queues.get(agentId) === tail) queues.delete(agentId);
    });
    return result;
  }

  async function taskText(plane: PlaneMetadata): Promise<string> {
    const credential = await deps.currentCredential();
    const text = credential ? await deps.content.readContent(plane.work_item_id, credential.id) : null;
    return text ?? `Plane task ${plane.key}: ${plane.title}\nLink: ${plane.url}`;
  }

  return defineAgentTool({
    name: LINK_TOOL_NAME,
    title: "Link a pane to a Plane task",
    description:
      "Link a pane to the Plane task it works on, by key (for example NT-267). Call it before anything else when you work on a Plane task. " +
      "A pane keeps one task. Pass agent_id to link a pane that you created to the same task.",
    input: Input,
    async execute(input, { agent, paseo }) {
      const targetId = input.agent_id ?? agent.id;
      const own = targetId === agent.id;
      try {
        return await serialized(targetId, async () => {
          const handle = paseo.agents.ref(targetId);
          const snapshot = (await handle.refresh())?.agent as TargetAgent | undefined;
          if (!own && snapshot?.labels?.[PARENT_AGENT_LABEL] !== agent.id) throw new Refusal(NOT_YOUR_PANE_TEXT);
          const existing = readPlaneMetadata(snapshot?.metadata ?? (own ? agent.metadata : {}));
          if (existing) {
            if (!sameTask(existing, input)) throw new Refusal(linkedHint(existing.key));
            return await answer(targetId, own, existing);
          }
          await deps.ready();
          // The task must belong to the repository of the pane that gets the link, which for a created pane may differ.
          const cwd = own ? agent.cwd : (snapshot?.cwd ?? null);
          const workItemId = await deps.tasks.resolve({ key: input.key, workspaceSlug: input.workspace_slug, cwd });
          const plane = await deps.tasks.link(workItemId);
          // The picker writes the link without this queue: look once more so a task picked meanwhile is kept.
          const latest = readPlaneMetadata(((await handle.refresh())?.agent as TargetAgent | undefined)?.metadata);
          if (latest) {
            if (!sameTask(latest, input)) throw new Refusal(linkedHint(latest.key));
            return await answer(targetId, own, latest);
          }
          try {
            await handle.setMetadata({ plane });
          } catch {
            deps.log("pane link could not be written");
            throw new Refusal(LINK_FAILED_TEXT);
          }
          deps.log(`pane linked by its agent (agent ${targetId}, ${plane.key})`);
          return await answer(targetId, own, plane);
        });
      } catch (error) {
        const text = error instanceof Refusal || (error instanceof Error && KNOWN_TEXTS.has(error.message)) ? (error as Error).message : null;
        if (text === null) deps.log(`pane link failed (${error instanceof Error ? error.name : "unknown"})`);
        return { isError: true, text: text ?? LINK_FAILED_TEXT };
      }
    },
  });

  /** The result for a linked pane. The caller gets the task text once, and its own turn hook stays silent. */
  async function answer(targetId: string, own: boolean, plane: PlaneMetadata) {
    if (!own) {
      // The pane that was linked gets the task text with its first typed turn, through the turn hook.
      return { text: `Linked agent ${targetId} to Plane task ${plane.key}: ${plane.title}\nLink: ${plane.url}` };
    }
    const text = await taskText(plane);
    try {
      await deps.content.claimMarker(targetId, plane.work_item_id);
    } catch {
      deps.log("task context marker could not be written");
    }
    return { text };
  }
}
