/** Texts the server throws or puts in a status, and the client shows as they are. */
export const SIGN_IN_REQUIRED_TEXT =
  "Sign in to Plane to attach tasks. Open Settings, Plugins, Plane, then choose Sign in with VTC.";
export const PLANE_UNREACHABLE_TEXT = "Plane is not reachable. Try again.";
export const URL_REQUIRED_TEXT = "Enter the Plane URL first.";
export const ERROR_EXPIRED = "The code expired. Sign in again.";
export const ERROR_DENIED = "Sign-in was canceled on the Plane page.";
export const ERROR_FAILED = "Sign-in failed. Try again.";
export const NO_PLANE_TOOLS_TEXT = "This pane has no Plane tools. Open a new pane to use the Plane commands.";
export const SKILL_UNAVAILABLE_TEXT = "Plane could not return the skill.";
export const NO_PROJECT_TEXT = "Ask a Plane admin to add this repository to a project";
export const SEARCH_AGAIN_TEXT = "Search again to attach this task";
export const NO_SUCH_TASK_TEXT = "No open Plane task has that key in the projects of this repository";
export const WORKSPACE_NEEDED_TEXT = "Two Plane workspaces have a project with that key. Pass workspace_slug";
export const NOT_YOUR_PANE_TEXT = "You can link only a pane that you created";
export const LINK_FAILED_TEXT = "The pane could not be linked. Try again.";
/** A pane keeps one task. The picker and the agent tool refuse a second one with this text. */
export const linkedHint = (key: string): string => `This pane is linked to ${key}. Open a new pane for another task`;
