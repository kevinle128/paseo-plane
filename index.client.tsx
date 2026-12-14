import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext): PluginCleanup {
  const removeSettings = client.addSettingsScreen({
    id: "plane",
    title: "Plane",
    icon: "Plane",
    Component: SettingsScreen,
  });
  return removeSettings;
}
