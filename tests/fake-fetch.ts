import { vi } from "vitest";

export interface FakeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export type FakeReply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A `fetch` that answers from `handler` and records every request. */
export function fakeFetch(handler: (request: FakeRequest) => FakeReply | Promise<FakeReply>) {
  const calls: FakeRequest[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const raw = typeof init?.body === "string" ? init.body : undefined;
    const request: FakeRequest = {
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: raw === undefined ? undefined : JSON.parse(raw),
    };
    calls.push(request);
    const reply = await handler(request);
    if (reply instanceof Error) throw reply;
    const text = reply.body === undefined ? "" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
    return new Response(reply.status === 204 || reply.status === 202 ? null : text, {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  });
  return { fetch: fn as unknown as typeof fetch, calls, mock: fn };
}
