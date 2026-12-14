import { parsePlaneUrl } from "../shared/settings";
import type { AccountStatus } from "../shared/status";
import { messages } from "./messages";

/** The text under "Account" for each state of the sign-in. */
export function accountHint(status: AccountStatus): string {
  if (status.state === "waiting") {
    return [messages.waitingHint, status.userCode ?? "", messages.waitingCheck].filter(Boolean).join("\n");
  }
  if (status.state === "signed_in") {
    const names = status.workspaceNames ?? [];
    const workspace = names.length > 0 ? ` · workspace ${names.join(", ")}` : "";
    return `Signed in as ${status.userName ?? ""}${workspace}`;
  }
  return messages.signedOutHint;
}

export function accountActionLabel(status: AccountStatus): string {
  if (status.state === "waiting") return messages.cancel;
  return status.state === "signed_in" ? messages.signOut : messages.signIn;
}

export type UrlDraft = { kind: "empty" } | { kind: "valid"; origin: string } | { kind: "invalid" };

/** What the typed Plane URL means: nothing, an origin to save, or a value the row must refuse. */
export function readUrlDraft(text: string): UrlDraft {
  if (text.trim() === "") return { kind: "empty" };
  const parsed = parsePlaneUrl(text);
  return parsed.ok ? { kind: "valid", origin: parsed.origin } : { kind: "invalid" };
}

/**
 * Polls while a sign-in waits for the browser. A signed-in screen reads now and then, so it notices a
 * credential that another request removed.
 */
export function refetchIntervalFor(status: AccountStatus | undefined): number | false {
  if (status?.state === "waiting") return 2_000;
  return status?.state === "signed_in" ? 30_000 : false;
}
