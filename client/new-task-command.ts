import type { PluginClientContext, PluginClientSlashCommandContribution } from "@getpaseo/plugin/client";
import { NEW_TASK_COMMAND, NEW_TASK_SKILL } from "../shared/constants";
import { skillsGetRpc } from "../shared/rpc";

const ATTACHMENT_TITLE = `${NEW_TASK_SKILL} skill`;

/**
 * The text of the first message. One function builds it, so a provider that takes a leading `/` as a command of
 * its own needs a change in one place only.
 */
export function commandMessage(args: string): string {
  return `/${NEW_TASK_COMMAND} ${args}`.trimEnd();
}

/**
 * `/new-plane-task`: the skill text is read from the Plane MCP server and goes with the message as a text
 * attachment, so the agent has the steps without anything in its system prompt. When the skill cannot be read
 * the handler throws and nothing is sent; the host shows the error.
 *
 * `withDraft` adds the draft member that makes the command available in a pane with no agent yet. The draft
 * context has no `rpc` of its own, so it uses the one of the plugin's client context.
 */
export function createNewTaskCommand(options: {
  withDraft: boolean;
  client: Pick<PluginClientContext, "rpc">;
}): PluginClientSlashCommandContribution {
  const { client } = options;
  return {
    name: NEW_TASK_COMMAND,
    description: "Create a task on Plane from this chat",
    argumentHint: "what the task is about",
    context: "agent",
    async onSubmit({ agent, args, rpc, paseo }) {
      const { text } = await rpc(skillsGetRpc, { name: NEW_TASK_SKILL, agentId: agent.id, provider: agent.provider });
      await paseo.agents.ref(agent.id).send(commandMessage(args), {
        attachments: [{ type: "text", mimeType: "text/plain", title: ATTACHMENT_TITLE, text }],
      });
    },
    ...(options.withDraft
      ? {
          draft: {
            async onSubmit({ args, composer }) {
              const { text } = await client.rpc(skillsGetRpc, { name: NEW_TASK_SKILL, agentId: null, provider: composer.agent.provider });
              return { text: commandMessage(args), attachments: [{ title: ATTACHMENT_TITLE, text }] };
            },
          },
        }
      : {}),
  };
}
