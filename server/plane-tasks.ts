import { z } from "zod";
import type { PluginAttachmentItem, PluginAttachmentPaneSearchInput } from "@getpaseo/plugin";
import {
  NO_PROJECT_TEXT,
  NO_SUCH_TASK_TEXT,
  PLANE_UNREACHABLE_TEXT,
  SEARCH_AGAIN_TEXT,
  SIGN_IN_REQUIRED_TEXT,
  WORKSPACE_NEEDED_TEXT,
} from "../shared/messages";
import type { PlaneMetadata } from "../shared/plane-metadata";
import { TASK_RESOURCE_TYPE } from "../shared/tasks";
import { readRemote } from "./git-remote";
import { htmlToText } from "./html-text";
import { PlaneError, parseJson, type PlaneClient } from "./plane-client";
import type { CredentialFile } from "./store";
import type { TaskContent } from "./task-content";

const LOOKUP_CACHE_MS = 30_000;
const MAX_ITEMS_PER_PROJECT = 500;
// A server that keeps answering "more" with empty pages must not keep the picker busy forever.
const MAX_PAGES_PER_PROJECT = 20;
const MAX_DESCRIPTION_CHARS = 20_000;
// A project identifier, a hyphen and the task number. Nothing else reaches a request.
const KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_]{0,31})-(\d{1,9})$/;
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

const Project = z.object({
  workspace_slug: z.string(),
  project_id: z.string(),
  identifier: z.string(),
  name: z.string().optional(),
});
type Project = z.infer<typeof Project>;

const State = z.object({ name: z.string(), group: z.string() });

const WorkItem = z.object({
  id: z.string(),
  name: z.string(),
  sequence_id: z.number(),
  // Without `expand=state` Plane sends the state id; the plugin always asks for the expanded object.
  state: z.union([State, z.string(), z.null()]).optional(),
  description_html: z.string().nullish(),
});

const WorkItemPage = z.object({
  results: z.array(WorkItem),
  next_cursor: z.string().nullish(),
  next_page_results: z.boolean().nullish(),
});

interface TaskRecord {
  /** The credential that was current when the task was listed. */
  credentialId: string;
  slug: string;
  projectId: string;
  identifier: string;
  key: string;
  title: string;
  url: string;
  stateName: string;
  descriptionHtml: string;
}

export interface PlaneTasksDeps {
  client: PlaneClient;
  currentCredential(): Promise<CredentialFile | null>;
  content: Pick<TaskContent, "writeContent" | "clearTasks">;
  now(): number;
  log(message: string): void;
  readRemote?: (cwd: string | null) => Promise<string | null>;
}

/** The text of the first turn: a header the agent can rely on, then the description as plain text. */
export function buildTaskContent(workItemId: string, task: Omit<TaskRecord, "descriptionHtml" | "credentialId">, descriptionHtml: string): string {
  let description = htmlToText(descriptionHtml);
  if (description.length > MAX_DESCRIPTION_CHARS) {
    description = `${description.slice(0, MAX_DESCRIPTION_CHARS)}\n(cut; read the rest with get_plane_task)`;
  }
  return [
    `Plane task ${task.key}: ${task.title}`,
    `Link: ${task.url}`,
    `State: ${task.stateName}`,
    `Plane work item id: ${workItemId} (workspace ${task.slug}, project ${task.identifier})`,
    "",
    description,
  ].join("\n").trimEnd();
}

/** The credential is gone or replaced: the caller must sign in again. */
class SignInRequiredError extends Error {
  constructor() {
    super(SIGN_IN_REQUIRED_TEXT);
    this.name = "SignInRequiredError";
  }
}

export function createPlaneTasks(deps: PlaneTasksDeps) {
  const remoteOf = deps.readRemote ?? ((cwd: string | null) => readRemote(cwd));
  const lookupCache = new Map<string, { at: number; projects: Project[] }>();
  // Filled by the search that showed the item, so a pick needs no second lookup.
  const tasks = new Map<string, TaskRecord>();
  // Link writes that have not finished; a clear waits for them so no file appears after it.
  const writes = new Set<Promise<void>>();
  // Counts the clears, so a link that a clear overlapped can tell that its file is gone.
  let clears = 0;
  // The clear that is still deleting task files; a link waits for it, so the deletion cannot take its new file.
  let clearing: Promise<void> = Promise.resolve();

  /** Stops a search that a clear overlapped. */
  function ensureSame(clearsAtStart: number): void {
    if (clears !== clearsAtStart) throw new SignInRequiredError();
  }

  async function credential(): Promise<CredentialFile> {
    const current = await deps.currentCredential();
    if (!current) throw new SignInRequiredError();
    return current;
  }

  /** The parsed body of a 200 answer. With `missingIsNull`, a 404 gives `null` instead of an error. */
  async function get(credentialFile: CredentialFile, url: string, missingIsNull = false): Promise<unknown> {
    let response;
    try {
      response = await deps.client.request({
        url,
        method: "GET",
        headers: { "X-Api-Key": credentialFile.token },
        credentialId: credentialFile.id,
      });
    } catch (error) {
      deps.log(`plane request failed (${error instanceof PlaneError ? error.kind : "unknown"})`);
      throw new Error(PLANE_UNREACHABLE_TEXT);
    }
    // A 401 has already removed the credential through the client's callback.
    if (response.status === 401) throw new SignInRequiredError();
    if (response.status === 404 && missingIsNull) return null;
    if (response.status !== 200) {
      deps.log(`plane request failed (HTTP ${response.status})`);
      throw new Error(PLANE_UNREACHABLE_TEXT);
    }
    try {
      return parseJson(response);
    } catch {
      throw new Error(PLANE_UNREACHABLE_TEXT);
    }
  }

  // clearsAtStart is the generation read before the credential: a clear after that read already dropped the cache.
  async function projectsFor(credentialFile: CredentialFile, remote: string, clearsAtStart: number): Promise<Project[]> {
    ensureSame(clearsAtStart);
    // Keyed by credential: another account on the same Plane may see other projects.
    const cacheKey = `${credentialFile.id}\n${credentialFile.origin}\n${remote}`;
    const cached = lookupCache.get(cacheKey);
    if (cached && deps.now() - cached.at < LOOKUP_CACHE_MS) return cached.projects;
    const body = await get(
      credentialFile,
      `${credentialFile.origin}/api/v1/users/me/repository-projects/?remote=${encodeURIComponent(remote)}`,
    );
    const parsed = z.array(Project).safeParse(body);
    if (!parsed.success) throw new Error(PLANE_UNREACHABLE_TEXT);
    // A clear during the request dropped the cache; the answer of the old session must not refill it.
    if (clears === clearsAtStart) lookupCache.set(cacheKey, { at: deps.now(), projects: parsed.data });
    return parsed.data;
  }

  function listUrl(credentialFile: CredentialFile, project: Project, query: string, cursor: string | null): string {
    const base = `${credentialFile.origin}/api/v1/workspaces/${encodeURIComponent(project.workspace_slug)}/projects/${encodeURIComponent(project.project_id)}/work-items/`;
    const parts = ["state_group=backlog,unstarted,started"];
    if (query !== "") parts.push(`search=${encodeURIComponent(query)}`);
    parts.push("expand=state", "per_page=100");
    if (cursor) parts.push(`cursor=${encodeURIComponent(cursor)}`);
    return `${base}?${parts.join("&")}`;
  }

  async function projectItems(credentialFile: CredentialFile, project: Project, query: string, clearsAtStart: number) {
    const items: z.infer<typeof WorkItem>[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let pages = 1; ; pages += 1) {
      // A clear since the search began: the old credential sends no further request.
      ensureSame(clearsAtStart);
      const body = await get(credentialFile, listUrl(credentialFile, project, query, cursor));
      const page = WorkItemPage.safeParse(body);
      if (!page.success) throw new Error(PLANE_UNREACHABLE_TEXT);
      items.push(...page.data.results);
      if (items.length >= MAX_ITEMS_PER_PROJECT) {
        if (page.data.next_page_results) deps.log(`task list cut at ${MAX_ITEMS_PER_PROJECT} items for a project`);
        return items.slice(0, MAX_ITEMS_PER_PROJECT);
      }
      if (!page.data.next_page_results || !page.data.next_cursor) return items;
      if (seen.has(page.data.next_cursor) || pages >= MAX_PAGES_PER_PROJECT) {
        deps.log("task list paging stopped for a project");
        return items;
      }
      seen.add(page.data.next_cursor);
      cursor = page.data.next_cursor;
    }
  }

  function toRecord(credentialFile: CredentialFile, project: Project, item: z.infer<typeof WorkItem>): TaskRecord {
    const key = `${project.identifier}-${item.sequence_id}`;
    const state = item.state !== null && typeof item.state === "object" ? item.state : null;
    return {
      credentialId: credentialFile.id,
      slug: project.workspace_slug,
      projectId: project.project_id,
      identifier: project.identifier,
      key,
      title: item.name,
      url: `${credentialFile.webOrigin}/${project.workspace_slug}/browse/${key}/`,
      stateName: state?.name ?? "",
      descriptionHtml: item.description_html ?? "",
    };
  }

  async function search(input: PluginAttachmentPaneSearchInput): Promise<{ items: PluginAttachmentItem[] }> {
    const clearsAtStart = clears;
    const credentialFile = await credential();
    const remote = await remoteOf(input.cwd);
    if (!remote) throw new Error(NO_PROJECT_TEXT);
    // A clear while the credential or the remote was read: the old session must not reach Plane or the cache.
    if (clears !== clearsAtStart) throw new SignInRequiredError();
    const projects = await projectsFor(credentialFile, remote, clearsAtStart);
    if (projects.length === 0) throw new Error(NO_PROJECT_TEXT);

    const items: PluginAttachmentItem[] = [];
    const records = new Map<string, TaskRecord>();
    let answered = 0;
    let failure: unknown;
    for (const project of projects) {
      let listed;
      try {
        listed = await projectItems(credentialFile, project, input.query.trim(), clearsAtStart);
      } catch (error) {
        // A 401 ends the search: the rows of the projects before it are dropped with it.
        if (error instanceof SignInRequiredError) throw error;
        // One project the user cannot read must not hide the others.
        failure = error;
        continue;
      }
      answered += 1;
      for (const item of listed) {
        const record = toRecord(credentialFile, project, item);
        records.set(item.id, record);
        items.push({
          id: item.id,
          identifier: record.key,
          title: item.name,
          url: record.url,
          text: "",
          resourceType: TASK_RESOURCE_TYPE,
          group: project.identifier,
          icon: "circle-dot",
          ...(item.state !== null && typeof item.state === "object"
            ? { status: { label: item.state.name, tone: item.state.group === "started" ? "running" : "neutral" } }
            : {}),
        });
      }
    }
    if (answered === 0 && failure) throw failure;
    // The listing took a while: when the credential changed meanwhile (sign out, another account), nothing of it
    // may be shown or kept. The generation is read after the credential, so a clear that starts during that read
    // is seen too.
    const current = await deps.currentCredential();
    if (clears !== clearsAtStart || current?.id !== credentialFile.id) throw new SignInRequiredError();
    for (const [id, record] of records) tasks.set(id, record);
    return { items };
  }

  /**
   * The work item id of a key such as NT-267, for a repository's projects. Plane answers a key directly, so the
   * task need not be open. The record is kept like a pick, so `link` can take the id.
   */
  async function resolve(input: { key: string; workspaceSlug?: string; cwd: string | null }): Promise<string> {
    const parts = KEY_PATTERN.exec(input.key.trim());
    if (!parts) throw new Error(NO_SUCH_TASK_TEXT);
    const identifier = parts[1]!.toUpperCase();
    const sequence = Number(parts[2]);
    const clearsAtStart = clears;
    const credentialFile = await credential();
    const remote = await remoteOf(input.cwd);
    if (!remote) throw new Error(NO_PROJECT_TEXT);
    ensureSame(clearsAtStart);
    const projects = await projectsFor(credentialFile, remote, clearsAtStart);
    if (projects.length === 0) throw new Error(NO_PROJECT_TEXT);
    const matching = projects.filter(
      (project) => project.identifier.toUpperCase() === identifier && (!input.workspaceSlug || project.workspace_slug === input.workspaceSlug),
    );
    if (matching.length === 0) throw new Error(NO_SUCH_TASK_TEXT);
    if (matching.length > 1) throw new Error(WORKSPACE_NEEDED_TEXT);
    const project = matching[0]!;
    const body = await get(
      credentialFile,
      `${credentialFile.origin}/api/v1/workspaces/${encodeURIComponent(project.workspace_slug)}/work-items/${project.identifier}-${sequence}/?expand=state`,
      true,
    );
    if (body === null) throw new Error(NO_SUCH_TASK_TEXT);
    const parsed = WorkItem.safeParse(body);
    if (!parsed.success) throw new Error(PLANE_UNREACHABLE_TEXT);
    const current = await deps.currentCredential();
    if (clears !== clearsAtStart || current?.id !== credentialFile.id) throw new SignInRequiredError();
    tasks.set(parsed.data.id, toRecord(credentialFile, project, parsed.data));
    return parsed.data.id;
  }

  async function link(workItemId: string): Promise<PlaneMetadata> {
    const clearsAtStart = clears;
    const credentialFile = await credential();
    const task = tasks.get(workItemId);
    if (!task) throw new Error(SEARCH_AGAIN_TEXT);
    // A task listed for another account is not this account's task.
    if (task.credentialId !== credentialFile.id) throw new Error(SEARCH_AGAIN_TEXT);
    const { descriptionHtml, credentialId, ...header } = task;
    const text = buildTaskContent(workItemId, header, descriptionHtml);
    await clearing;
    // A clear that ran while this link read the credential has already deleted the files: writing now would bring
    // back the task text of the account that signed out.
    if (clears !== clearsAtStart) throw new SignInRequiredError();
    const write = deps.content.writeContent(workItemId, text, new Date(deps.now()).toISOString(), credentialId);
    const tracked = write.then(
      () => undefined,
      () => undefined,
    );
    writes.add(tracked);
    try {
      await write;
    } catch {
      deps.log("task content could not be written");
      throw new Error(PLANE_UNREACHABLE_TEXT);
    } finally {
      writes.delete(tracked);
    }
    // A sign out or a 401 during the write removed the file: the pane must not count as linked without its text.
    // The generation is read after the credential, so a clear that starts during that read is seen too.
    const current = await deps.currentCredential();
    if (clears !== clearsAtStart || current?.id !== credentialFile.id) throw new SignInRequiredError();
    return {
      host: credentialFile.origin,
      workspace_slug: task.slug,
      project_id: task.projectId,
      work_item_id: workItemId,
      key: task.key,
      title: task.title,
      url: task.url,
    };
  }

  async function state(input: { host: string; workItemId: string; slug: string; projectId: string }) {
    const credentialFile = await credential();
    // A task linked on another Plane is not read from this one, even when the ids match.
    if (input.host !== credentialFile.origin) throw new Error(PLANE_UNREACHABLE_TEXT);
    if (![input.workItemId, input.slug, input.projectId].every((part) => SAFE_SEGMENT.test(part))) {
      throw new Error(PLANE_UNREACHABLE_TEXT);
    }
    const body = await get(
      credentialFile,
      `${credentialFile.origin}/api/v1/workspaces/${input.slug}/projects/${input.projectId}/work-items/${input.workItemId}/?expand=state`,
    );
    const parsed = WorkItem.safeParse(body);
    if (!parsed.success) throw new Error(PLANE_UNREACHABLE_TEXT);
    const current = parsed.data.state !== null && typeof parsed.data.state === "object" ? parsed.data.state : null;
    return { title: parsed.data.name, stateName: current?.name ?? "", stateGroup: current?.group ?? "" };
  }

  /**
   * Drops what was cached from Plane: on sign out and when a credential goes. The task files go after the link
   * writes that are still running, so none appears after the clear.
   */
  async function clear(): Promise<void> {
    clears += 1;
    lookupCache.clear();
    tasks.clear();
    const run = clearing.then(async () => {
      await Promise.all([...writes]);
      await deps.content.clearTasks();
    });
    clearing = run.catch(() => undefined);
    await run;
  }

  /** Counts the clears: a change tells a holder of old Plane data that the account may have changed. */
  const generation = () => clears;

  return { search, resolve, link, state, clear, generation };
}

export type PlaneTasks = ReturnType<typeof createPlaneTasks>;
