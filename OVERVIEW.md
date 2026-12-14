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

## Recaps

When Paseo stores a recap for a linked pane, the plugin sends it to the Plane task with your token. It retries
a failed send three times (after 1, 5 and 25 seconds) and drops it when you sign out meanwhile. This needs a
Paseo build that has the `agent.recap.after` hook; on an older build the plugin runs without it.
