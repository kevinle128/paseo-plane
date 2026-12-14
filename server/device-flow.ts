import { z } from "zod";
import { CLIENT_NAME } from "../shared/constants";
import { PlaneError, parseJson, type PlaneClient } from "./plane-client";

const StartReply = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri_complete: z.string().min(1),
  interval: z.number().int().positive(),
  expires_in: z.number().int().positive(),
});

const ApprovedReply = z.object({
  status: z.literal("approved"),
  access_token: z.string().min(1),
  user: z.object({
    display_name: z.string().nullish(),
    email: z.string().nullish(),
  }),
});

const ErrorReply = z.object({ error: z.string() });

export interface DeviceGrant {
  deviceCode: string;
  userCode: string;
  /** The page the user opens in the browser. */
  verificationUri: string;
  /** The web address of Plane. It can differ from the API address when the two run on different ports. */
  webOrigin: string;
  intervalS: number;
  expiresInS: number;
}

export type PollResult =
  | { kind: "approved"; token: string; userName: string }
  | { kind: "pending" }
  | { kind: "slow_down" }
  | { kind: "terminal"; reason: "denied" | "expired" | "invalid" }
  // The poll did not get a usable answer; the same grant can be polled again.
  | { kind: "retry" };

export function createDeviceFlow(client: PlaneClient) {
  /** Starts a grant. `webOrigin` comes from `verification_uri_complete` and must be http or https. */
  async function start(apiOrigin: string): Promise<DeviceGrant> {
    const response = await client.request({
      url: `${apiOrigin}/auth/device/start/`,
      method: "POST",
      body: { client_name: CLIENT_NAME },
    });
    if (response.status !== 200) throw new PlaneError("bad_response");
    const reply = StartReply.safeParse(parseJson(response));
    if (!reply.success) throw new PlaneError("bad_response");
    let page: URL;
    try {
      page = new URL(reply.data.verification_uri_complete);
    } catch {
      throw new PlaneError("bad_response");
    }
    if (page.protocol !== "https:" && page.protocol !== "http:") throw new PlaneError("bad_response");
    return {
      deviceCode: reply.data.device_code,
      userCode: reply.data.user_code,
      verificationUri: page.toString(),
      webOrigin: page.origin,
      intervalS: reply.data.interval,
      expiresInS: reply.data.expires_in,
    };
  }

  async function pollOnce(apiOrigin: string, deviceCode: string): Promise<PollResult> {
    let response;
    try {
      response = await client.request({
        url: `${apiOrigin}/auth/device/token/`,
        method: "POST",
        body: { device_code: deviceCode },
      });
    } catch (error) {
      if (error instanceof PlaneError && error.kind !== "redirect") return { kind: "retry" };
      throw error;
    }
    if (response.status === 200) {
      const approved = ApprovedReply.safeParse(parseJson(response));
      if (!approved.success) throw new PlaneError("bad_response");
      const { display_name, email } = approved.data.user;
      return { kind: "approved", token: approved.data.access_token, userName: display_name || email || "" };
    }
    if (response.status === 400) {
      let body: unknown;
      try {
        body = parseJson(response);
      } catch {
        return { kind: "terminal", reason: "invalid" };
      }
      const reply = ErrorReply.safeParse(body);
      switch (reply.success ? reply.data.error : "") {
        case "authorization_pending":
          return { kind: "pending" };
        case "slow_down":
          return { kind: "slow_down" };
        case "access_denied":
          return { kind: "terminal", reason: "denied" };
        case "expired_token":
          return { kind: "terminal", reason: "expired" };
        default:
          return { kind: "terminal", reason: "invalid" };
      }
    }
    // 429 and 5xx are the server's way to say "later".
    if (response.status === 429 || response.status >= 500) return { kind: "retry" };
    return { kind: "terminal", reason: "invalid" };
  }

  /** Best effort: true when Plane answered 204 or 401 (the token is gone either way). */
  async function revoke(origin: string, token: string): Promise<boolean> {
    try {
      const response = await client.request({
        url: `${origin}/auth/device/revoke/`,
        method: "POST",
        headers: { "X-Api-Key": token },
      });
      return response.status === 204 || response.status === 401;
    } catch {
      return false;
    }
  }

  return { start, pollOnce, revoke };
}

export type DeviceFlow = ReturnType<typeof createDeviceFlow>;
