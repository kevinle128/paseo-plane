import { readPlaneMetadata } from "../shared/plane-metadata";
import type { CredentialFile } from "./store";
import type { TaskContent } from "./task-content";

export interface TurnHookDeps {
  currentCredential(): Promise<CredentialFile | null>;
  /** Changes whenever the cached Plane data is cleared (sign out, another account). */
  generation(): number;
  content: Pick<TaskContent, "readContent" | "readMarker" | "claimMarker">;
  log(message: string): void;
}

interface TurnRequest {
  agent: { id: string; metadata: Readonly<Record<string, import("@getpaseo/protocol/agent-types").JsonValue>> };
}

/**
 * `agent.turn.request`: gives the linked task to an agent once, hidden, with the first typed turn after the
 * pick. At most once, with no acknowledgement from the host: the marker is claimed before the text is
 * returned, so a turn that loses the text (timeout, cancel, failure) is not repeated, and the agent can read
 * the task through the Plane MCP. Local files only, no network, and it never throws.
 */
export function createTurnContextHook(deps: TurnHookDeps) {
  return async ({ request }: { request: TurnRequest }): Promise<{ appendUserContext?: string }> => {
    try {
      const plane = readPlaneMetadata(request.agent.metadata);
      if (!plane) return {};
      const generation = deps.generation();
      const credential = await deps.currentCredential();
      if (!credential || credential.origin !== plane.host) return {};
      if ((await deps.content.readMarker(request.agent.id)) === plane.work_item_id) return {};
      const content = await deps.content.readContent(plane.work_item_id, credential.id);
      if (content === null) {
        deps.log(`task context missing (agent ${request.agent.id}, ${plane.key})`);
        return {};
      }
      // A sign out or another account while the text was read: the text belongs to the account that left.
      const stillCurrent = async () => deps.generation() === generation && (await deps.currentCredential())?.id === credential.id;
      if (!(await stillCurrent())) return {};
      // The claim comes before the text is returned and is exclusive, so a turn the host stopped waiting for
      // cannot race the next one into sending the text twice.
      if (!(await deps.content.claimMarker(request.agent.id, plane.work_item_id))) return {};
      if (!(await stillCurrent())) return {};
      deps.log(`task context sent (agent ${request.agent.id}, ${plane.key})`);
      return { appendUserContext: content };
    } catch {
      deps.log("task context skipped (error)");
      return {};
    }
  };
}
