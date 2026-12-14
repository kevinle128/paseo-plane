import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl, useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { PLANE_UNREACHABLE_TEXT } from "../shared/messages";
import { cancelRpc, loginRpc, logoutRpc, statusRpc } from "../shared/rpc";
import { PLANE_URL_ERROR, connection } from "../shared/settings";
import type { AccountStatus } from "../shared/status";
import { accountActionLabel, accountHint, readUrlDraft, refetchIntervalFor } from "./account-view";
import { messages } from "./messages";

const STATUS_KEY = ["paseo-plane", "account"] as const;
const SAVE_PAUSE_MS = 500;
const SIGNED_OUT: AccountStatus = { state: "signed_out" };

type Theme = PluginSurfaceProps["theme"];
type ReadySettings = Extract<ReturnType<typeof useSettings<typeof connection.schema>>, { status: "ready" }>;

function McpStatus({ connected, theme }: { connected: boolean; theme: Theme }) {
  const color = connected ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
  const styles = useMemo(
    () =>
      StyleSheet.create({
        row: { flexDirection: "row", alignItems: "center", gap: 8 },
        dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color },
        text: { color },
      }),
    [color],
  );
  return (
    <View style={styles.row}>
      <View style={styles.dot} />
      <Text style={styles.text}>{connected ? messages.mcpConnected : messages.mcpNotSignedIn}</Text>
    </View>
  );
}

function PlaneSettings({ settings, theme }: { settings: ReadySettings; theme: Theme }) {
  const queryClient = useQueryClient();
  const getStatus = useRpc(statusRpc);
  const login = useRpc(loginRpc);
  const cancel = useRpc(cancelRpc);
  const logout = useRpc(logoutRpc);
  const [text, setText] = useState(settings.values.planeUrl);
  // True while the field holds a value the user typed that is not saved yet. Only such a value is saved, so a
  // screen left open cannot write its old value over a change made in another session.
  const [edited, setEdited] = useState(false);
  const input = useRef<SettingsInputHandle>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const savedUrl = settings.values.planeUrl;
  const draft = readUrlDraft(text);

  // The save runs after a pause in typing and reads the newest settings handle, so a revision that moved
  // while the user typed does not turn the save into a conflict.
  const latest = useRef(settings);
  latest.current = settings;
  const target = draft.kind === "empty" ? "" : draft.kind === "valid" ? draft.origin : null;
  useEffect(() => {
    if (!edited || target === null || target === savedUrl) return undefined;
    const timer = setTimeout(() => {
      const current = latest.current;
      void current.save({ planeUrl: target }, current.revision);
    }, SAVE_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [edited, target, savedUrl]);

  // Once the field matches the saved address, it follows later changes from other sessions again.
  useEffect(() => {
    if (edited && target === savedUrl) setEdited(false);
  }, [edited, target, savedUrl]);
  useEffect(() => {
    if (edited || target === savedUrl) return;
    setText(savedUrl);
    input.current?.replaceText(savedUrl);
  }, [edited, target, savedUrl]);

  const onChangeText = useCallback((next: string) => {
    setEdited(true);
    setText(next);
  }, []);

  // A new saved address changes what the account row shows.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
  }, [queryClient, savedUrl]);

  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => getStatus({}),
    refetchInterval: (q) => refetchIntervalFor(q.state.data),
  });
  const status = query.data ?? SIGNED_OUT;

  const setStatus = useCallback(
    async (next: AccountStatus) => {
      // A status reply that was already on the way must not replace this newer one.
      await queryClient.cancelQueries({ queryKey: STATUS_KEY });
      queryClient.setQueryData(STATUS_KEY, next);
    },
    [queryClient],
  );

  const onAccountPress = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      if (status.state === "waiting") {
        await setStatus(await cancel({}));
      } else if (status.state === "signed_in") {
        await setStatus(await logout({}));
      } else {
        const next = await login({});
        await setStatus(next);
        // The browser opens inside the press handler: hosts allow it only from a user action.
        if (next.state === "waiting" && next.verificationUri) {
          await openExternalUrl(next.verificationUri).catch(() => undefined);
        }
      }
    } catch {
      setActionError(PLANE_UNREACHABLE_TEXT);
    } finally {
      setBusy(false);
    }
  }, [status.state, login, cancel, logout, setStatus]);

  // Sign in needs a saved address that matches what is typed; a pending save would make the daemon see none.
  const canSignIn = draft.kind === "valid" && draft.origin === savedUrl;
  // Until the first status read answers, the row does not know whether this is Sign in or Sign out.
  const actionDisabled = busy || query.isPending || (status.state === "signed_out" && !canSignIn);
  const urlError = draft.kind === "invalid" ? PLANE_URL_ERROR : settings.saveError;

  return (
    <SettingsSection title={messages.section}>
      <SettingsCard>
        <SettingsInput
          label={messages.urlLabel}
          hint={messages.urlHint}
          ref={input}
          initialValue={savedUrl}
          onChangeText={onChangeText}
          error={urlError}
        />
        <SettingsAction
          label={messages.accountLabel}
          hint={accountHint(status)}
          actionLabel={accountActionLabel(status)}
          onPress={() => void onAccountPress()}
          disabled={actionDisabled}
          error={actionError ?? status.error ?? null}
        />
        <SettingsRow label={messages.mcpLabel} hint={messages.mcpHint}>
          <McpStatus connected={status.state === "signed_in"} theme={theme} />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(connection);
  if (settings.status === "loading") return null;
  if (settings.status !== "ready") {
    // Only the error line: the row has no action, and nothing here resets the saved settings.
    return (
      <SettingsSection title={messages.section}>
        <SettingsCard>
          <SettingsRow label={messages.urlLabel} hint={messages.urlHint} error={settings.error} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  return <PlaneSettings settings={settings} theme={theme} />;
}
