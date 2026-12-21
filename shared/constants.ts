/** The `id` of the plugin manifest. */
export const PLUGIN_ID = "paseo-plane";
export const DATA_DIR_NAME = "paseo-plane";
export const CREDENTIAL_FILE = "credential.json";
export const HTTP_TIMEOUT_MS = 15_000;
/** RFC 8628 section 3.5: each `slow_down` adds this many seconds to the poll interval. */
export const DEVICE_SLOW_DOWN_STEP_S = 5;
/** The sign-in code lives 10 minutes on Plane; the plugin stops waiting at the same point. */
export const DEVICE_DEADLINE_MS = 10 * 60 * 1000;
export const WORKSPACE_REFRESH_MS = 5 * 60 * 1000;
export const CLIENT_NAME = "Paseo";
/** The key of the Plane MCP server on an agent. It is specific to this plugin, so it does not take a name a user likely saved. */
export const MCP_SERVER_NAME = "paseo-plane";
/** The providers that get the Plane MCP server, the same list as Agent-Memory. Other providers get no entry, except the SLP seats of these families. */
export const MCP_PROVIDERS = ["claude", "codex", "omp"] as const;
/** An SLP seat has its own provider id `slp-<family>-<role>`, and it inherits the base provider of its family. */
export const SLP_ROLES = ["supervisor", "lead", "peer"] as const;
export const NEW_TASK_SKILL = "new-plane-task";
export const NEW_TASK_COMMAND = "new-plane-task";
export const NEW_MODULE_SKILL = "new-plane-module";
export const NEW_MODULE_COMMAND = "new-plane-module";
/** The skills a slash command may read. Only these names go to the server, because its error echoes the name. */
export const COMMAND_SKILLS = [NEW_TASK_SKILL, NEW_MODULE_SKILL] as const;
