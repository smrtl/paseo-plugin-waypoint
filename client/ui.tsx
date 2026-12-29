import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text } from "react-native";

export function styles(theme: PluginTheme) {
  return {
    text: { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 },
    muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 },
    heading: { color: theme.colors.foreground, fontSize: theme.fontSize?.lg ?? 18, fontWeight: "600" as const },
    error: { color: theme.colors.statusDanger, fontSize: theme.fontSize?.base ?? 14 },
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
