# paseo-plane

Paseo plugin that links Paseo panes to Plane tasks.

What it does:

- Settings screen with the Plane URL and "Sign in with VTC" (device sign-in; Plane gives the plugin a personal token).
- Gives agents of Claude Code, Codex and OMP the Plane MCP server with that token.
- Adds the `/new-plane-task` command.
- Later: a task picker for a pane, the task as hidden context for the first message, and a recap sender.

See `OVERVIEW.md` for the user-facing description.

## Reserved MCP name

The plugin adds the Plane MCP server to agents under the name `paseo-plane`. Do not save an MCP server with that
name in Paseo or in an agent tool: Paseo refuses to open a pane when two servers share a name.

## Install

Open Paseo, Settings, Plugins, and install `paseo-plane` from the registry. For local work, install the plugin
from a directory.

## Develop

```bash
npm ci
npm run typecheck
npm test
```

## Revoke a token by hand

Sign out in the plugin settings revokes the token on Plane. If the plugin could not reach Plane, or a sign-in
was canceled while Plane approved it, delete the token in Plane under Profile settings, API tokens (token label
"Paseo (device)"), or ask a Plane admin.

## Releases

release-please owns `CHANGELOG.md`, the version in `package.json` and the tags. Use conventional commits.
