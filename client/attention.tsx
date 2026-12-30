// What a task needs from a person, and the ways to answer (spec 11.4). Used by the Inbox and the task panel.
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { TaskSummary } from "../shared/views";
import type { Act } from "./data";
import { Button, Field, goldColor, shade, styles } from "./ui";

export function since(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/** Reasons that trying again cannot resolve. */
const NOT_RETRYABLE = ["question", "permission", "max_rounds", "awaiting_merge", "other"];

/** Absent on apps that cannot navigate from a plugin. */
export type Navigation = PluginScreenProps["navigation"];

export function AttentionBox(props: {
  theme: PluginTheme;
  task: Pick<TaskSummary, "key" | "attention" | "session" | "permission" | "lastActivity" | "approval" | "merge">;
  act: Act;
  navigation?: Navigation;
  /** Above the message, for a list of several. */
  children?: React.ReactNode;
}) {
  const { theme, act, navigation } = props;
  const { key, session, permission, lastActivity, approval, merge } = props.task;
  const attention = props.task.attention!;
  const { text, muted, row } = styles(theme);
  const [reply, setReply] = useState("");
  // Bumped to empty the input after it is used.
  const [sent, setSent] = useState(0);
  const used = async (result: Promise<unknown>) => {
    if (await result) setSent((n) => n + 1);
  };
  const resolve = (action: "retry" | "rework" | "todo" | "cancel") =>
    act("task.attention.resolve", { key, action, comment: reply || undefined });
  const answerPermission = (allow: boolean) =>
    act("task.permission", { key, requestId: permission!.id, allow });
  const merging = attention.reason === "awaiting_merge";
  const asking = attention.reason === "permission";

  return (
    <View
      style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 2, ...shade(theme, goldColor(theme), "faint"), borderColor: goldColor(theme) }}
    >
      {props.children}
      <Text style={text}>{attention.message}</Text>
      {asking && permission?.detail ? (
        <Text style={[text, { fontFamily: "monospace", padding: 8, borderRadius: 6, backgroundColor: theme.colors.surface1 }]}>
          {permission.detail}
        </Text>
      ) : null}
      {asking && permission && !permission.answerable ? (
        <Text style={muted}>Answer it in the agent's conversation.</Text>
      ) : null}
      {merging && approval ? <Text style={muted}>{approval}</Text> : null}
      {merging && merge ? (
        <Text style={muted}>
          {merge.conflict ? "Merge conflict" : `Checks ${merge.checks}`}
          {merge.blocked ? ". The forge does not allow the merge yet." : ""}
        </Text>
      ) : null}
      {merging && merge?.newCommits ? (
        <Text style={[text, { fontWeight: "600" }]}>New commits since approval. They have not been reviewed.</Text>
      ) : null}
      {!merging && lastActivity ? (
        <Text style={muted} numberOfLines={3}>Agent: {lastActivity}</Text>
      ) : null}
      <Text style={muted}>Waiting {since(attention.since)}</Text>
      {asking ? null : <Field key={sent} theme={theme} label="Reply or instructions" onChange={setReply} />}
      <View style={row}>
        {asking && permission?.answerable ? (
          <>
            <Button theme={theme} selected label="Allow" onPress={() => answerPermission(true)} />
            <Button theme={theme} label="Deny" onPress={() => answerPermission(false)} />
          </>
        ) : null}
        {!merging && !asking ? (
          <Button theme={theme} selected label="Answer and resume" onPress={() => used(act("task.attention.answer", { key, text: reply }))} />
        ) : null}
        {NOT_RETRYABLE.includes(attention.reason) ? null : <Button theme={theme} label="Retry" onPress={() => resolve("retry")} />}
        {merging ? <Button theme={theme} selected label="Merge now" onPress={() => act("task.merge", { key })} /> : null}
        {merging ? <Button theme={theme} label="Send back to rework" onPress={() => used(resolve("rework"))} /> : null}
        {session && navigation ? (
          <Button theme={theme} label="Open session" onPress={() => navigation.openAgent({ agentId: session })} />
        ) : null}
      </View>
      <DangerFold theme={theme}>
        <Button theme={theme} label="Send back to To Do" onPress={() => resolve("todo")} />
        <Button theme={theme} danger label="Cancel task" onPress={() => resolve("cancel")} />
      </DangerFold>
    </View>
  );
}

/** Closed until asked for, so that what throws work away is not hit by accident. */
function DangerFold({ theme, children }: { theme: PluginTheme; children: React.ReactNode }) {
  const { muted, row } = styles(theme);
  const [open, setOpen] = useState(false);
  const color = theme.colors.statusDanger;
  return (
    <View style={open ? { borderWidth: 1, borderColor: color, borderRadius: 8 } : null}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Danger zone"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 6, paddingVertical: 4, paddingHorizontal: open ? 10 : 0 }}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={open ? color : theme.colors.foregroundMuted} />
        <Text style={[muted, open ? { color, fontWeight: "700" } : null]}>Danger zone</Text>
      </Pressable>
      {open ? <View style={[row, { padding: 10, paddingTop: 4 }]}>{children}</View> : null}
    </View>
  );
}
