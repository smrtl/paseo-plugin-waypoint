// What a task needs from a person, and the ways to answer (spec 11.4). Used by the Inbox and the task panel.
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Attention } from "../shared/core/model";
import type { Act } from "./data";
import { Button, Field, goldColor, shade, styles } from "./ui";

export function since(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/** Reasons that trying again cannot resolve. */
const NOT_RETRYABLE = ["question", "permission", "max_rounds", "awaiting_merge", "other"];

export function AttentionBox(props: {
  theme: PluginTheme;
  taskId: string;
  attention: Attention;
  act: Act;
  /** Above the message, for a list of several. */
  children?: React.ReactNode;
}) {
  const { theme, taskId: key, attention, act } = props;
  const { text, muted, row } = styles(theme);
  const [reply, setReply] = useState("");
  // Bumped to empty the input after it is used.
  const [sent, setSent] = useState(0);
  const used = async (result: Promise<unknown>) => {
    if (await result) setSent((n) => n + 1);
  };
  const resolve = (action: "retry" | "rework" | "todo" | "cancel") =>
    act("task.attention.resolve", { key, action, comment: reply || undefined });
  const merging = attention.reason === "awaiting_merge";

  return (
    <View
      style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 2, ...shade(theme, goldColor(theme), "faint"), borderColor: goldColor(theme) }}
    >
      {props.children}
      <Text style={text}>{attention.message}</Text>
      <Text style={muted}>Waiting {since(attention.since)}</Text>
      {attention.reason === "permission" ? (
        <Text style={muted}>Allow or deny it in the agent's conversation.</Text>
      ) : (
        <Field key={sent} theme={theme} label="Reply or instructions" onChange={setReply} />
      )}
      <View style={row}>
        {!merging && attention.reason !== "permission" ? (
          <Button theme={theme} selected label="Answer and resume" onPress={() => used(act("task.attention.answer", { key, text: reply }))} />
        ) : null}
        {NOT_RETRYABLE.includes(attention.reason) ? null : <Button theme={theme} label="Retry" onPress={() => resolve("retry")} />}
        {merging ? <Button theme={theme} label="Send back to rework" onPress={() => used(resolve("rework"))} /> : null}
        <Button theme={theme} label="Send back to To Do" onPress={() => resolve("todo")} />
        <Button theme={theme} danger label="Cancel task" onPress={() => resolve("cancel")} />
      </View>
    </View>
  );
}
