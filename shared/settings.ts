import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `url.hostname` keeps the brackets of an IPv6 literal. */
export function isLoopback(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

export type PlaneUrlResult = { ok: true; origin: string } | { ok: false };

/**
 * Accepts `https://host[:port]`, or `http://` with a loopback host. Paths, queries, fragments and user info
 * are refused, so the value is an origin only.
 */
export function parsePlaneUrl(value: string): PlaneUrlResult {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { ok: false };
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || url.pathname !== "/") {
    return { ok: false };
  }
  if (url.protocol === "https:") return { ok: true, origin: url.origin };
  if (url.protocol === "http:" && isLoopback(url.hostname)) return { ok: true, origin: url.origin };
  return { ok: false };
}

export const PLANE_URL_ERROR = "Enter an https:// address, or http://localhost for local tests";

// Nothing secret goes into this document; the token lives in a private file.
export const connection = defineSettings({
  id: "connection",
  scope: "host",
  version: 1,
  schema: z.object({
    planeUrl: z
      .string()
      .trim()
      .default("")
      .refine((value) => value === "" || parsePlaneUrl(value).ok, PLANE_URL_ERROR),
  }),
});
