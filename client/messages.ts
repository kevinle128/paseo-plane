/** Texts of the Plane settings screen. The wording follows the settings mockup. */
export const messages = {
  section: "Plane",
  urlLabel: "Plane URL",
  urlHint: "The Plane server this plugin talks to",
  accountLabel: "Account",
  signedOutHint: "Sign in with VTC in your browser. Plane then gives this plugin a personal token.",
  signIn: "Sign in with VTC",
  waitingHint: "Waiting for sign-in in the browser…",
  waitingCheck: "Check that the Plane page shows the same code",
  cancel: "Cancel",
  signOut: "Sign out",
  mcpLabel: "Plane MCP",
  mcpHint: "Agents get Plane tools with the same sign-in.",
  mcpConnected: "Connected",
  mcpNotSignedIn: "Not signed in",
} as const;

/** Texts of the task picker and the task pill. The wording follows mockup screens 1, 2 and 5. */
export const taskMessages = {
  sourceTitle: "Plane task",
  pickerTitle: "Plane task",
  searchPlaceholder: "Search Plane tasks...",
  rulesTitle: "Agent rules for this pane",
  ruleBranch: "Branch",
  ruleMrTitle: "MR title",
  ruleMrDescription: "MR description",
  ruleMrDescriptionValue: "links to this Plane task",
  linkedHint: (key: string) => `This pane is linked to ${key}. Open a new pane for another task`,
  pillTitle: (key: string, title: string) => `Plane task ${key}: ${title}`,
  branchValue: (key: string) => `feat/${key}-<slug>`,
  mrTitleValue: (key: string) => `starts with ${key}`,
} as const;
