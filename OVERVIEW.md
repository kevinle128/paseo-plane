# Plane

Link Paseo panes to Plane tasks.

This release is a scaffold. It installs and loads in Paseo but does not add settings, agent tools or commands
yet.

## Planned

- Sign in to your Plane server from the plugin settings, and sign out, which also revokes the token on Plane.
- Plane tools for agents: new Claude Code, Codex and OMP panes get the Plane MCP server with your personal token.
- The `/new-plane-task` command, which creates a Plane task with the agent after you agree.
- Picking a Plane task for a pane and sending recaps to Plane.

## Attach a Plane task

In the composer, choose "+", then "Attach Plane task". The list shows the open tasks of the Plane projects that
the pane's git repository belongs to, grouped by project. Pick one: nothing is added to the attachment tray. The
pane is linked to the task and shows a pill with the task key above the composer. Open the pill to see the task
state, its link, and the branch and merge request rules for the pane. A pane keeps one task; open a new pane for
another one.

The text of the task goes to the agent once, hidden, with the first message you type after the pick. This works
for Claude Code and Codex on a Paseo build that has the `agent.turn.request` hook. Other providers can read the
task through the Plane tools (`get_plane_task`).

If the repository is in no Plane project, ask a Plane admin to add it to one.

## Agents link their own pane

New Claude Code, Codex and OMP panes get the tool `link_plane_task` and one line in their instructions. When an
agent works on a Plane task, it calls the tool with the task key (for example `NT-267`). The plugin finds the
task in the projects of the pane's repository and links it exactly like the picker: the pill shows the key, and
the task text is in the tool result, so it is not sent a second time. A pane keeps one task: a second key is
refused with the same text as the picker, and the same key again does nothing.

When an agent creates a new pane to continue the same task, it calls the tool again with the same key and the
`agent_id` of the new pane. The tool links only a pane that the calling agent created. The new pane gets the task
text with the next message typed in it, not with a prompt that already started before the link. There is no tool to unlink a pane.

## Recaps

When Paseo stores a recap for a linked pane, the plugin sends it to the Plane task with your token. It retries
a failed send three times (after 1, 5 and 25 seconds) and drops it when you sign out meanwhile. This needs a
Paseo build that has the `agent.recap.after` hook; on an older build the plugin runs without it.
