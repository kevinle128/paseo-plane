import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { z } from "zod";

function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The link between a pane and a Plane task, stored as `metadata.plane` of the agent. */
export const PlaneMetadata = z.object({
  host: z.string().min(1),
  workspace_slug: z.string().min(1),
  project_id: z.string().min(1),
  work_item_id: z.string().min(1),
  key: z.string().min(1),
  title: z.string(),
  // The pill opens this link outside the app: only a web page, never another scheme.
  url: z.string().refine(isWebUrl),
});
export type PlaneMetadata = z.infer<typeof PlaneMetadata>;

/** `metadata.plane` when it is a valid link, else `null`. */
export function readPlaneMetadata(metadata: Readonly<Record<string, JsonValue>> | null | undefined): PlaneMetadata | null {
  const parsed = PlaneMetadata.safeParse(metadata?.plane);
  return parsed.success ? parsed.data : null;
}
