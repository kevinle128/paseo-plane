import { z } from "zod";
import { readPlaneMetadata } from "../shared/plane-metadata";
import { PlaneError, type PlaneClient } from "./plane-client";
import type { CredentialFile } from "./store";

/** Waits before each retry: three retries after the first attempt. */
const RETRY_DELAYS_MS = [1_000, 5_000, 25_000] as const;
/** The longest recap Plane takes. */
const MAX_RECAP_CHARACTERS = 20_000;

/** The `agent.recap.after` payload: the agent with its metadata, and the recap text with the time it was stored. */
const RecapEvent = z.object({
  agent: z.object({ id: z.string().min(1), metadata: z.record(z.string(), z.unknown()).default({}) }),
  recap: z.object({ text: z.string(), at: z.string() }),
});

export interface RecapSenderDeps {
  client: PlaneClient;
  /** The credential for the Plane URL in the settings now. Local state only. */
  currentCredential(): Promise<CredentialFile | null>;
  /** Runs `fn` once after `ms`; the result cancels it. */
  setTimer(fn: () => void, ms: number): () => void;
  log(message: string): void;
}

interface Job {
  cancelled: boolean;
  /** `recap.at` in milliseconds: an older recap never cancels the job of a newer one. */
  at: number;
  /** Stops a pending wait at once. */
  wake: () => void;
}

/**
 * Sends the latest recap of a linked pane to Plane. The target is always the origin of the credential, and the
 * recap goes only for a pane whose link names that same origin, so the token goes nowhere else. A newer recap of
 * an agent cancels the retries of an older one; Plane keeps the newest by `recap_at`, so an older request still
 * in flight cannot overwrite it. Nothing here logs the token, the recap or the body, and nothing throws.
 */
export function createRecapSender(deps: RecapSenderDeps) {
  const jobs = new Map<string, Job>();
  let disposed = false;

  /** `true` when the recap was handled and there is nothing left to retry. */
  async function attempt(credential: CredentialFile, agentId: string, body: unknown, slug: string): Promise<boolean> {
    try {
      const response = await deps.client.request({
        url: `${credential.origin}/api/v1/workspaces/${encodeURIComponent(slug)}/agent-sessions/${encodeURIComponent(agentId)}/recap/`,
        method: "POST",
        headers: { "X-Api-Key": credential.token },
        body,
        // A 401 removes this credential only, through the client's callback.
        credentialId: credential.id,
      });
      if (response.status >= 200 && response.status < 300) return true;
      if (response.status >= 500) return false;
      deps.log(`recap not accepted (agent ${agentId}, HTTP ${response.status})`);
      return true;
    } catch (error) {
      if (error instanceof PlaneError && error.kind === "redirect") {
        deps.log(`recap not sent (agent ${agentId}, redirect)`);
        return true;
      }
      return false;
    }
  }

  function wait(job: Job, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const cancel = deps.setTimer(resolve, ms);
      job.wake = () => {
        cancel();
        resolve();
      };
    });
  }

  async function run(job: Job, credential: CredentialFile, agentId: string, slug: string, body: unknown): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      // Checked first, so a recap that was cancelled during its request never starts a retry timer.
      if (job.cancelled) return;
      if (tries > 0) {
        const delay = RETRY_DELAYS_MS[tries - 1];
        if (delay === undefined) {
          deps.log(`recap not sent (agent ${agentId}, gave up after ${RETRY_DELAYS_MS.length} retries)`);
          return;
        }
        await wait(job, delay);
        if (job.cancelled) return;
        // Sign out, another account or another Plane URL during the wait: the recap is dropped.
        const current = await deps.currentCredential();
        if (!current || current.id !== credential.id || current.origin !== credential.origin) return;
      }
      if (job.cancelled) return;
      if (await attempt(credential, agentId, body, slug)) return;
    }
  }

  async function handle(payload: unknown): Promise<void> {
    try {
      const parsed = RecapEvent.safeParse(payload);
      if (!parsed.success) {
        deps.log("recap event ignored (unexpected shape)");
        return;
      }
      const { agent, recap } = parsed.data;
      const plane = readPlaneMetadata(agent.metadata as Parameters<typeof readPlaneMetadata>[0]);
      const at = Date.parse(recap.at);
      if (disposed || !plane || recap.text === "" || Number.isNaN(at)) return;
      const credential = await deps.currentCredential();
      // A dispose during the credential read stops this recap too: no request or timer may outlive the plugin.
      if (disposed || !credential || credential.origin !== plane.host) return;

      const previous = jobs.get(agent.id);
      // Events can arrive or resolve out of order: a recap older than the running one is dropped, not sent.
      if (previous && previous.at > at) return;
      if (previous) {
        previous.cancelled = true;
        previous.wake();
      }
      const job: Job = { cancelled: false, at, wake: () => undefined };
      jobs.set(agent.id, job);
      const body = { work_item_id: plane.work_item_id, recap: recap.text.slice(0, MAX_RECAP_CHARACTERS), recap_at: recap.at };
      // Awaited, so Paseo's shutdown drain waits for the send; the request timeouts and the retry schedule bound it.
      await run(job, credential, agent.id, plane.workspace_slug, body)
        .catch(() => deps.log(`recap not sent (agent ${agent.id}, error)`))
        .finally(() => {
          if (jobs.get(agent.id) === job) jobs.delete(agent.id);
        });
    } catch {
      deps.log("recap event skipped (error)");
    }
  }

  /** Cancels every pending retry. */
  function dispose(): void {
    disposed = true;
    for (const job of jobs.values()) {
      job.cancelled = true;
      job.wake();
    }
    jobs.clear();
  }

  return { handle, dispose };
}

export type RecapSender = ReturnType<typeof createRecapSender>;
