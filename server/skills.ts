import { COMMAND_SKILLS } from "../shared/constants";
import { NO_PLANE_TOOLS_TEXT, SIGN_IN_REQUIRED_TEXT, SKILL_UNAVAILABLE_TEXT } from "../shared/messages";
import { SkillError, fetchSkill } from "./mcp-client";
import { isMcpProvider } from "./open-hook";
import type { PlaneClient } from "./plane-client";
import type { CredentialFile } from "./store";

export interface SkillsDeps {
  client: PlaneClient;
  currentCredential(): Promise<CredentialFile | null>;
  mcpUrl(credential: Pick<CredentialFile, "origin">): string;
  /** The agents that got the Plane MCP server when they opened, with the id of the credential it carried. */
  attached: ReadonlyMap<string, string>;
  version: string;
  log(message: string): void;
}

export interface SkillsGetInput {
  name: string;
  agentId: string | null;
  provider: string | null;
}

/**
 * The text of a Plane skill. The preconditions come first and each throws a fixed message: the pane must be
 * able to use the Plane tools, or the skill would send the agent to tools it does not have.
 */
export function createSkills(deps: SkillsDeps) {
  return async function get(input: SkillsGetInput): Promise<{ text: string }> {
    // The remote error for an unknown name echoes it, so only the supported skills are requested.
    if (!(COMMAND_SKILLS as readonly string[]).includes(input.name)) throw new SkillError(SKILL_UNAVAILABLE_TEXT);
    const credential = await deps.currentCredential();
    if (!credential) throw new SkillError(SIGN_IN_REQUIRED_TEXT);
    // An open pane must have been opened with the server and with the credential that is current now: a pane that
    // opened before a sign-in, or before a sign-in that replaced the token, still holds the old key. A draft pane
    // has no agent yet; it gets the server when it is created, if its provider takes one.
    const hasTools =
      input.agentId !== null ? deps.attached.get(input.agentId) === credential.id : isMcpProvider(input.provider);
    if (!hasTools) throw new SkillError(NO_PLANE_TOOLS_TEXT);
    try {
      const text = await fetchSkill({
        client: deps.client,
        url: deps.mcpUrl(credential),
        token: credential.token,
        credentialId: credential.id,
        name: input.name,
        version: deps.version,
        log: deps.log,
      });
      return { text };
    } catch (error) {
      if (error instanceof SkillError) throw error;
      deps.log("skill request failed (unexpected)");
      throw new SkillError(SKILL_UNAVAILABLE_TEXT);
    }
  };
}
