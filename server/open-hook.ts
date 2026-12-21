import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { MCP_PROVIDERS, MCP_SERVER_NAME, SLP_ROLES } from "../shared/constants";
import { readPlaneMetadata } from "../shared/plane-metadata";
import { LINK_TOOL_NAME } from "./link-tool";
import type { CredentialFile } from "./store";

export interface McpHttpServer {
  type: "http";
  url: string;
  headers: Record<string, string>;
}

export interface OpenHookDeps {
  /** The credential for the Plane URL in the settings now. Local state only. */
  currentCredential(): Promise<CredentialFile | null>;
  mcpUrl(credential: Pick<CredentialFile, "origin">): string;
  /** The tool that links a pane to a Plane task. Agents with the Plane server get it. Absent on a host without agent tools. */
  linkTool?: AgentToolDefinition;
  log(message: string): void;
}

interface OpenRequest {
  agentId: string;
  provider: string;
  purpose: "interactive" | "history";
  mcpServers: Record<string, unknown>;
  /** Missing on a host that has no agent tools; the Plane server is still attached there. */
  tools?: AgentToolDefinition[];
  appendSystemPrompt?: string[];
  metadata: Readonly<Record<string, JsonValue>>;
}

const CONTINUE_TEXT = (key: string) =>
  `When you create a new pane to continue this task, call ${LINK_TOOL_NAME} with ${key} and the new agent_id right after you create it.`;

/** The instruction that makes an agent link its pane by itself. */
export function linkPromptLine(linkedKey: string | null): string {
  const oneTask = "A pane works on one task only; for another task, ask for a new pane.";
  if (linkedKey) return `This pane is linked to Plane task ${linkedKey}. ${oneTask} ${CONTINUE_TEXT(linkedKey)}`;
  return `When you work on a Plane task, call ${LINK_TOOL_NAME} with its key before anything else. ${oneTask} ${CONTINUE_TEXT("the same key")}`;
}

const SLP_SEAT_PROVIDERS: readonly string[] = MCP_PROVIDERS.flatMap((family) => SLP_ROLES.map((role) => `slp-${family}-${role}`));

export const isMcpProvider = (provider: string | null): boolean =>
  provider !== null && ((MCP_PROVIDERS as readonly string[]).includes(provider) || SLP_SEAT_PROVIDERS.includes(provider));

/**
 * The open hook and the agents it gave the Plane MCP server (agent id to credential id). The hook reads local files only, never
 * throws (a failure here must not stop an agent from opening). Besides the server it adds the link tool and
 * one prompt line. It never logs the token or the headers.
 */
export function createOpenHook(deps: OpenHookDeps) {
  const attached = new Map<string, string>();

  async function hook<Request extends OpenRequest>({ request }: { request: Request }): Promise<Request | undefined> {
    // A history read starts no agent, so the live agent of this id keeps the server it opened with.
    if (request.purpose !== "interactive") return undefined;
    attached.delete(request.agentId);
    try {
      if (!isMcpProvider(request.provider)) return undefined;
      const credential = await deps.currentCredential();
      if (!credential) return undefined;
      if (MCP_SERVER_NAME in request.mcpServers) {
        deps.log(`${MCP_SERVER_NAME} MCP server skipped: the agent already has a server with that name`);
        return undefined;
      }
      const server: McpHttpServer = {
        type: "http",
        url: deps.mcpUrl(credential),
        headers: { "X-Api-Key": credential.token },
      };
      attached.set(request.agentId, credential.id);
      const mcpServers = { ...request.mcpServers, [MCP_SERVER_NAME]: server };
      // The prompt line names a tool: it goes only where the tool does.
      if (!deps.linkTool || !Array.isArray(request.tools)) return { ...request, mcpServers };
      return {
        ...request,
        mcpServers,
        tools: [...request.tools, deps.linkTool],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), linkPromptLine(readPlaneMetadata(request.metadata)?.key ?? null)],
      };
    } catch (error) {
      attached.delete(request.agentId);
      deps.log(`${MCP_SERVER_NAME} MCP attach skipped (${error instanceof Error ? error.name : "unknown"})`);
      return undefined;
    }
  }

  /** Forgets every agent: they hold a key that is no longer current. */
  const clear = () => attached.clear();

  return { hook, attached, clear };
}
