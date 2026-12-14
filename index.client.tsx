import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createNewTaskCommand } from "./client/new-task-command";
import { SettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext): PluginCleanup {
  const removeSettings = client.addSettingsScreen({
    id: "plane",
    title: "Plane",
    icon: "Plane",
    Component: SettingsScreen,
  });
  const removeCommand = client.addSlashCommand(
    createNewTaskCommand({ withDraft: client.supportsLinkedAttachmentSources === true, client }),
  );
  return async () => {
    removeCommand();
    removeSettings();
  };
}
