import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLinkTool, LINK_TOOL_NAME } from "../server/link-tool";
import type { CredentialFile } from "../server/store";
import { createTaskContent, type TaskContent } from "../server/task-content";
import {
  LINK_FAILED_TEXT,
  NOT_YOUR_PANE_TEXT,
  NO_SUCH_TASK_TEXT,
  PLANE_UNREACHABLE_TEXT,
  SIGN_IN_REQUIRED_TEXT,
  linkedHint,
} from "../shared/messages";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";

const credential: CredentialFile = {
  id: "cred-1",
  origin: "https://plane.example.com",
  webOrigin: "https://plane.example.com",
  token: "plane_api_secret_token",
  userName: "Kevin",
  createdAt: "2026-12-14T00:00:00.000Z",
};

const plane = (key: string, id: string): PlaneMetadata => ({
  host: credential.origin,
  workspace_slug: "vtc",
  project_id: "p-1",
  work_item_id: id,
  key,
  title: `Title of ${key}`,
  url: `${credential.webOrigin}/vtc/browse/${key}/`,
});

const PARENT_LABEL = "paseo.parent-agent-id";

interface FakeAgent {
  cwd?: string;
  labels: Record<string, string | undefined>;
  metadata: Record<string, unknown>;
}

let dir: string;
let content: TaskContent;
let agents: Map<string, FakeAgent>;
let signedIn: CredentialFile | null;
let setMetadataFails: boolean;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;
let tool: ReturnType<typeof createLinkTool>;
let resolve: ReturnType<typeof vi.fn>;
let link: ReturnType<typeof vi.fn>;
let beforeSecondRefresh: ((id: string) => void) | null;

const TASKS: Record<string, PlaneMetadata> = { "NT-267": plane("NT-267", "wi-267"), "NT-8": plane("NT-8", "wi-8") };

beforeEach(async () => {
  tool = undefined as never;
  dir = await mkdtemp(join(tmpdir(), "paseo-plane-tool-"));
  content = createTaskContent(dir);
  agents = new Map([
    ["caller", { labels: {}, metadata: {} }],
    ["child", { cwd: "/child-repo", labels: { [PARENT_LABEL]: "caller" }, metadata: {} }],
    ["stranger", { labels: { [PARENT_LABEL]: "someone-else" }, metadata: {} }],
    ["user-pane", { labels: {}, metadata: {} }],
  ]);
  signedIn = credential;
  setMetadataFails = false;
  beforeSecondRefresh = null;
  log = vi.fn<(message: string) => void>();
  resolve = vi.fn(async ({ key }: { key: string }) => {
    const found = TASKS[key.trim().toUpperCase()];
    if (!found) throw new Error(NO_SUCH_TASK_TEXT);
    return found.work_item_id;
  });
  link = vi.fn(async (workItemId: string) => {
    const found = Object.values(TASKS).find((task) => task.work_item_id === workItemId)!;
    await content.writeContent(workItemId, `Plane task ${found.key}: ${found.title}\nLink: ${found.url}\n\nDo the thing.`, "2026-12-15T00:00:00.000Z", credential.id);
    return found;
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function paseo() {
  return {
    agents: {
      ref: (id: string) => {
        let refreshes = 0;
        return {
          refresh: async () => {
            refreshes += 1;
            if (refreshes === 2) beforeSecondRefresh?.(id);
            const agent = agents.get(id);
            return agent ? { agent: { id, cwd: agent.cwd, labels: agent.labels, metadata: agent.metadata } } : null;
          },
          setMetadata: async (patch: Record<string, unknown>) => {
            if (setMetadataFails) throw new Error("rejected");
            const agent = agents.get(id)!;
            agent.metadata = { ...agent.metadata, ...patch };
          },
        };
      },
    },
  };
}

async function run(input: Record<string, unknown>, caller = "caller") {
  tool ??= createLinkTool({
    tasks: { resolve, link } as never,
    content,
    currentCredential: async () => signedIn,
    ready: async () => undefined,
    log,
  });
  const parsed = tool.input.parse(input);
  return tool.execute(parsed, {
    agent: { id: caller, cwd: "/repo", metadata: {} } as never,
    paseo: paseo() as never,
    signal: new AbortController().signal,
  });
}

describe("link_plane_task", () => {
  it("has the documented name", () => {
    expect(LINK_TOOL_NAME).toBe("link_plane_task");
  });

  it("links the calling pane, writes the same metadata as the picker and returns the task text", async () => {
    const result = await run({ key: "NT-267" });
    expect(result.isError).toBeFalsy();
    expect(readPlaneMetadata(agents.get("caller")!.metadata as never)).toEqual(TASKS["NT-267"]);
    expect(result.text).toContain("Plane task NT-267: Title of NT-267");
    expect(result.text).toContain("Do the thing.");
    expect(resolve).toHaveBeenCalledWith({ key: "NT-267", workspaceSlug: undefined, cwd: "/repo" });
  });

  it("writes the marker so the turn hook does not send the text again", async () => {
    await run({ key: "NT-267" });
    expect(await content.readMarker("caller")).toBe("wi-267");
  });

  it("passes workspace_slug on", async () => {
    await run({ key: "NT-267", workspace_slug: "vtc" });
    expect(resolve).toHaveBeenCalledWith({ key: "NT-267", workspaceSlug: "vtc", cwd: "/repo" });
  });

  it("succeeds without a second write when the same key comes again", async () => {
    agents.get("caller")!.metadata = { plane: TASKS["NT-267"] };
    const result = await run({ key: "nt-267" });
    expect(result.isError).toBeFalsy();
    expect(result.text).toContain("Plane task NT-267");
    expect(link).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("refuses another key with the text of the picker and calls Plane not at all", async () => {
    agents.get("caller")!.metadata = { plane: TASKS["NT-267"] };
    const result = await run({ key: "NT-8" });
    expect(result).toEqual({ isError: true, text: linkedHint("NT-267") });
    expect(resolve).not.toHaveBeenCalled();
    expect((agents.get("caller")!.metadata.plane as PlaneMetadata).key).toBe("NT-267");
  });

  it("links one task only when two calls run together", async () => {
    const [first, second] = await Promise.all([run({ key: "NT-267" }), run({ key: "NT-8" })]);
    const results = [first, second];
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    expect((agents.get("caller")!.metadata.plane as PlaneMetadata).key).toBe("NT-267");
  });

  it("refuses a workspace other than the one of the linked task, even with the same key", async () => {
    agents.get("caller")!.metadata = { plane: TASKS["NT-267"] };
    const result = await run({ key: "NT-267", workspace_slug: "other" });
    expect(result).toEqual({ isError: true, text: linkedHint("NT-267") });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("keeps a task that a person picked while Plane answered", async () => {
    beforeSecondRefresh = (id) => {
      agents.get(id)!.metadata = { plane: TASKS["NT-8"] };
    };
    const result = await run({ key: "NT-267" });
    expect(result).toEqual({ isError: true, text: linkedHint("NT-8") });
    expect((agents.get("caller")!.metadata.plane as PlaneMetadata).key).toBe("NT-8");
  });

  it("returns the text of an unknown key", async () => {
    const result = await run({ key: "NT-999" });
    expect(result).toEqual({ isError: true, text: NO_SUCH_TASK_TEXT });
    expect(agents.get("caller")!.metadata.plane).toBeUndefined();
  });

  it("returns the sign-in text when nobody is signed in", async () => {
    resolve.mockRejectedValue(new Error(SIGN_IN_REQUIRED_TEXT));
    expect(await run({ key: "NT-267" })).toEqual({ isError: true, text: SIGN_IN_REQUIRED_TEXT });
  });

  it("returns the not-reachable text", async () => {
    resolve.mockRejectedValue(new Error(PLANE_UNREACHABLE_TEXT));
    expect(await run({ key: "NT-267" })).toEqual({ isError: true, text: PLANE_UNREACHABLE_TEXT });
  });

  it("does not leak an unexpected error and leaves the pane unlinked when the write fails", async () => {
    setMetadataFails = true;
    const result = await run({ key: "NT-267" });
    expect(result).toEqual({ isError: true, text: LINK_FAILED_TEXT });
    expect(agents.get("caller")!.metadata.plane).toBeUndefined();
    expect(await content.readMarker("caller")).toBeNull();
  });

  it("hides an unknown error behind a fixed text", async () => {
    resolve.mockRejectedValue(new Error("boom plane_api_secret_token"));
    const result = await run({ key: "NT-267" });
    expect(result).toEqual({ isError: true, text: LINK_FAILED_TEXT });
    expect(JSON.stringify(log.mock.calls)).not.toContain("plane_api_secret_token");
  });
});

describe("link_plane_task for a pane the caller created", () => {
  it("links the child and leaves the caller alone", async () => {
    const result = await run({ key: "NT-267", agent_id: "child" });
    expect(result.isError).toBeFalsy();
    expect(readPlaneMetadata(agents.get("child")!.metadata as never)).toEqual(TASKS["NT-267"]);
    expect(agents.get("caller")!.metadata.plane).toBeUndefined();
    expect(result.text).toContain("child");
    expect(result.text).toContain("NT-267");
  });

  it("looks the task up in the repository of the child, not of the caller", async () => {
    await run({ key: "NT-267", agent_id: "child" });
    expect(resolve).toHaveBeenCalledWith({ key: "NT-267", workspaceSlug: undefined, cwd: "/child-repo" });
  });

  it("leaves the marker of the child free, so its first typed turn gets the task text", async () => {
    await run({ key: "NT-267", agent_id: "child" });
    expect(await content.readMarker("child")).toBeNull();
    expect(await content.readMarker("caller")).toBeNull();
  });

  it("refuses a pane that another agent created", async () => {
    expect(await run({ key: "NT-267", agent_id: "stranger" })).toEqual({ isError: true, text: NOT_YOUR_PANE_TEXT });
    expect(agents.get("stranger")!.metadata.plane).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("refuses a pane that a person opened", async () => {
    expect(await run({ key: "NT-267", agent_id: "user-pane" })).toEqual({ isError: true, text: NOT_YOUR_PANE_TEXT });
  });

  it("refuses an agent that does not exist with the same text", async () => {
    expect(await run({ key: "NT-267", agent_id: "ghost" })).toEqual({ isError: true, text: NOT_YOUR_PANE_TEXT });
  });

  it("keeps one task per child", async () => {
    agents.get("child")!.metadata = { plane: TASKS["NT-8"] };
    expect(await run({ key: "NT-267", agent_id: "child" })).toEqual({ isError: true, text: linkedHint("NT-8") });
  });

  it("takes the same key on the child again as a success", async () => {
    agents.get("child")!.metadata = { plane: TASKS["NT-267"] };
    const result = await run({ key: "NT-267", agent_id: "child" });
    expect(result.isError).toBeFalsy();
    expect(link).not.toHaveBeenCalled();
  });

  it("treats the id of the caller as the caller", async () => {
    await run({ key: "NT-267", agent_id: "caller" });
    expect(await content.readMarker("caller")).toBe("wi-267");
  });
});
