import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Priority, Status } from "../shared/core/model";

export const STATUS: Record<Status, { label: string; icon: string }> = {
  proposed: { label: "Proposed", icon: "Lightbulb" },
  backlog: { label: "Backlog", icon: "CircleDashed" },
  todo: { label: "To Do", icon: "Circle" },
  in_progress: { label: "In Progress", icon: "CircleDot" },
  in_review: { label: "In Review", icon: "Eye" },
  done: { label: "Done", icon: "CircleCheck" },
  cancelled: { label: "Cancelled", icon: "CircleX" },
};

export function statusColor(theme: PluginTheme, status: Status): string {
  const { statusWarning, statusSuccess, accent, foregroundMuted } = theme.colors;
  if (status === "in_progress") return statusWarning;
  if (status === "in_review") return accent;
  if (status === "done") return statusSuccess;
  return foregroundMuted;
}

export function priorityColor(theme: PluginTheme, priority: Priority): string {
  if (priority === "highest" || priority === "high") return theme.colors.statusDanger;
  return priority === "medium" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
}

/** A faint wash of a theme color. Falls back to nothing for a color that is not `#rrggbb`. */
export function tint(color: string, alpha = "1f"): string | undefined {
  return /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : undefined;
}

export function styles(theme: PluginTheme) {
  return {
    text: { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 },
    muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 },
    heading: { color: theme.colors.foreground, fontSize: theme.fontSize?.lg ?? 18, fontWeight: "600" as const },
    error: { color: theme.colors.statusDanger, fontSize: theme.fontSize?.base ?? 14 },
    row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, alignItems: "center" as const },
  };
}

export function Button(props: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  const { theme, selected, danger, disabled } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={props.onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger ? theme.colors.statusDanger : theme.colors.border,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface1,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          color: selected
            ? theme.colors.accentForeground
            : danger
              ? theme.colors.statusDanger
              : theme.colors.foreground,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

/** A square checkbox. */
export function Check(props: { theme: PluginTheme; checked: boolean; label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked }}
      onPress={props.onPress}
      hitSlop={8}
    >
      <Icon
        name={props.checked ? "SquareCheck" : "Square"}
        size={18}
        color={props.checked ? props.theme.colors.accent : props.theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

/** A text box that starts from `initial`. Change its `key` to reset it. */
export function Field(props: {
  theme: PluginTheme;
  label: string;
  initial?: string;
  onChange(value: string): void;
  onSubmit?(): void;
  multiline?: boolean;
}) {
  const { theme, multiline } = props;
  const [value, setValue] = useState(props.initial ?? "");
  return (
    <TextInput
      accessibilityLabel={props.label}
      placeholder={props.label}
      placeholderTextColor={theme.colors.foregroundMuted}
      value={value}
      onChangeText={(next) => {
        setValue(next);
        props.onChange(next);
      }}
      onSubmitEditing={props.onSubmit}
      multiline={multiline}
      style={{
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        padding: 8,
        minHeight: multiline ? 96 : undefined,
        textAlignVertical: multiline ? "top" : "auto",
        alignSelf: "stretch",
      }}
    />
  );
}

export function Section(props: { theme: PluginTheme; title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles(props.theme).muted, { fontWeight: "600" }]}>{props.title.toUpperCase()}</Text>
      {props.children}
    </View>
  );
}
