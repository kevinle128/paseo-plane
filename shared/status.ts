import { z } from "zod";

export const AccountStatus = z.object({
  state: z.enum(["signed_out", "waiting", "signed_in"]),
  userName: z.string().optional(),
  workspaceNames: z.array(z.string()).optional(),
  userCode: z.string().optional(),
  verificationUri: z.string().optional(),
  error: z.string().optional(),
});
export type AccountStatus = z.infer<typeof AccountStatus>;
