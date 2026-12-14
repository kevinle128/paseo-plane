import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveDataDir } from "../server/data-dir";
import { createStore, type CredentialFile } from "../server/store";

const credential: CredentialFile = {
  id: "c1",
  origin: "https://plane.example.com",
  webOrigin: "https://plane.example.com",
  token: "plane_api_secret",
  userName: "Kevin",
  createdAt: "2026-12-14T00:00:00.000Z",
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "paseo-plane-store-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("credential store", () => {
  it("writes the file with mode 0600 and leaves no temp file", async () => {
    const store = createStore(dir);
    await store.write(credential);
    expect((await stat(join(dir, "credential.json"))).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["credential.json"]);
    expect(await store.read()).toEqual(credential);
  });

  it("creates a missing data directory with mode 0700", async () => {
    const nested = join(dir, "a", "b");
    await createStore(nested).write(credential);
    expect((await stat(nested)).mode & 0o777).toBe(0o700);
  });

  it("replaces an earlier credential", async () => {
    const store = createStore(dir);
    await store.write(credential);
    await store.write({ ...credential, id: "c2" });
    expect((await store.read())?.id).toBe("c2");
  });

  it("reads null for a missing, corrupt or incomplete file", async () => {
    const store = createStore(dir);
    expect(await store.read()).toBeNull();
    await writeFile(join(dir, "credential.json"), "{not json");
    expect(await store.read()).toBeNull();
    await writeFile(join(dir, "credential.json"), JSON.stringify({ id: "x" }));
    expect(await store.read()).toBeNull();
  });

  it("removes the file and tolerates a second removal", async () => {
    const store = createStore(dir);
    await store.write(credential);
    await store.remove();
    await store.remove();
    expect(await store.read()).toBeNull();
  });
});

describe("data directory", () => {
  it("uses the override, then PASEO_HOME, then the home directory", () => {
    expect(resolveDataDir({ PASEO_PLANE_DATA_DIR: "/x/y" })).toBe("/x/y");
    expect(resolveDataDir({ PASEO_HOME: "/h" })).toBe("/h/plugin-data/paseo-plane");
    expect(resolveDataDir({})).toMatch(/\.paseo\/plugin-data\/paseo-plane$/);
  });
});
