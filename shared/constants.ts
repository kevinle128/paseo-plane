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
