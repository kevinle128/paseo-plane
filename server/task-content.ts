import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writePrivateFile } from "./private-file";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const ContentFile = z.object({ workItemId: z.string(), credentialId: z.string(), content: z.string(), fetchedAt: z.string() });

export const PRUNE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

export type TaskContent = ReturnType<typeof createTaskContent>;

/**
 * Local files the turn hook reads, so it needs no network: `tasks/<work item id>.json` holds the task text, and
 * `sent/<agent id>` holds the work item id whose text went to that agent. One file per agent, so agents never
 * share a file. An id that is not a plain token is refused, so no id can leave these directories.
 */
export function createTaskContent(dir: string) {
  const tasksDir = join(dir, "tasks");
  const sentDir = join(dir, "sent");

  const taskFile = (workItemId: string) => (SAFE_ID.test(workItemId) ? join(tasksDir, `${workItemId}.json`) : null);
  const markerFile = (agentId: string) => (SAFE_ID.test(agentId) ? join(sentDir, agentId) : null);
  // Claims of one agent run one after the other: replacing the marker of another task is a read then a write, and
  // two overlapping turns must not both see the old task and both send the new one.
  const claims = new Map<string, Promise<unknown>>();

  async function readText(file: string): Promise<string | null> {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function writeContent(workItemId: string, content: string, fetchedAt: string, credentialId: string): Promise<void> {
    const file = taskFile(workItemId);
    if (!file) throw new Error("invalid work item id");
    await writePrivateFile(file, JSON.stringify({ workItemId, credentialId, content, fetchedAt }));
  }

  /** The task text, only when it was written for this credential. */
  async function readContent(workItemId: string, credentialId: string): Promise<string | null> {
    const file = taskFile(workItemId);
    if (!file) return null;
    const raw = await readText(file);
    if (raw === null) return null;
    try {
      const parsed = ContentFile.safeParse(JSON.parse(raw));
      return parsed.success && parsed.data.workItemId === workItemId && parsed.data.credentialId === credentialId
        ? parsed.data.content
        : null;
    } catch {
      return null;
    }
  }

  /** The work item id whose text was sent to this agent, or `null`. */
  async function readMarker(agentId: string): Promise<string | null> {
    const file = markerFile(agentId);
    if (!file) return null;
    const raw = await readText(file);
    return raw === null ? null : raw.trim();
  }

  /**
   * Takes the right to send the task text to this agent, with an exclusive create: of two callers at the same
   * time exactly one gets `true`. The claim stays on disk, so a restart does not send the text again. A marker
   * of another work item (the agent was linked to a different task) is replaced.
   */
  async function claimMarker(agentId: string, workItemId: string): Promise<boolean> {
    const file = markerFile(agentId);
    if (!file) throw new Error("invalid agent id");
    const previous = claims.get(agentId) ?? Promise.resolve();
    const run = previous.then(() => claimOnce(agentId, file, workItemId));
    const settled = run.catch(() => undefined);
    claims.set(agentId, settled);
    void settled.then(() => {
      if (claims.get(agentId) === settled) claims.delete(agentId);
    });
    return run;
  }

  async function claimOnce(agentId: string, file: string, workItemId: string): Promise<boolean> {
    await mkdir(sentDir, { recursive: true, mode: 0o700 });
    try {
      const handle = await open(file, "wx", 0o600);
      try {
        await handle.writeFile(workItemId);
        await handle.sync();
      } catch (error) {
        // An empty marker reads as a claim still being written: left behind, it would block the text for good.
        await handle.close();
        await rm(file, { force: true }).catch(() => undefined);
        throw error;
      }
      await handle.close();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const existing = await readMarker(agentId);
    // An empty file is a claim that is still being written.
    if (existing === null || existing === "" || existing === workItemId) return false;
    await writePrivateFile(file, workItemId);
    return true;
  }

  /** Removes the task texts. Markers stay: they are what keeps a text from being sent twice. */
  async function clearTasks(): Promise<void> {
    await rm(tasksDir, { recursive: true, force: true });
  }

  /** Removes content files and markers that have not changed for `maxAgeMs`. */
  async function prune(nowMs: number, maxAgeMs: number = PRUNE_AFTER_MS): Promise<void> {
    for (const folder of [tasksDir, sentDir]) {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        const file = join(folder, name);
        try {
          if (nowMs - (await stat(file)).mtimeMs > maxAgeMs) await rm(file, { force: true });
        } catch {
          // A file that vanished or cannot be read is left for the next start.
        }
      }
    }
  }

  return { writeContent, readContent, readMarker, claimMarker, clearTasks, prune };
}
