import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import type { PlaneMetadata } from "../shared/plane-metadata";
import { tasksStateRpc } from "../shared/tasks";
import { taskMessages } from "./messages";
import { badgeTone, shortLink } from "./task-pill-manager";

type State = { title: string; stateName: string; stateGroup: string };

// The last state that was read for each task, so a refresh that fails still shows what was known.
const lastKnown = new Map<string, State>();

function TaskPopover({ plane, theme }: { plane: PlaneMetadata } & Pick<PluginButtonContentProps, "theme">) {
  const loadState = useRpc(tasksStateRpc);
  const [state, setState] = useState<State | null>(lastKnown.get(plane.work_item_id) ?? null);
  // The state is read when the popover opens, so it shows the task as it is now.
  useEffect(() => {
    let live = true;
    loadState({ host: plane.host, workItemId: plane.work_item_id, slug: plane.workspace_slug, projectId: plane.project_id }).then(
      (next) => {
        lastKnown.set(plane.work_item_id, next);
        if (live) setState(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadState, plane.host, plane.work_item_id, plane.workspace_slug, plane.project_id]);

  const colors = theme.colors;
  const styles = useMemo(
    () =>
      StyleSheet.create({
        box: { minWidth: 320, gap: 8 },
        head: { flexDirection: "row", alignItems: "center", gap: 8 },
        key: { color: colors.foreground, fontWeight: "500" },
        title: { color: colors.foreground },
        link: { flexDirection: "row", alignItems: "center", gap: 6 },
        linkText: { color: colors.foregroundMuted, fontSize: 12 },
        separator: { height: 1, backgroundColor: colors.border, marginVertical: 4 },
        rulesTitle: { color: colors.foregroundMuted, fontSize: 12 },
        rule: { flexDirection: "row", gap: 8 },
        ruleLabel: { color: colors.foreground, fontWeight: "600", fontSize: 12 },
        ruleValue: { color: colors.foregroundMuted, fontSize: 12 },
      }),
    [colors],
  );

  const rules: [string, string][] = [
    [taskMessages.ruleBranch, taskMessages.branchValue(plane.key)],
    [taskMessages.ruleMrTitle, taskMessages.mrTitleValue(plane.key)],
    [taskMessages.ruleMrDescription, taskMessages.ruleMrDescriptionValue],
  ];
  return (
    <View style={styles.box}>
      <View style={styles.head}>
        <Icon name="Plane" size={16} color={colors.foreground} />
        <Text style={styles.key}>{plane.key}</Text>
        {state && state.stateName !== "" ? <WorkspaceRowBadge label={state.stateName} tone={badgeTone(state.stateGroup)} /> : null}
      </View>
      <Text style={styles.title}>{state?.title ?? plane.title}</Text>
      <Pressable style={styles.link} onPress={() => void openExternalUrl(plane.url).catch(() => undefined)}>
        <Icon name="Link" size={14} color={colors.foregroundMuted} />
        <Text style={styles.linkText}>{shortLink(plane.url)}</Text>
        <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} />
      </Pressable>
      <View style={styles.separator} />
      <Text style={styles.rulesTitle}>{taskMessages.rulesTitle}</Text>
      {rules.map(([label, value]) => (
        <View key={label} style={styles.rule}>
          <Text style={styles.ruleLabel}>{label}</Text>
          <Text style={styles.ruleValue}>{value}</Text>
        </View>
      ))}
    </View>
  );
}


/** The popover content of the pill of one linked task. */
export function popoverContent(plane: PlaneMetadata) {
  return function PlaneTaskPopover(props: PluginButtonContentProps) {
    return <TaskPopover plane={plane} theme={props.theme} />;
  };
}
