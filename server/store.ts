import { randomBytes } from "node:crypto";
import { chmod, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CREDENTIAL_FILE } from "../shared/constants";
import { ensureDataDir } from "./data-dir";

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

  // Temp file with mode 0600, fsync, then rename over the target: a reader never sees a partial file.
  async function write(value: CredentialFile): Promise<void> {
    await ensureDataDir(dir);
    const temp = join(dir, `${CREDENTIAL_FILE}.${randomBytes(6).toString("hex")}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temp, { force: true });
      throw error;
    }
    await handle.close();
    try {
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    await chmod(target, 0o600);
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
