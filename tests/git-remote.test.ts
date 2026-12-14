import { describe, expect, it } from "vitest";
import { normalizeRemote, readRemote } from "../server/git-remote";

describe("normalizeRemote", () => {
  it.each([
    ["https://github.com/Kevin/Wallet.git", "github.com/Kevin/Wallet"],
    ["https://user:pw@GitLab.Example.com:8443/vtc/games/nt.git/", "gitlab.example.com/vtc/games/nt"],
    ["git@gitlab.example.com:vtc/games/nt.git", "gitlab.example.com/vtc/games/nt"],
    ["ssh://git@gitlab.example.com:2222/vtc/nt", "gitlab.example.com/vtc/nt"],
    ["git@GitHub.com:org/repo", "github.com/org/repo"],
    ["  https://example.com/a/b.GIT \n", "example.com/a/b"],
  ])("turns %s into %s", (url, expected) => {
    expect(normalizeRemote(url)).toBe(expected);
  });

  it.each(["", "   ", "not a url", "https://example.com", "https://example.com/", "/local/path", "file:///only/path"])(
    "refuses %j",
    (url) => {
      expect(normalizeRemote(url)).toBeNull();
    },
  );
});

describe("readRemote", () => {
  it("returns the normalized origin remote", async () => {
    expect(await readRemote("/repo", async () => "git@host.example:a/b.git\n")).toBe("host.example/a/b");
  });

  it("returns null without a folder, without git, or without a remote", async () => {
    expect(await readRemote(null, async () => "x")).toBeNull();
    expect(
      await readRemote("/repo", async () => {
        throw new Error("fatal: no such remote");
      }),
    ).toBeNull();
    expect(await readRemote("/repo", async () => "\n")).toBeNull();
  });
});
