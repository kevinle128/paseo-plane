import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginAttachmentPaneSearchInputSchema, PluginAttachmentSearchPayloadSchema } from "@getpaseo/plugin";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPlaneClient } from "../server/plane-client";
import { createPlaneTasks, type PlaneTasks } from "../server/plane-tasks";
import type { CredentialFile } from "../server/store";
import { createTaskContent } from "../server/task-content";
import {
  NO_PROJECT_TEXT,
  NO_SUCH_TASK_TEXT,
  PLANE_UNREACHABLE_TEXT,
  SEARCH_AGAIN_TEXT,
  SIGN_IN_REQUIRED_TEXT,
  WORKSPACE_NEEDED_TEXT,
} from "../shared/messages";
import { fakeFetch, type FakeReply, type FakeRequest } from "./fake-fetch";

const API = "http://localhost:8000";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const WEB = "http://localhost:3000";
const TOKEN = "plane_api_secret_token";
const credential: CredentialFile = {
  id: "cred-1",
  origin: API,
  webOrigin: WEB,
  token: TOKEN,
  userName: "Kevin",
  createdAt: "2026-12-14T00:00:00.000Z",
};
const project = { workspace_slug: "vtc", project_id: "p-1", identifier: "NT", name: "Nine Tails" };
const LIST = "/api/v1/workspaces/vtc/projects/p-1/work-items/";

const workItem = (n: number, state = { name: "Todo", group: "unstarted" }, extra: Record<string, unknown> = {}) => ({
  id: `wi-${n}`,
  name: `Task ${n}`,
  sequence_id: n,
  state,
  description_html: `<p>Do <b>thing</b> ${n}</p>`,
  ...extra,
});

let dir: string;
let now: number;
let signedIn: CredentialFile | null;
let logs: string[];
let tasks: PlaneTasks;
let calls: FakeRequest[];

function setup(
  routes: (request: FakeRequest, url: URL) => FakeReply,
  options: { remote?: string | null } = {},
) {
  const fake = fakeFetch((request) => routes(request, new URL(request.url)));
  calls = fake.calls;
  tasks = createPlaneTasks({
    client: createPlaneClient({ fetch: fake.fetch }),
    currentCredential: async () => signedIn,
    content: createTaskContent(dir),
    now: () => now,
    log: (message) => logs.push(message),
    readRemote: async () => (options.remote === undefined ? "git.example.com/vtc/nt" : options.remote),
  });
  return fake;
}

const input = (overrides: Record<string, unknown> = {}) =>
  PluginAttachmentPaneSearchInputSchema.parse({ query: "", workspaceId: "w1", agentId: null, cwd: "/repo", ...overrides });

const normalRoutes = (request: FakeRequest, url: URL): FakeReply => {
  if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project] };
  if (url.pathname === LIST) return { status: 200, body: { results: [workItem(42, { name: "In Progress", group: "started" }), workItem(7)], next_page_results: false } };
  return { status: 404 };
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "paseo-plane-tasks-"));
  now = 1_000_000;
  signedIn = credential;
  logs = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("search", () => {
  it("looks the repository up and lists open tasks with the exact query string", async () => {
    setup(normalRoutes);
    await tasks.search(input({ query: "wallet top" }));
    expect(calls[0]?.url).toBe(`${API}/api/v1/users/me/repository-projects/?remote=git.example.com%2Fvtc%2Fnt`);
    expect(calls[0]?.headers["x-api-key"]).toBe(TOKEN);
    expect(calls[1]?.url).toBe(`${API}${LIST}?state_group=backlog,unstarted,started&search=wallet%20top&expand=state&per_page=100`);
  });

  it("leaves the search parameter out for an empty query", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    expect(calls[1]?.url).toBe(`${API}${LIST}?state_group=backlog,unstarted,started&expand=state&per_page=100`);
  });

  it("maps a work item to a grouped row with a state badge and no attachment text", async () => {
    setup(normalRoutes);
    const result = await tasks.search(input({ agentId: null }));
    expect(PluginAttachmentSearchPayloadSchema.safeParse(result).success).toBe(true);
    expect(result.items).toEqual([
      {
        id: "wi-42",
        identifier: "NT-42",
        title: "Task 42",
        url: `${WEB}/vtc/browse/NT-42/`,
        text: "",
        resourceType: "plane-task",
        group: "NT",
        icon: "circle-dot",
        status: { label: "In Progress", tone: "running" },
      },
      expect.objectContaining({ id: "wi-7", identifier: "NT-7", status: { label: "Todo", tone: "neutral" } }),
    ]);
  });

  it("follows the cursor to a second page", async () => {
    setup((request, url) => {
      if (url.pathname !== LIST) return normalRoutes(request, url);
      return url.searchParams.get("cursor") === "c2"
        ? { status: 200, body: { results: [workItem(2)], next_page_results: false } }
        : { status: 200, body: { results: [workItem(1)], next_cursor: "c2", next_page_results: true } };
    });
    const result = await tasks.search(input());
    expect(result.items.map((item) => item.identifier)).toEqual(["NT-1", "NT-2"]);
    expect(calls[2]?.url).toContain("&cursor=c2");
  });

  it("stops at 500 items per project and logs one line", async () => {
    setup((request, url) => {
      if (url.pathname !== LIST) return normalRoutes(request, url);
      const results = Array.from({ length: 100 }, (_, i) => workItem(i + 1));
      const page = Number(url.searchParams.get("cursor")?.split(":")[1] ?? 0) + 1;
      return { status: 200, body: { results, next_cursor: `100:${page}:0`, next_page_results: true } };
    });
    const result = await tasks.search(input());
    expect(result.items).toHaveLength(500);
    expect(logs.filter((line) => line.includes("cut at 500"))).toHaveLength(1);
  });

  it("lists projects in lookup order", async () => {
    const second = { workspace_slug: "vtc", project_id: "p-2", identifier: "AB", name: "Other" };
    setup((request, url) => {
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project, second] };
      if (url.pathname === LIST) return { status: 200, body: { results: [workItem(1)] } };
      if (url.pathname === "/api/v1/workspaces/vtc/projects/p-2/work-items/") return { status: 200, body: { results: [workItem(9)] } };
      return { status: 404 };
    });
    const result = await tasks.search(input());
    expect(result.items.map((item) => `${item.group}:${item.identifier}`)).toEqual(["NT:NT-1", "AB:AB-9"]);
  });

  it("keeps the other projects when one cannot be read, and fails when none can", async () => {
    const second = { ...project, project_id: "p-2", identifier: "AB" };
    setup((request, url) => {
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project, second] };
      if (url.pathname === LIST) return { status: 403 };
      return { status: 200, body: { results: [workItem(9)] } };
    });
    expect((await tasks.search(input())).items.map((item) => item.identifier)).toEqual(["AB-9"]);
    setup((request, url) => (url.pathname.endsWith("repository-projects/") ? { status: 200, body: [project] } : { status: 500 }));
    await expect(tasks.search(input())).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
  });

  it("caches the repository lookup for 30 seconds", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    now += 29_000;
    await tasks.search(input());
    const lookups = () => calls.filter((call) => call.url.includes("repository-projects")).length;
    expect(lookups()).toBe(1);
    now += 2_000;
    await tasks.search(input());
    expect(lookups()).toBe(2);
  });

  it("asks to sign in when signed out, before any request", async () => {
    signedIn = null;
    setup(normalRoutes);
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(calls).toHaveLength(0);
  });

  it("asks for an admin when the pane has no folder or remote, or the repository is in no project", async () => {
    setup(normalRoutes, { remote: null });
    await expect(tasks.search(input({ cwd: null }))).rejects.toThrow(NO_PROJECT_TEXT);
    expect(calls).toHaveLength(0);
    setup((request, url) => (url.pathname.endsWith("repository-projects/") ? { status: 200, body: [] } : { status: 404 }));
    await expect(tasks.search(input())).rejects.toThrow(NO_PROJECT_TEXT);
  });

  it("maps a 401 to the sign-in text", async () => {
    setup(() => ({ status: 401 }));
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
  });

  it("maps a network failure to the unreachable text without leaking the token", async () => {
    setup(() => new TypeError(`fetch failed ${TOKEN}`) as unknown as FakeReply);
    const error = await tasks.search(input()).catch((e: unknown) => e);
    expect(String((error as Error).message)).toBe(PLANE_UNREACHABLE_TEXT);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });

  it("always sends the saved origin, never an address from the data", async () => {
    const cursor = "https://evil.example/x";
    setup((request, url) => {
      if (url.pathname === LIST && url.searchParams.get("cursor") === null) {
        return { status: 200, body: { results: [workItem(1)], next_cursor: cursor, next_page_results: true } };
      }
      if (url.pathname === LIST) return { status: 200, body: { results: [workItem(2)], next_page_results: false } };
      return normalRoutes(request, url);
    });
    await tasks.search(input());
    const pages = calls.filter((call) => new URL(call.url).pathname === LIST);
    expect(pages).toHaveLength(2);
    expect(new URL(pages[1]!.url).searchParams.get("cursor")).toBe(cursor);
    expect(calls.every((call) => new URL(call.url).origin === API)).toBe(true);
  });

  it("stops paging when the server repeats a cursor on empty pages", async () => {
    setup((request, url) => {
      if (url.pathname === LIST) return { status: 200, body: { results: [], next_cursor: "100:1:0", next_page_results: true } };
      return normalRoutes(request, url);
    });
    expect((await tasks.search(input())).items).toEqual([]);
    expect(calls.filter((call) => new URL(call.url).pathname === LIST)).toHaveLength(2);
  });

  it("does not reuse the project lookup of another account on the same Plane", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    signedIn = { ...credential, id: "cred-2", token: "other_token" };
    await tasks.search(input());
    expect(calls.filter((call) => call.url.includes("repository-projects"))).toHaveLength(2);
  });
});

describe("link", () => {
  it("returns the pane metadata and writes the task content file with mode 0600", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    const plane = await tasks.link("wi-42");
    expect(plane).toEqual({
      host: API,
      workspace_slug: "vtc",
      project_id: "p-1",
      work_item_id: "wi-42",
      key: "NT-42",
      title: "Task 42",
      url: `${WEB}/vtc/browse/NT-42/`,
    });
    const file = join(dir, "tasks", "wi-42.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(await readFile(file, "utf8")) as { workItemId: string; content: string; fetchedAt: string };
    expect(saved.workItemId).toBe("wi-42");
    expect(saved.fetchedAt).toBe(new Date(now).toISOString());
    expect(saved.content).toBe(
      [
        "Plane task NT-42: Task 42",
        `Link: ${WEB}/vtc/browse/NT-42/`,
        "State: In Progress",
        "Plane work item id: wi-42 (workspace vtc, project NT)",
        "",
        "Do thing 42",
      ].join("\n"),
    );
  });

  it("cuts a long description and points to get_plane_task", async () => {
    setup((request, url) =>
      url.pathname === LIST
        ? { status: 200, body: { results: [workItem(1, undefined, { description_html: `<p>${"x".repeat(25_000)}</p>` })] } }
        : normalRoutes(request, url),
    );
    await tasks.search(input());
    await tasks.link("wi-1");
    const saved = JSON.parse(await readFile(join(dir, "tasks", "wi-1.json"), "utf8")) as { content: string };
    expect(saved.content).toContain("x".repeat(20_000));
    expect(saved.content).not.toContain("x".repeat(20_001));
    expect(saved.content.endsWith("(cut; read the rest with get_plane_task)")).toBe(true);
  });

  it("asks to search again when the item is not in memory", async () => {
    setup(normalRoutes);
    await expect(tasks.link("wi-42")).rejects.toThrow(SEARCH_AGAIN_TEXT);
  });

  it("forgets the search results and the lookup on clear", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    tasks.clear();
    await expect(tasks.link("wi-42")).rejects.toThrow(SEARCH_AGAIN_TEXT);
    await tasks.search(input());
    expect(calls.filter((call) => call.url.includes("repository-projects"))).toHaveLength(2);
  });

  it("asks to sign in when signed out", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    signedIn = null;
    await expect(tasks.link("wi-42")).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
  });
});

describe("account switch", () => {
  const other: CredentialFile = { ...credential, id: "cred-2", token: "other_token", userName: "Other" };

  it("shows and keeps nothing of a search that finishes after the credential changed", async () => {
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => (release = resolve));
    const fake = fakeFetch((request) => {
      const url = new URL(request.url);
      if (url.pathname === LIST) return held;
      return normalRoutes(request, url);
    });
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    const search = tasks.search(input());
    await wait(5);
    signedIn = other;
    release({ status: 200, body: { results: [workItem(42)], next_page_results: false } });
    await expect(search).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    await expect(tasks.link("wi-42")).rejects.toThrow(SEARCH_AGAIN_TEXT);
  });

  it("refuses to link a task that was listed for another credential", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    signedIn = other;
    await expect(tasks.link("wi-42")).rejects.toThrow(SEARCH_AGAIN_TEXT);
    await expect(readdir(join(dir, "tasks"))).rejects.toThrow();
  });

  it("tags the task file with the credential id", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    await tasks.link("wi-42");
    const saved = JSON.parse(await readFile(join(dir, "tasks", "wi-42.json"), "utf8")) as { credentialId: string };
    expect(saved.credentialId).toBe("cred-1");
  });

  it("leaves no task file behind when a clear runs while a link is still writing", async () => {
    const real = createTaskContent(dir);
    const slow = {
      ...real,
      writeContent: async (...args: Parameters<typeof real.writeContent>) => {
        await wait(40);
        return real.writeContent(...args);
      },
    };
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: slow,
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    await tasks.search(input());
    const linking = tasks.link("wi-42").catch((error: unknown) => error);
    await wait(5);
    await tasks.clear();
    // The file is gone, so the pane must not be linked: the user picks again after signing in.
    expect(((await linking) as Error).message).toBe(SIGN_IN_REQUIRED_TEXT);
    await expect(readdir(join(dir, "tasks"))).rejects.toThrow();
  });

  it("keeps the file of a link that starts while a clear is still deleting files", async () => {
    const real = createTaskContent(dir);
    const slow = {
      ...real,
      clearTasks: async () => {
        await wait(40);
        return real.clearTasks();
      },
    };
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: slow,
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    const clearing = tasks.clear();
    await tasks.search(input());
    const linked = await tasks.link("wi-42");
    await clearing;
    expect(linked.key).toBe("NT-42");
    // The pane counts as linked, so its text must still be there for the first turn.
    await expect(readFile(join(dir, "tasks", "wi-42.json"), "utf8")).resolves.toContain("NT-42");
  });

  it("writes no task file when a clear finishes while the link reads the credential", async () => {
    let armed = false;
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => {
        const read = signedIn;
        if (armed) {
          armed = false;
          // The sign out clears everything, then a search that still saw the old credential fills the list again.
          await tasks.clear();
          await tasks.search(input());
        }
        return read;
      },
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    await tasks.search(input());
    armed = true;
    await expect(tasks.link("wi-42")).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    await expect(readdir(join(dir, "tasks"))).rejects.toThrow();
  });

  it("refuses a link when a clear starts during its last credential read", async () => {
    let armed = false;
    let reads = 0;
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => {
        const read = signedIn;
        // The first read of a link checks the sign in; the second one follows the write.
        if (armed && ++reads === 2) clearing = tasks.clear();
        return read;
      },
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    let clearing: Promise<void> | undefined;
    await tasks.search(input());
    armed = true;
    await expect(tasks.link("wi-42")).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(reads).toBe(2);
    // The clear must finish before the test removes the folder, and it takes the file the link wrote.
    await clearing;
    await expect(readdir(join(dir, "tasks"))).rejects.toThrow();
  });

  it("keeps no row of a search when a clear starts during its last credential read", async () => {
    let armed = false;
    let reads = 0;
    let clearing: Promise<void> | undefined;
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => {
        const read = signedIn;
        // The first read of a search checks the sign in; the second one follows the listing.
        if (armed && ++reads === 2) clearing = tasks.clear();
        return read;
      },
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    armed = true;
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    await clearing;
    armed = false;
    await expect(tasks.link("wi-42")).rejects.toThrow(SEARCH_AGAIN_TEXT);
  });

  it("sends nothing and caches no lookup when a clear runs while the remote is read", async () => {
    let clearing: Promise<void> | undefined;
    let clearOnRead = true;
    const fake = fakeFetch((request) => normalRoutes(request, new URL(request.url)));
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => {
        if (clearOnRead) {
          clearOnRead = false;
          clearing = tasks.clear();
          await clearing;
        }
        return "git.example.com/vtc/nt";
      },
    });
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(fake.calls).toHaveLength(0);
    // The next search must look the repository up again instead of reusing a lookup of the cleared session.
    await tasks.search(input());
    expect(fake.calls.filter((call) => call.url.includes("repository-projects"))).toHaveLength(1);
  });
});

describe("a clear during a search", () => {
  it("sends no further request with the old credential", async () => {
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => (release = resolve));
    const second = { ...project, project_id: "p-2", identifier: "AB" };
    const fake = fakeFetch((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/users/me/repository-projects/") return held;
      return { status: 200, body: { results: [workItem(1)] } };
    });
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    const search = tasks.search(input());
    await wait(5);
    await tasks.clear();
    release({ status: 200, body: [project, second] });
    await expect(search).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(fake.calls.filter((call) => call.url.includes("work-items"))).toHaveLength(0);
  });

  it("stops between pages", async () => {
    let pages = 0;
    let release: (reply: FakeReply) => void = () => undefined;
    const held = new Promise<FakeReply>((resolve) => (release = resolve));
    const fake = fakeFetch((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project] };
      pages += 1;
      if (pages === 1) return held;
      return { status: 200, body: { results: [workItem(pages)], next_cursor: `c${pages}`, next_page_results: true } };
    });
    tasks = createPlaneTasks({
      client: createPlaneClient({ fetch: fake.fetch }),
      currentCredential: async () => signedIn,
      content: createTaskContent(dir),
      now: () => now,
      log: () => undefined,
      readRemote: async () => "git.example.com/vtc/nt",
    });
    const search = tasks.search(input());
    await wait(5);
    await tasks.clear();
    release({ status: 200, body: { results: [workItem(1)], next_cursor: "c1", next_page_results: true } });
    await expect(search).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(pages).toBe(1);
  });
});

describe("a 401 in the middle of a search", () => {
  it("stops, drops the rows of the projects before it and asks to sign in", async () => {
    const second = { ...project, project_id: "p-2", identifier: "AB" };
    setup((request, url) => {
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project, second] };
      if (url.pathname === LIST) return { status: 200, body: { results: [workItem(1)] } };
      return { status: 401 };
    });
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    await expect(tasks.link("wi-1")).rejects.toThrow(SEARCH_AGAIN_TEXT);
  });

  it("keeps the sign-in error when a later project also fails", async () => {
    const second = { ...project, project_id: "p-2", identifier: "AB" };
    const third = { ...project, project_id: "p-3", identifier: "CD" };
    setup((request, url) => {
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project, second, third] };
      if (url.pathname === LIST) return { status: 200, body: { results: [workItem(1)] } };
      if (url.pathname.includes("/p-2/")) return { status: 401 };
      return { status: 500 };
    });
    await expect(tasks.search(input())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
  });
});

describe("state", () => {
  it("reads the live title and state", async () => {
    setup((request, url) =>
      url.pathname === `${LIST}wi-42/` ? { status: 200, body: workItem(42, { name: "Done", group: "completed" }) } : { status: 404 },
    );
    expect(await tasks.state({ host: API, workItemId: "wi-42", slug: "vtc", projectId: "p-1" })).toEqual({
      title: "Task 42",
      stateName: "Done",
      stateGroup: "completed",
    });
    expect(calls[0]?.url).toBe(`${API}${LIST}wi-42/?expand=state`);
  });

  it("refuses a path segment that is not a plain token", async () => {
    setup(normalRoutes);
    await expect(tasks.state({ host: API, workItemId: "../x", slug: "vtc", projectId: "p-1" })).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
    expect(calls).toHaveLength(0);
  });

  it("does not ask the signed-in Plane about a task linked on another Plane", async () => {
    setup(normalRoutes);
    await expect(tasks.state({ host: "https://other.example.com", workItemId: "wi-42", slug: "vtc", projectId: "p-1" })).rejects.toThrow(
      PLANE_UNREACHABLE_TEXT,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("data dir", () => {
  it("leaves nothing but the task file after a link", async () => {
    setup(normalRoutes);
    await tasks.search(input());
    await tasks.link("wi-7");
    expect(await readdir(join(dir, "tasks"))).toEqual(["wi-7.json"]);
  });
});

describe("resolve", () => {
  const resolveInput = (overrides: Record<string, unknown> = {}) => ({ key: "NT-42", workspaceSlug: undefined, cwd: "/repo", ...overrides });
  const BY_KEY = (key: string) => `/api/v1/workspaces/vtc/work-items/${key}/`;
  const keyRoutes = (request: FakeRequest, url: URL): FakeReply => {
    if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project] };
    if (url.pathname === BY_KEY("NT-42")) return { status: 200, body: workItem(42, { name: "Done", group: "completed" }) };
    if (url.pathname === BY_KEY("NT-7")) return { status: 200, body: workItem(7) };
    return { status: 404, body: { error: "Work item not found" } };
  };

  it("asks Plane for the key directly and lets link use the answer", async () => {
    setup(keyRoutes);
    const workItemId = await tasks.resolve(resolveInput());
    expect(workItemId).toBe("wi-42");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe(`${API}${BY_KEY("NT-42")}?expand=state`);
    expect(calls[1]?.headers["x-api-key"]).toBe(TOKEN);
    const plane = await tasks.link(workItemId);
    expect(plane).toMatchObject({ work_item_id: "wi-42", key: "NT-42", workspace_slug: "vtc", project_id: "p-1" });
  });

  it("finds a task that is no longer open", async () => {
    setup(keyRoutes);
    expect(await tasks.resolve(resolveInput())).toBe("wi-42");
  });

  it("takes a key in lower case and sends it in upper case", async () => {
    setup(keyRoutes);
    expect(await tasks.resolve(resolveInput({ key: " nt-7 " }))).toBe("wi-7");
    expect(calls[1]?.url).toContain(BY_KEY("NT-7"));
  });

  it("refuses a key that Plane does not know", async () => {
    setup(keyRoutes);
    await expect(tasks.resolve(resolveInput({ key: "NT-999" }))).rejects.toThrow(NO_SUCH_TASK_TEXT);
  });

  it.each(["42", "NT_42", "NT-", "NT-4x", "../x-1"])("refuses the malformed key %s without a request", async (key) => {
    setup(keyRoutes);
    await expect(tasks.resolve(resolveInput({ key }))).rejects.toThrow(NO_SUCH_TASK_TEXT);
    expect(calls).toHaveLength(0);
  });

  it("refuses a key of a project the repository does not belong to, without asking for the task", async () => {
    setup(keyRoutes);
    await expect(tasks.resolve(resolveInput({ key: "ZZ-1" }))).rejects.toThrow(NO_SUCH_TASK_TEXT);
    expect(calls).toHaveLength(1);
  });

  it("asks for the workspace when two workspaces have the same project key", async () => {
    setup((request, url) => {
      if (url.pathname === "/api/v1/users/me/repository-projects/") return { status: 200, body: [project, { ...project, workspace_slug: "other", project_id: "p-2" }] };
      return keyRoutes(request, url);
    });
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(WORKSPACE_NEEDED_TEXT);
    expect(await tasks.resolve(resolveInput({ workspaceSlug: "vtc" }))).toBe("wi-42");
  });

  it("refuses when the repository is in no project", async () => {
    setup(keyRoutes, { remote: null });
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(NO_PROJECT_TEXT);
  });

  it("refuses when nobody is signed in", async () => {
    setup(keyRoutes);
    signedIn = null;
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(SIGN_IN_REQUIRED_TEXT);
    expect(calls).toHaveLength(0);
  });

  it("says that Plane is not reachable, also for a server error on the key", async () => {
    setup(() => new Error("down"));
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
    setup((request, url) => (url.pathname === BY_KEY("NT-42") ? { status: 500 } : keyRoutes(request, url)));
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
  });

  it("says that Plane is not reachable when the answer is not a work item", async () => {
    setup((request, url) => (url.pathname === BY_KEY("NT-42") ? { status: 200, body: { nope: true } } : keyRoutes(request, url)));
    await expect(tasks.resolve(resolveInput())).rejects.toThrow(PLANE_UNREACHABLE_TEXT);
  });
});
