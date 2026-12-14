import { MCP_PROVIDERS, MCP_SERVER_NAME } from "../shared/constants";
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
  log(message: string): void;
}

interface OpenRequest {
  agentId: string;
  provider: string;
  purpose: "interactive" | "history";
  mcpServers: Record<string, unknown>;
}

export const isMcpProvider = (provider: string | null): boolean =>
  provider !== null && (MCP_PROVIDERS as readonly string[]).includes(provider);

/**
 * The open hook and the agents it gave the Plane MCP server (agent id to credential id). The hook reads local files only, never
 * throws (a failure here must not stop an agent from opening) and adds no prompt text. It never logs the
 * token or the headers.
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
      return { ...request, mcpServers: { ...request.mcpServers, [MCP_SERVER_NAME]: server } };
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
