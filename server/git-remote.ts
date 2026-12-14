import { execFile } from "node:child_process";

const REMOTE_TIMEOUT_MS = 5_000;

/**
 * `<host>/<path>` of a git remote URL, or `null` when it has no host or path. Strips the scheme, the user,
 * the port, a trailing `.git` and slashes; the host is lower-case. Handles `https://`, `ssh://` and the
 * `git@host:path` form.
 */
export function normalizeRemote(url: string): string | null {
  const value = url.trim();
  if (value === "" || /\s/.test(value)) return null;
  let host: string;
  let path: string;
  if (value.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    host = parsed.hostname;
    path = parsed.pathname;
  } else {
    const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(value);
    if (!scp) return null;
    host = scp[1] ?? "";
    path = scp[2] ?? "";
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  host = host.toLowerCase();
  return host !== "" && path !== "" ? `${host}/${path}` : null;
}

export type GitRunner = (cwd: string) => Promise<string>;

const runGit: GitRunner = (cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", cwd, "remote", "get-url", "origin"],
      { timeout: REMOTE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** The normalized `origin` remote of the repository at `cwd`, or `null` (no git, no remote, no repository). */
export async function readRemote(cwd: string | null, run: GitRunner = runGit): Promise<string | null> {
  if (!cwd) return null;
  try {
    return normalizeRemote(await run(cwd));
  } catch {
    return null;
  }
}
