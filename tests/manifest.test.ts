import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const read = (name: string) => JSON.parse(readFileSync(join(root, name), "utf8")) as Record<string, unknown>;

describe("plugin manifest", () => {
  it("parses and names the plugin paseo-plane", () => {
    const manifest = read("paseo-plugin.json");
    expect(manifest.id).toBe("paseo-plane");
    expect(manifest.requirements).toEqual({ paseo: ">=0.16.0 <0.21.0" });
  });

  it("ships every entry file in the package file list", () => {
    const files = read("package.json").files as string[];
    for (const entry of ["paseo-plugin.json", "OVERVIEW.md", "index.server.ts", "index.client.tsx"]) {
      expect(files).toContain(entry);
      expect(existsSync(join(root, entry))).toBe(true);
    }
  });
});
