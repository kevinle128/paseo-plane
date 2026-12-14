import type { ComponentType } from "react";
import type { PluginButtonContentProps, PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { readPlaneMetadata, type PlaneMetadata } from "../shared/plane-metadata";
import { taskMessages } from "./messages";

const PILL_ID = "plane-task";

/** `https://host/slug/browse/KEY/` without the scheme, as the mockup shows the short link. */
export function shortLink(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

/** The badge tone of a Plane state group: the running colour for started work. */
export function badgeTone(group: string): "info" | "success" | "muted" {
  if (group === "started") return "info";
  return group === "completed" ? "success" : "muted";
}

interface AgentLike {
  id: string;
  workspaceId?: string | null;
  archivedAt?: string | null;
  metadata?: Parameters<typeof readPlaneMetadata>[0];
}

type PillClient = Pick<PluginClientContext, "paseo" | "addComposerPill">;

/**
 * One pill per linked agent. Agents come from a live list; the pill appears when `metadata.plane` is valid
 * (in a draft pane that is after the first message, when the agent exists) and goes when the agent goes.
 * Returns a function that removes every pill and stops listening.
 */
export function startTaskPills(
  client: PillClient,
  popover: (plane: PlaneMetadata) => ComponentType<PluginButtonContentProps>,
  log: (message: string) => void = () => undefined,
): () => void {
  const pills = new Map<string, { workspaceId: string; shown: string; registration: PluginButtonRegistration }>();
  let stopped = false;

  const remove = (agentId: string) => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };

  const apply = (agent: AgentLike) => {
    if (stopped) return;
    const plane = agent.archivedAt ? null : readPlaneMetadata(agent.metadata);
    if (!plane || !agent.workspaceId) return remove(agent.id);
    const button = {
      title: taskMessages.pillTitle(plane.key, plane.title),
      label: plane.key,
      icon: "Plane",
      behavior: { kind: "popover" as const, Content: popover(plane) },
    };
    const shown = JSON.stringify(plane);
    const existing = pills.get(agent.id);
    if (existing?.workspaceId === agent.workspaceId) {
      if (existing.shown === shown) return;
      // Same pane, other details: the pill is updated in place.
      try {
        existing.registration.update(button);
        existing.shown = shown;
        return;
      } catch {
        log("task pill could not be updated");
      }
    }
    // A pill is bound to its workspace, so a moved agent gets a new one.
    remove(agent.id);
    try {
      const registration = client.addComposerPill({
        id: PILL_ID,
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button,
      });
      pills.set(agent.id, { workspaceId: agent.workspaceId, shown, registration });
    } catch {
      log("task pill could not be added");
    }
  };

  const unsubscribe = client.paseo.agents.subscribe((update) => {
    if (update.kind === "upsert") apply(update.agent);
    else remove(update.agentId);
  });
  let subscription: { release(): Promise<void> } | undefined;
  client.paseo.agents.list({ subscribe: {} }).then(
    (result) => {
      subscription = result.subscription;
      if (stopped) {
        void subscription.release().catch(() => undefined);
        return;
      }
      for (const entry of result.entries) apply(entry.agent);
    },
    () => log("task pills could not read the agent list"),
  );

  return () => {
    stopped = true;
    unsubscribe();
    for (const id of [...pills.keys()]) remove(id);
    void subscription?.release().catch(() => undefined);
  };
}
