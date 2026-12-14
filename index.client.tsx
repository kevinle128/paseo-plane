import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createNewModuleCommand, createNewTaskCommand } from "./client/new-task-command";
import { SettingsScreen } from "./client/settings-screen";
import { createTaskSource } from "./client/task-source";
import { popoverContent } from "./client/task-pill";
import { startTaskPills } from "./client/task-pill-manager";

export default function contribute(client: PluginClientContext): PluginCleanup {
  const supportsLinks = client.supportsLinkedAttachmentSources === true;
  const removers: (() => void | Promise<void>)[] = [];
  const rollback = () => {
    for (const remove of removers.splice(0).reverse()) {
      try {
        void Promise.resolve(remove()).catch(() => undefined);
      } catch {
        // A remover that throws must not stop the others.
      }
    }
  };
  try {
    removers.push(
      client.addSettingsScreen({ id: "plane", title: "Plane", icon: "Plane", Component: SettingsScreen }),
    );
    removers.push(client.addSlashCommand(createNewTaskCommand({ withDraft: supportsLinks, client })));
    removers.push(client.addSlashCommand(createNewModuleCommand({ withDraft: supportsLinks, client })));
    // On an older host no source is registered, so "+" stays unchanged and nothing lands in the tray. The
    // source needs the pane identity: without it a pick cannot tell which pane it belongs to.
    if (supportsLinks && client.supportsPaneIdentity === true) removers.push(client.addAttachmentSource(createTaskSource(client)));
    removers.push(startTaskPills(client, popoverContent, (message) => console.error(message)));
  } catch (error) {
    rollback();
    throw error;
  }
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    rollback();
  };
}
