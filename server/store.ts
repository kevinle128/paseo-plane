import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CREDENTIAL_FILE } from "../shared/constants";
import { ensureDataDir } from "./data-dir";
import { writePrivateFile } from "./private-file";

export const CredentialFile = z.object({
  id: z.string().min(1),
  origin: z.string().min(1),
  webOrigin: z.string().min(1),
  token: z.string().min(1),
  userName: z.string(),
  createdAt: z.string(),
});
export type CredentialFile = z.infer<typeof CredentialFile>;

export type Store = ReturnType<typeof createStore>;

export function createStore(dir: string) {
  const target = join(dir, CREDENTIAL_FILE);

  async function write(value: CredentialFile): Promise<void> {
    await ensureDataDir(dir);
    await writePrivateFile(target, JSON.stringify(value, null, 2));
  }

  /** `null` when there is no file, or when it does not hold a valid credential. */
  async function read(): Promise<CredentialFile | null> {
    let raw: string;
    try {
      raw = await readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    const result = CredentialFile.safeParse(parsed);
    return result.success ? result.data : null;
  }

  async function remove(): Promise<void> {
    await rm(target, { force: true });
  }

  return { read, write, remove };
}
