import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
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
  const { statusSuccess, foregroundMuted } = theme.colors;
  // Violet keeps work in progress clearly apart from the gold of "needs input".
  if (status === "in_progress") return theme.appearance === "light" ? "#6d4fd0" : "#a78bfa";
  // Themes have no blue, and the accent is often the same green as success.
  if (status === "in_review") return theme.appearance === "light" ? "#1f6fc4" : "#4c9ee8";
  if (status === "done") return statusSuccess;
  return foregroundMuted;
}

/** For what waits on a person. Themes only have an orange-brown warning color. */
export function goldColor(theme: PluginTheme): string {
  return theme.appearance === "light" ? "#dba900" : "#ffd726";
}

/** Gold that stays readable as text, which on light themes has to be much darker. */
export function goldText(theme: PluginTheme): string {
  return theme.appearance === "light" ? "#8a6700" : "#ffe36b";
}

export function priorityColor(theme: PluginTheme, priority: Priority): string {
  if (priority === "highest" || priority === "high") return theme.colors.statusDanger;
  return priority === "medium" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
}

/** A faint wash of a theme color. Falls back to nothing for a color that is not `#rrggbb`. */
export function tint(color: string, alpha = "1f"): string | undefined {
  return /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : undefined;
}

/**
 * Background and border for something that belongs to a status or a warning. Dark themes need
 * more color than light ones for the same separation.
 */
export function shade(theme: PluginTheme, color: string, strength: "faint" | "card" | "strong") {
  const dark = theme.appearance !== "light";
  const [fill, edge] = {
    faint: dark ? ["17", "24"] : ["0f", "1f"],
    card: dark ? ["3d", "70"] : ["26", "59"],
    strong: dark ? ["57", "99"] : ["38", "80"],
  }[strength];
  return { backgroundColor: tint(color, fill), borderColor: tint(color, edge) ?? theme.colors.border };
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
  /** A spinner takes the label's place, at the same width, and presses are ignored. */
  busy?: boolean;
}) {
  const { theme, selected, danger, busy } = props;
  const disabled = props.disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled, busy }}
      accessibilityLabel={busy ? `${props.label}, in progress` : undefined}
      disabled={disabled}
      onPress={props.onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger ? theme.colors.statusDanger : theme.colors.border,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface1,
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          color: selected
            ? theme.colors.accentForeground
            : danger
              ? theme.colors.statusDanger
              : theme.colors.foreground,
          opacity: busy ? 0 : 1,
        }}
      >
        {props.label}
      </Text>
      {busy ? (
        <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="small" color={selected ? theme.colors.accentForeground : theme.colors.foreground} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** A question asked in place before something is thrown away. */
export function Confirm(props: {
  theme: PluginTheme;
  text: string;
  /** What the button that goes ahead says. */
  action: string;
  /** Offers two ways ahead, leaving the pull request open or closing it too. */
  offerClose: boolean;
  onConfirm(closePr: boolean): void;
  onKeep(): void;
  style?: ViewStyle;
}) {
  const { theme, action, offerClose } = props;
  const { text, row } = styles(theme);
  return (
    <View style={[row, props.style]}>
      <Text style={[text, { flexShrink: 1 }]}>{props.text}</Text>
      {offerClose ? (
        <>
          <Button theme={theme} label={`${action}, leave PR open`} onPress={() => props.onConfirm(false)} />
          <Button theme={theme} danger label={`${action} and close PR`} onPress={() => props.onConfirm(true)} />
        </>
      ) : (
        <Button theme={theme} danger label={action} onPress={() => props.onConfirm(false)} />
      )}
      <Button theme={theme} label="Keep" onPress={props.onKeep} />
    </View>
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
  onFocusChange?(focused: boolean): void;
  multiline?: boolean;
  /** A box of a few lines in which Enter still submits, and Shift+Enter starts a new line. */
  lines?: number;
}) {
  const { theme, lines } = props;
  const multiline = props.multiline || !!lines;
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
      onFocus={() => props.onFocusChange?.(true)}
      onBlur={() => props.onFocusChange?.(false)}
      multiline={multiline}
      numberOfLines={lines}
      // The first is what native reads, the second what the web does.
      {...(lines && props.onSubmit ? { submitBehavior: "blurAndSubmit" as const, blurOnSubmit: true } : null)}
      style={{
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        padding: 8,
        // The lines, with the padding and border around them.
        minHeight: lines ? Math.round((theme.fontSize?.base ?? 14) * 1.45) * lines + 18 : multiline ? 96 : undefined,
        textAlignVertical: multiline ? "top" : "auto",
        alignSelf: "stretch",
      }}
    />
  );
}

/** Between a section's title and what is seen under it. */
const UNDER_TITLE = 10;

export function Section(props: {
  theme: PluginTheme;
  title: string;
  /** Empty space the content has above itself already, so that every title sits as far from it. */
  inset?: number;
  children: React.ReactNode;
}) {
  const gap = 6;
  return (
    <View style={{ gap }}>
      <Text style={[styles(props.theme).muted, { fontWeight: "600", marginBottom: UNDER_TITLE - gap - (props.inset ?? 0) }]}>
        {props.title.toUpperCase()}
      </Text>
      {props.children}
    </View>
  );
}

/** The title of a board column or an Inbox block: icon, name and how many. */
export function GroupTitle(props: { theme: PluginTheme; icon: string; color: string; label: string; count: number }) {
  const { text, muted } = styles(props.theme);
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
        <Icon name={props.icon} size={14} color={props.color} />
        <Text accessibilityRole="header" style={[text, { fontWeight: "600" }]}>
          {props.label}
        </Text>
      </View>
      <Text style={muted}>{props.count}</Text>
    </View>
  );
}

export function IconButton(props: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
  active?: boolean;
}) {
  const { theme, active } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: active }}
      onPress={props.onPress}
      hitSlop={6}
      style={{ padding: 6, borderRadius: 6, backgroundColor: active ? theme.colors.surface2 : "transparent" }}
    >
      <Icon name={props.icon} size={16} color={active ? theme.colors.foreground : theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** The header of every page that is not the tasks themselves. */
export function PageHeader(props: { theme: PluginTheme; title: string; backLabel: string; onBack(): void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <IconButton theme={props.theme} icon="ArrowLeft" label={props.backLabel} onPress={props.onBack} />
      <Text accessibilityRole="header" style={styles(props.theme).heading}>
        {props.title}
      </Text>
    </View>
  );
}

/** A panel that opens beside its trigger and closes on a press outside. */
export function Popover(props: {
  theme: PluginTheme;
  label: string;
  trigger: React.ReactNode;
  width?: number;
  triggerStyle?: object;
  children(close: () => void): React.ReactNode;
  onOpen?(): void;
  /** Gives way when a row is short of room. */
  shrink?: boolean;
}) {
  const { theme, width = 220 } = props;
  const anchor = useRef<View>(null);
  const window = useWindowDimensions();
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const close = () => setAt(null);
  const below = at ? at.y + at.h + 4 : 0;
  // Opens upwards when there is little room underneath.
  const up = !!at && window.height - below < 260 && at.y > window.height - below;
  return (
    <>
      <View ref={anchor} collapsable={false} style={props.shrink ? { flexShrink: 1, minWidth: 0 } : undefined}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.label}
          onPress={() => {
            props.onOpen?.();
            anchor.current?.measureInWindow((x, y, w, h) => setAt({ x, y, w, h }));
          }}
          style={props.triggerStyle}
        >
          {props.trigger}
        </Pressable>
      </View>
      {at ? (
        <Modal transparent visible onRequestClose={close}>
          <Pressable accessibilityLabel="Close menu" onPress={close} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          <View
            style={{
              position: "absolute",
              ...(up ? { bottom: window.height - at.y + 4 } : { top: below }),
              left: Math.max(8, Math.min(at.x, window.width - width - 8)),
              width,
              maxHeight: (up ? at.y : window.height - below) - 12,
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              shadowColor: "#000",
              shadowOpacity: 0.35,
              shadowRadius: 12,
              elevation: 8,
            }}
          >
            <ScrollView contentContainerStyle={{ padding: 4 }}>{props.children(close)}</ScrollView>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

export function MenuItem(props: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  icon?: string;
  color?: string;
  checked?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ disabled: props.disabled, selected: props.checked }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        padding: 8,
        borderRadius: 6,
        opacity: props.disabled ? 0.5 : 1,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      {props.icon ? <Icon name={props.icon} size={14} color={props.color ?? theme.colors.foregroundMuted} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={text}>{props.label}</Text>
        {props.hint ? <Text style={muted}>{props.hint}</Text> : null}
      </View>
      {props.checked ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
    </Pressable>
  );
}

export interface Option<V extends string> {
  value: V;
  label: string;
  icon?: string;
  color?: string;
  /** Why it cannot be chosen. */
  blocked?: string;
}

/** An action written as text with an icon, without the frame of a button. */
export function TextButton(props: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
  /** In the color and size of the text around it. */
  muted?: boolean;
  /** Leaves the label to screen readers, where room is short. */
  iconOnly?: boolean;
  disabled?: boolean;
}) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4, opacity: props.disabled ? 0.5 : 1 }}
    >
      <Icon name={props.icon} size={14} color={theme.colors.foregroundMuted} />
      {props.iconOnly ? null : <Text style={props.muted ? muted : text}>{props.label}</Text>}
    </Pressable>
  );
}

/** Text with a small arrow that opens a list of choices. */
export function Dropdown<V extends string>(props: {
  theme: PluginTheme;
  label: string;
  value: V;
  options: Option<V>[];
  onChange(value: V): void;
  /** Shown instead of the chosen option's label. */
  caption?: string;
  muted?: boolean;
  textStyle?: object;
  /** Framed like an input, for forms. */
  boxed?: boolean;
  shrink?: boolean;
}) {
  const { theme, boxed } = props;
  const { text, muted } = styles(theme);
  const chosen = props.options.find((o) => o.value === props.value);
  return (
    <Popover
      theme={theme}
      shrink={props.shrink}
      label={`${props.label}: ${chosen?.label ?? ""}`}
      width={boxed ? 320 : undefined}
      triggerStyle={
        boxed
          ? { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }
          : { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 2 }
      }
      trigger={
        <>
          {chosen?.icon ? <Icon name={chosen.icon} size={14} color={chosen.color ?? theme.colors.foregroundMuted} /> : null}
          <Text style={[props.muted ? muted : text, boxed ? { flex: 1 } : null, props.shrink ? { flexShrink: 1 } : null, props.textStyle]} numberOfLines={1}>
            {props.caption ?? chosen?.label ?? props.label}
          </Text>
          <Icon name="ChevronDown" size={12} color={theme.colors.foregroundMuted} />
        </>
      }
    >
      {(close) =>
        props.options.map((option) => (
          <MenuItem
            key={option.value}
            theme={theme}
            label={option.label}
            icon={option.icon}
            color={option.color}
            hint={option.blocked}
            disabled={!!option.blocked}
            checked={option.value === props.value}
            onPress={() => {
              close();
              if (option.value !== props.value) props.onChange(option.value);
            }}
          />
        ))
      }
    </Popover>
  );
}
