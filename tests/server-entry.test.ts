import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";

// An older Paseo host ships a plugin package without the pane search schema. The plugin must still start there:
// a search handler without an input schema makes the host exit on the first search.

let dataDir: string;
const previousDataDir = process.env.PASEO_PLANE_DATA_DIR;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "paseo-plane-entry-"));
  process.env.PASEO_PLANE_DATA_DIR = dataDir;
  vi.resetModules();
});

afterEach(async () => {
  vi.doUnmock("@getpaseo/plugin");
  vi.restoreAllMocks();
  if (previousDataDir === undefined) delete process.env.PASEO_PLANE_DATA_DIR;
  else process.env.PASEO_PLANE_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

function fakeServer() {
  const handled: string[] = [];
  const server = {
    registerSettings: () => ({
      read: async () => ({ status: "missing" }),
      subscribe: () => () => undefined,
    }),
    handle: (rpc: { name: string }) => {
      handled.push(rpc.name);
    },
    addHook: () => () => undefined,
  };
  return { server: server as unknown as PluginServerContext, handled };
}

async function start() {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { default: contribute } = await import("../index.server");
  const { server, handled } = fakeServer();
  const dispose = contribute(server);
  return { handled, dispose, errors };
}

describe("server entry", () => {
  it("leaves the task search out and keeps the other handlers on a host without the pane search schema", async () => {
    vi.doMock("@getpaseo/plugin", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      PluginAttachmentPaneSearchInputSchema: undefined,
    }));
    const { handled, dispose, errors } = await start();
    expect(handled).not.toContain("tasks.search");
    expect(handled).toEqual(expect.arrayContaining(["account.status", "account.login", "account.cancel", "account.logout", "skills.get", "tasks.link", "tasks.state"]));
    expect(errors).toHaveBeenCalledWith("the task search needs a newer Paseo; update Paseo on this host");
    expect(() => dispose()).not.toThrow();
  });

  it("registers the task search on a host with the pane search schema", async () => {
    const { handled, dispose, errors } = await start();
    expect(handled).toContain("tasks.search");
    expect(errors).not.toHaveBeenCalledWith("the task search needs a newer Paseo; update Paseo on this host");
    dispose();
  });
});
