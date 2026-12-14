import type { PluginClientContext, PluginClientSlashCommandContribution } from "@getpaseo/plugin/client";
import { NEW_MODULE_COMMAND, NEW_MODULE_SKILL, NEW_TASK_COMMAND, NEW_TASK_SKILL } from "../shared/constants";
import { skillsGetRpc } from "../shared/rpc";

interface SkillCommandSpec {
  command: string;
  skill: typeof NEW_TASK_SKILL | typeof NEW_MODULE_SKILL;
  description: string;
  argumentHint: string;
}

const NEW_TASK: SkillCommandSpec = {
  command: NEW_TASK_COMMAND,
  skill: NEW_TASK_SKILL,
  description: "Create a task on Plane from this chat",
  argumentHint: "what the task is about",
};

const NEW_MODULE: SkillCommandSpec = {
  command: NEW_MODULE_COMMAND,
  skill: NEW_MODULE_SKILL,
  description: "Put a roadmap on Plane as a module with one task per phase",
  argumentHint: "the roadmap or feature",
};

/**
 * The text of the first message. One function builds it, so a provider that takes a leading `/` as a command of
 * its own needs a change in one place only.
 */
export function commandMessage(args: string, command: string = NEW_TASK_COMMAND): string {
  return `/${command} ${args}`.trimEnd();
}

interface CommandOptions {
  withDraft: boolean;
  client: Pick<PluginClientContext, "rpc">;
}

/**
 * A slash command that runs a Plane skill: the skill text is read from the Plane MCP server and goes with the
 * message as a text attachment, so the agent has the steps without anything in its system prompt. When the skill
 * cannot be read the handler throws and nothing is sent; the host shows the error.
 *
 * `withDraft` adds the draft member that makes the command available in a pane with no agent yet. The draft
 * context has no `rpc` of its own, so it uses the one of the plugin's client context.
 */
function createSkillCommand(spec: SkillCommandSpec, options: CommandOptions): PluginClientSlashCommandContribution {
  const { client } = options;
  const title = `${spec.skill} skill`;
  return {
    name: spec.command,
    description: spec.description,
    argumentHint: spec.argumentHint,
    context: "agent",
    async onSubmit({ agent, args, rpc, paseo }) {
      const { text } = await rpc(skillsGetRpc, { name: spec.skill, agentId: agent.id, provider: agent.provider });
      await paseo.agents.ref(agent.id).send(commandMessage(args, spec.command), {
        attachments: [{ type: "text", mimeType: "text/plain", title, text }],
      });
    },
    ...(options.withDraft
      ? {
          draft: {
            async onSubmit({ args, composer }) {
              const { text } = await client.rpc(skillsGetRpc, { name: spec.skill, agentId: null, provider: composer.agent.provider });
              return { text: commandMessage(args, spec.command), attachments: [{ title, text }] };
            },
          },
        }
      : {}),
  };
}

/** `/new-plane-task`: create one Plane task from this chat. */
export function createNewTaskCommand(options: CommandOptions): PluginClientSlashCommandContribution {
  return createSkillCommand(NEW_TASK, options);
}

/** `/new-plane-module`: put a roadmap on Plane as a module with one task per phase. */
export function createNewModuleCommand(options: CommandOptions): PluginClientSlashCommandContribution {
  return createSkillCommand(NEW_MODULE, options);
}
