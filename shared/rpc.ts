import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { AccountStatus } from "./status";

const empty = z.object({});

export const statusRpc = defineRpc({ name: "account.status", input: empty, output: AccountStatus });
export const loginRpc = defineRpc({ name: "account.login", input: empty, output: AccountStatus });
export const cancelRpc = defineRpc({ name: "account.cancel", input: empty, output: AccountStatus });
export const logoutRpc = defineRpc({ name: "account.logout", input: empty, output: AccountStatus });
