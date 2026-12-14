import { z } from "zod";
import { PLANE_UNREACHABLE_TEXT, SIGN_IN_REQUIRED_TEXT, SKILL_UNAVAILABLE_TEXT } from "../shared/messages";
import { PlaneError, type PlaneClient, type PlaneResponse } from "./plane-client";

/** An error whose message is fixed text meant for the user. */
export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillError";
  }
}

const RpcReply = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]),
  error: z.object({ code: z.number().optional() }).optional(),
  result: z.unknown().optional(),
});

const ToolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
});

/** The version this client asks for first, then the older versions it can still speak over Streamable HTTP. */
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26"] as const;

export interface FetchSkillInput {
  client: PlaneClient;
  url: string;
  token: string;
  credentialId: string;
  name: string;
  /** The plugin version, sent as the client version. */
  version: string;
  log(message: string): void;
}

/** A reply is plain JSON; a server that streams sends the same object in the `data:` lines of an event stream. */
function readRpc(response: PlaneResponse, expectedId: number): z.infer<typeof RpcReply> {
  let candidates: unknown[];
  if (/text\/event-stream/i.test(response.contentType)) {
    candidates = response.text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => {
        try {
          return JSON.parse(line.slice(5).trim()) as unknown;
        } catch {
          return undefined;
        }
      });
  } else {
    try {
      candidates = [JSON.parse(response.text) as unknown];
    } catch {
      candidates = [];
    }
  }
  for (const candidate of candidates.reverse()) {
    const parsed = RpcReply.safeParse(candidate);
    // Only the answer to this request counts: a result for another id must not become the skill text.
    if (
      parsed.success &&
      parsed.data.id === expectedId &&
      (parsed.data.result !== undefined || parsed.data.error !== undefined)
    ) {
      return parsed.data;
    }
  }
  throw new SkillError(SKILL_UNAVAILABLE_TEXT);
}

/**
 * Reads one skill from the Plane MCP server with the plain JSON-RPC exchange: initialize, the initialized
 * notification, then `tools/call get_skill`. The server keeps no session, so nothing is closed afterwards.
 */
export async function fetchSkill(input: FetchSkillInput): Promise<string> {
  const { client, log } = input;
  // After initialize, the server expects the negotiated version on every request.
  let protocolVersion: string | undefined;
  const post = async (body: unknown): Promise<PlaneResponse> => {
    let response: PlaneResponse;
    try {
      response = await client.request({
        url: input.url,
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "X-Api-Key": input.token,
          ...(protocolVersion === undefined ? {} : { "MCP-Protocol-Version": protocolVersion }),
        },
        body,
        credentialId: input.credentialId,
      });
    } catch (error) {
      log(`skill request failed (${error instanceof PlaneError ? error.kind : "unknown"})`);
      throw new SkillError(PLANE_UNREACHABLE_TEXT);
    }
    // A 401 has already cleared the credential through the client's unauthorized callback.
    if (response.status === 401) throw new SkillError(SIGN_IN_REQUIRED_TEXT);
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new SkillError(PLANE_UNREACHABLE_TEXT);
    }
    if (response.status < 200 || response.status >= 300) {
      log(`skill request failed (HTTP ${response.status})`);
      throw new SkillError(SKILL_UNAVAILABLE_TEXT);
    }
    return response;
  };

  const initialized = readRpc(
    await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: {},
        clientInfo: { name: "paseo-plane", version: input.version },
      },
    }),
    1,
  );
  if (initialized.error !== undefined || initialized.result === undefined) {
    log(`skill request failed (initialize${initialized.error?.code === undefined ? "" : ` error ${initialized.error.code}`})`);
    throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  }
  // A version this client cannot speak must end the exchange before any follow-up request is sent under it.
  const negotiated = z.object({ protocolVersion: z.enum(SUPPORTED_PROTOCOL_VERSIONS) }).safeParse(initialized.result);
  if (!negotiated.success) {
    log("skill request failed (initialize without a supported protocol version)");
    throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  }
  protocolVersion = negotiated.data.protocolVersion;
  // 202 with an empty body: nothing to parse.
  await post({ jsonrpc: "2.0", method: "notifications/initialized" });

  const reply = readRpc(
    await post({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_skill", arguments: { name: input.name } },
    }),
    2,
  );
  if (reply.error !== undefined) {
    log(`skill request failed (JSON-RPC error ${reply.error.code ?? "unknown"})`);
    throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  }
  const result = ToolResult.safeParse(reply.result);
  if (!result.success) throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  const text = result.data.content?.find((item) => item.type === "text")?.text;
  if (result.data.isError === true) {
    // The text of a remote error can echo what the request carried, so only a fixed line is logged.
    log("skill request failed (tool error)");
    throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  }
  if (!text) throw new SkillError(SKILL_UNAVAILABLE_TEXT);
  return text;
}
