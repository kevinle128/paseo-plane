# Plane

Link Paseo panes to Plane tasks.

The plugin signs in to your Plane server from the plugin settings, gives agents the Plane tools, and adds the
`/new-plane-task` command. Picking a Plane task for a pane and sending recaps to Plane come in later versions.

## Settings

Open Settings, Plugins, Plane.

1. Enter the Plane URL.
2. Choose Sign in with VTC. Your browser opens the Plane page. Check that the code on that page is the code
   shown in the plugin, then choose Connect.
3. The plugin shows who is signed in. Choose Sign out to end the sign-in. Sign out also revokes the token on Plane.

## Plane tools for agents

After sign-in, new Claude Code, Codex and OMP panes get the Plane MCP server with your personal token. Panes
that were open before the sign-in need to be reopened.

## /new-plane-task

Type `/new-plane-task <what the task is about>` in a pane. The agent reads the `new-plane-task` skill from the
Plane MCP server, asks what is missing, and creates the task after you agree.
