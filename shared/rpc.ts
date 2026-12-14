import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { NEW_TASK_SKILL } from "./constants";
import { AccountStatus } from "./status";

const empty = z.object({});

export const statusRpc = defineRpc({ name: "account.status", input: empty, output: AccountStatus });
export const loginRpc = defineRpc({ name: "account.login", input: empty, output: AccountStatus });
export const cancelRpc = defineRpc({ name: "account.cancel", input: empty, output: AccountStatus });
export const logoutRpc = defineRpc({ name: "account.logout", input: empty, output: AccountStatus });

/**
 * The text of a Plane skill, read through the Plane MCP server. `agentId` is `null` in a pane that has no
 * agent yet; `provider` is then the provider the pane would start.
 */
export const skillsGetRpc = defineRpc({
  name: "skills.get",
  input: z.object({
    name: z.literal(NEW_TASK_SKILL),
    agentId: z.string().min(1).nullable(),
    provider: z.string().min(1).nullable(),
  }),
  output: z.object({ text: z.string() }),
});
