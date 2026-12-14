import { HTTP_TIMEOUT_MS } from "../shared/constants";

export type PlaneErrorKind = "network" | "timeout" | "redirect" | "bad_response";

const FIXED_MESSAGES: Record<PlaneErrorKind, string> = {
  network: "Plane could not be reached",
  timeout: "Plane did not answer in time",
  redirect: "Plane answered with a redirect",
  bad_response: "Plane sent an unexpected answer",
};

/**
 * The message is fixed text. The cause of a failed request is dropped on purpose: it can carry the request
 * URL or headers, and a header holds the token.
 */
export class PlaneError extends Error {
  constructor(readonly kind: PlaneErrorKind) {
    super(FIXED_MESSAGES[kind]);
    this.name = "PlaneError";
  }
}

export interface PlaneResponse {
  status: number;
  contentType: string;
  text: string;
}

export interface PlaneRequest {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  /** The id of the credential the request uses. A 401 reply reports it to `onUnauthorized`. */
  credentialId?: string;
}

export interface PlaneClientDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Called on a 401 for a request that carried a credential id. Must not throw. */
  onUnauthorized?: (credentialId: string) => void;
}

export type PlaneClient = ReturnType<typeof createPlaneClient>;

/**
 * One `fetch` wrapper for every Plane request: no redirects, a fixed timeout, fixed error kinds. A reply with
 * any HTTP status is returned to the caller; only a failure to get a reply throws.
 */
export function createPlaneClient(deps: PlaneClientDeps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? HTTP_TIMEOUT_MS;

  async function request(input: PlaneRequest): Promise<PlaneResponse> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    deps.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      let response: Response;
      try {
        response = await doFetch(input.url, {
          method: input.method,
          headers: {
            Accept: "application/json",
            ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
            ...input.headers,
          },
          body: input.body === undefined ? undefined : JSON.stringify(input.body),
          // Handled by hand: a redirect rejected inside fetch cannot be told from a network failure.
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        throw new PlaneError(timedOut ? "timeout" : "network");
      }
      if (response.status >= 300 && response.status < 400) throw new PlaneError("redirect");
      // Reported before the body is read: a body that fails to arrive must not keep a rejected credential.
      if (response.status === 401 && input.credentialId) deps.onUnauthorized?.(input.credentialId);
      let text: string;
      try {
        text = await response.text();
      } catch {
        // The 401 is the answer that matters: callers inside a transition must see it to drop the credential
        // there, since the queued cleanup only runs after they return.
        if (response.status === 401) return { status: 401, contentType: "", text: "" };
        throw new PlaneError(timedOut ? "timeout" : "network");
      }
      return { status: response.status, contentType: response.headers.get("content-type") ?? "", text };
    } finally {
      clearTimeout(timer);
      deps.signal?.removeEventListener("abort", onAbort);
    }
  }

  return { request };
}

/** Parses a JSON body; a body that is not JSON is a bad response. */
export function parseJson(response: PlaneResponse): unknown {
  try {
    return JSON.parse(response.text);
  } catch {
    throw new PlaneError("bad_response");
  }
}
