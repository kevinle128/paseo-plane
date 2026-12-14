import { chmod, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CredentialFile } from "../server/store";
import { PRUNE_AFTER_MS, createTaskContent } from "../server/task-content";
import { createTurnContextHook } from "../server/turn-context-hook";

const API = "http://localhost:8000";
const CONTENT = "Plane task NT-42: Fix rounding\nLink: x\nSECRET-BODY-TEXT";
const plane = {
  host: API,
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: "wi-42",
  key: "NT-42",
  title: "Fix rounding",
  url: `${API}/vtc/browse/NT-42/`,
};
const credential: CredentialFile = {
  id: "c1",
  origin: API,
  webOrigin: API,
  token: "tok",
  userName: "K",
  createdAt: "2026-12-14T00:00:00.000Z",
};

let dir: string;
let logs: string[];
let signedIn: CredentialFile | null;
let generation = 0;

const request = (agentId: string, metadata: Record<string, unknown> = { plane }) =>
  ({ request: { agent: { id: agentId, metadata } } }) as never;

function hook(content = createTaskContent(dir)) {
  return createTurnContextHook({ currentCredential: async () => signedIn, generation: () => generation, content, log: (m) => logs.push(m) });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "paseo-plane-turn-"));
  logs = [];
  generation = 0;
  signedIn = credential;
  await createTaskContent(dir).writeContent("wi-42", CONTENT, "2026-12-14T00:00:00.000Z", "c1");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("turn context hook", () => {
  it("gives the task on the first turn only", async () => {
    const run = hook();
    expect(await run(request("a1"))).toEqual({ appendUserContext: CONTENT });
    expect(await run(request("a1"))).toEqual({});
  });

  it("does not repeat after a restart (a new hook on the same data dir)", async () => {
    await hook()(request("a1"));
    expect(await hook()(request("a1"))).toEqual({});
  });

  it("keeps the agents apart: each gets the task once, in a file of its own", async () => {
    const run = hook();
    expect(await run(request("a1"))).toEqual({ appendUserContext: CONTENT });
    expect(await run(request("a2"))).toEqual({ appendUserContext: CONTENT });
    expect((await readdir(join(dir, "sent"))).sort()).toEqual(["a1", "a2"]);
    expect((await stat(join(dir, "sent", "a1"))).mode & 0o777).toBe(0o600);
  });

  it("claims the marker before it returns, so a turn the host gave up on is not repeated", async () => {
    // The host stops waiting after 2 seconds but cannot stop the handler; the claim is already on disk.
    const slow = createTaskContent(dir);
    const original = slow.readContent;
    slow.readContent = async (id, credentialId) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return original(id, credentialId);
    };
    await hook(slow)(request("a1"));
    expect(await hook()(request("a1"))).toEqual({});
  });

  it("sends the text once when a second turn starts while the first handler is still pending", async () => {
    const slow = createTaskContent(dir);
    const original = slow.readContent;
    let first = true;
    slow.readContent = async (id, credentialId) => {
      // Only the first handler is slow: the host has stopped waiting for it and the next turn has begun.
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return original(id, credentialId);
    };
    const run = hook(slow);
    const pending = run(request("a1"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await run(request("a1"));
    const firstResult = await pending;
    const sent = [firstResult, second].filter((result) => result.appendUserContext !== undefined);
    expect(sent).toHaveLength(1);
  });

  it("lets exactly one of many parallel turns claim the text", async () => {
    const run = hook();
    const results = await Promise.all(Array.from({ length: 8 }, () => run(request("a1"))));
    expect(results.filter((result) => result.appendUserContext !== undefined)).toHaveLength(1);
  });

  it("sends nothing when a sign out clears the data while the text is being read", async () => {
    const slow = createTaskContent(dir);
    const original = slow.readContent;
    slow.readContent = async (id, credentialId) => {
      const text = await original(id, credentialId);
      generation += 1;
      signedIn = null;
      return text;
    };
    expect(await hook(slow)(request("a1"))).toEqual({});
    expect(await createTaskContent(dir).readMarker("a1")).toBeNull();
  });

  it("returns nothing when the clear happens during the claim", async () => {
    const racing = createTaskContent(dir);
    const claim = racing.claimMarker;
    racing.claimMarker = async (agentId, workItemId) => {
      const won = await claim(agentId, workItemId);
      generation += 1;
      return won;
    };
    expect(await hook(racing)(request("a1"))).toEqual({});
  });

  it("does not send a text that was written for another credential", async () => {
    signedIn = { ...credential, id: "c2" };
    expect(await hook()(request("a1"))).toEqual({});
    expect(await createTaskContent(dir).readMarker("a1")).toBeNull();
  });

  it.each([
    ["no metadata", {}],
    ["invalid metadata", { plane: { key: "NT-1" } }],
    ["another host", { plane: { ...plane, host: "https://other.example.com" } }],
  ])("returns nothing for %s", async (_name, metadata) => {
    expect(await hook()(request("a1", metadata))).toEqual({});
  });

  it("returns nothing when signed out", async () => {
    signedIn = null;
    expect(await hook()(request("a1"))).toEqual({});
  });

  it("returns nothing, logs once and writes no marker when the content file is missing", async () => {
    await rm(join(dir, "tasks"), { recursive: true });
    const run = hook();
    expect(await run(request("a1"))).toEqual({});
    expect(logs).toEqual(["task context missing (agent a1, NT-42)"]);
    await createTaskContent(dir).writeContent("wi-42", CONTENT, "2026-12-14T00:00:00.000Z", "c1");
    expect(await run(request("a1"))).toEqual({ appendUserContext: CONTENT });
  });

  it("returns nothing and does not throw when the marker cannot be written", async () => {
    await writeFile(join(dir, "sent"), "a file where the folder should be");
    expect(await hook()(request("a1"))).toEqual({});
    expect(logs).toEqual(["task context skipped (error)"]);
  });

  it("refuses an agent id that is not a plain token", async () => {
    expect(await hook()(request("../escape"))).toEqual({});
  });

  it("never logs the content", async () => {
    await hook()(request("a1"));
    await hook()(request("a1"));
    expect(JSON.stringify(logs)).not.toContain("SECRET-BODY-TEXT");
    expect(logs).toEqual(["task context sent (agent a1, NT-42)"]);
  });
});

describe("task content files", () => {
  it("clears the task texts and keeps the markers", async () => {
    const content = createTaskContent(dir);
    await content.claimMarker("a1", "wi-42");
    await content.clearTasks();
    expect(await content.readContent("wi-42", "c1")).toBeNull();
    expect(await content.readMarker("a1")).toBe("wi-42");
  });

  it("removes files older than 90 days at prune", async () => {
    const content = createTaskContent(dir);
    await content.claimMarker("old", "wi-1");
    await content.claimMarker("new", "wi-2");
    const old = new Date(Date.now() - PRUNE_AFTER_MS - 60_000);
    await utimes(join(dir, "sent", "old"), old, old);
    await utimes(join(dir, "tasks", "wi-42.json"), old, old);
    await content.prune(Date.now());
    expect(await readdir(join(dir, "sent"))).toEqual(["new"]);
    expect(await readdir(join(dir, "tasks"))).toEqual([]);
  });

  it("treats an empty marker as a claim that is still being written", async () => {
    const content = createTaskContent(dir);
    await writeFile(join(dir, "sent", "a1"), "").catch(async () => {
      await content.claimMarker("a0", "x");
      await writeFile(join(dir, "sent", "a1"), "");
    });
    expect(await content.claimMarker("a1", "wi-42")).toBe(false);
  });

  it("lets one of two overlapping claims replace the marker of another task", async () => {
    const content = createTaskContent(dir);
    await content.claimMarker("a1", "wi-old");
    const results = await Promise.all([content.claimMarker("a1", "wi-42"), content.claimMarker("a1", "wi-42")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await content.readMarker("a1")).toBe("wi-42");
  });

  it("reads a damaged content file as missing", async () => {
    await writeFile(join(dir, "tasks", "wi-42.json"), "{broken");
    await chmod(join(dir, "tasks", "wi-42.json"), 0o600);
    expect(await createTaskContent(dir).readContent("wi-42", "c1")).toBeNull();
  });
});
