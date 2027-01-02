import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import type { Priority, Status } from "../shared/core/model";
import type { PhaseName } from "../shared/core/phase";
import { BACKDROP, SHADOW } from "./colors";

export const STATUS: Record<Status, { label: string; icon: string }> = {
  proposed: { label: "Proposed", icon: "Lightbulb" },
  backlog: { label: "Backlog", icon: "CircleDashed" },
  todo: { label: "To Do", icon: "Circle" },
  in_progress: { label: "In Progress", icon: "CircleDot" },
  in_review: { label: "In Review", icon: "Eye" },
  done: { label: "Done", icon: "CircleCheck" },
  cancelled: { label: "Cancelled", icon: "CircleX" },
};

/** Distinct shapes, as some priorities share a color. */
export const PRIORITY_ICON: Record<Priority, string> = {
  highest: "ChevronsUp",
  high: "ChevronUp",
  medium: "Equal",
  low: "ChevronDown",
  lowest: "ChevronsDown",
};

export const PHASE: Record<PhaseName, { label: string; icon: string }> = {
  queued: { label: "Queued", icon: "Clock" },
  working: { label: "Working", icon: "Hammer" },
  "needs input": { label: "Needs input", icon: "TriangleAlert" },
  reviewing: { label: "Reviewing", icon: "ScanEye" },
  "waiting for checks": { label: "Waiting for checks", icon: "Hourglass" },
  "waiting for approval": { label: "Waiting for approval", icon: "UserCheck" },
  merging: { label: "Merging", icon: "GitMerge" },
  approved: { label: "Ready to merge", icon: "GitMerge" },
};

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
  /** Takes the keyboard when it appears, so that Enter presses it. */
  focused?: boolean;
}) {
  const { theme, selected, danger, busy } = props;
  const button = useRef<View>(null);
  useEffect(() => {
    if (!props.focused) return;
    // After the dialog around it has taken the focus for itself.
    const timer = setTimeout(() => button.current?.focus());
    return () => clearTimeout(timer);
  }, [props.focused]);
  const disabled = props.disabled || busy;
  return (
    <Pressable
      ref={button}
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

/** A question asked in a dialog before something is thrown away. Enter, Escape and a press beside it keep. */
export function Confirm(props: {
  theme: PluginTheme;
  title: string;
  text: string;
  /** What the button that goes ahead says. */
  action: string;
  /** Offers two ways ahead, leaving the pull request open or closing it too. */
  offerClose: boolean;
  onConfirm(closePr: boolean): void;
  onKeep(): void;
}) {
  const { theme, action, offerClose } = props;
  const { text, heading, row } = styles(theme);
  return (
    <Modal transparent visible onRequestClose={props.onKeep}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <Pressable
          accessibilityLabel="Keep"
          onPress={props.onKeep}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: BACKDROP }}
        />
        <View
          style={{
            width: "100%",
            maxWidth: 440,
            gap: 12,
            padding: 16,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Text accessibilityRole="header" style={heading}>
            {props.title}
          </Text>
          <Text style={[text, { lineHeight: Math.round((text.fontSize ?? 14) * 1.45) }]}>{props.text}</Text>
          <View style={[row, { justifyContent: "flex-end", marginTop: 4 }]}>
            {offerClose ? (
              <>
                <Button theme={theme} label={`${action}, leave PR open`} onPress={() => props.onConfirm(false)} />
                <Button theme={theme} danger label={`${action} and close PR`} onPress={() => props.onConfirm(true)} />
              </>
            ) : (
              <Button theme={theme} danger label={action} onPress={() => props.onConfirm(false)} />
            )}
            <Button theme={theme} selected focused label="Keep" onPress={props.onKeep} />
          </View>
        </View>
      </View>
    </Modal>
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
  /** An action inside the box, at its bottom right. */
  trailing?: React.ReactNode;
  /** Hides what is typed. */
  secret?: boolean;
}) {
  const { theme, lines, trailing } = props;
  const multiline = props.multiline || !!lines;
  const [value, setValue] = useState(props.initial ?? "");
  const input = (
    <TextInput
      accessibilityLabel={props.label}
      placeholder={props.label}
      placeholderTextColor={theme.colors.foregroundMuted}
      value={value}
      secureTextEntry={props.secret}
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
        // The same room whatever the action says, so that typing does not wrap anew.
        paddingRight: trailing ? 88 : 8,
        // The lines, with the padding and border around them.
        minHeight: lines ? Math.round((theme.fontSize?.base ?? 14) * 1.45) * lines + 18 : multiline ? 96 : undefined,
        textAlignVertical: multiline ? "top" : "auto",
        alignSelf: "stretch",
      }}
    />
  );
  // Wrapped with or without an action, so that one coming or going does not empty the box.
  return (
    <View style={{ alignSelf: "stretch" }}>
      {input}
      {trailing ? <View style={{ position: "absolute", right: 8, bottom: 6 }}>{trailing}</View> : null}
    </View>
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

/** The title of a board column: icon, name and how many. */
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
  disabled?: boolean;
  /** Filled with the accent, as the main button of a form is. */
  primary?: boolean;
}) {
  const { theme, active, primary } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: active, disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      style={{ padding: 6, borderRadius: 6, opacity: props.disabled ? 0.5 : 1, backgroundColor: primary ? theme.colors.accent : active ? theme.colors.surface2 : "transparent" }}
    >
      <Icon name={props.icon} size={16} color={primary ? theme.colors.accentForeground : active ? theme.colors.foreground : theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** The header of every page that is not the tasks themselves. */
export function PageHeader(props: { theme: PluginTheme; title: string; backLabel: string; onBack(): void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 16 }}>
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
  /** Wider than `width` where its lines need that. */
  fit?: boolean;
  triggerStyle?: object;
  children(close: () => void): React.ReactNode;
  onOpen?(): void;
  /** Gives way when a row is short of room. */
  shrink?: boolean;
  /** Ends the panel where this view ends. Else it starts where the trigger does. */
  alignEnd?: RefObject<View | null>;
}) {
  const { theme, width = 220, alignEnd } = props;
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
            anchor.current?.measureInWindow((x, y, w, h) => {
              if (!alignEnd) return setAt({ x, y, w, h });
              alignEnd.current?.measureInWindow((left, _, across) => setAt({ x: left + across - width, y, w, h }));
            });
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
              ...(props.fit ? { minWidth: width, maxWidth: window.width - 16 } : { width }),
              maxHeight: (up ? at.y : window.height - below) - 12,
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              shadowColor: SHADOW,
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
  /** A figure at the far end. */
  aside?: React.ReactNode;
  /** Keeps the checkmark's room also where there is none, so that choosing does not change the width. */
  keepCheck?: boolean;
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
      {/* In a list that widens, the text has to count for the width, which with `flex: 1` it does not on native. */}
      <View style={props.keepCheck ? { flexGrow: 1, flexShrink: 1 } : { flex: 1 }}>
        <Text style={text}>{props.label}</Text>
        {props.hint ? <Text style={muted}>{props.hint}</Text> : null}
      </View>
      {props.aside === undefined ? null : <Text style={muted}>{props.aside}</Text>}
      {props.keepCheck || props.checked || props.aside !== undefined ? (
        // Kept empty beside a figure, so that figures line up.
        <View style={{ width: 14 }}>{props.checked ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}</View>
      ) : null}
    </Pressable>
  );
}

export interface Option<V extends string> {
  value: V;
  label: string;
  icon?: string;
  color?: string;
  /** A line under the label. */
  hint?: string;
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
  /** For screen readers, where the label says too little. */
  accessibilityLabel?: string;
  /** Whether what it opens is open. */
  expanded?: boolean;
  onFocusChange?(focused: boolean): void;
}) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ disabled: !!props.disabled, expanded: props.expanded }}
      aria-expanded={props.expanded}
      disabled={props.disabled}
      onPress={props.onPress}
      onFocus={() => props.onFocusChange?.(true)}
      onBlur={() => props.onFocusChange?.(false)}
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
  shrink?: boolean;
  /** The list widens for long lines, rather than wrapping them. */
  fit?: boolean;
}) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  const chosen = props.options.find((o) => o.value === props.value);
  return (
    <Popover
      theme={theme}
      shrink={props.shrink}
      fit={props.fit}
      label={`${props.label}: ${chosen?.label ?? ""}`}
      triggerStyle={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 2 }}
      trigger={
        <>
          {chosen?.icon ? <Icon name={chosen.icon} size={14} color={chosen.color ?? theme.colors.foregroundMuted} /> : null}
          <Text style={[props.muted ? muted : text, props.shrink ? { flexShrink: 1 } : null, props.textStyle]} numberOfLines={1}>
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
            hint={option.blocked ?? option.hint}
            disabled={!!option.blocked}
            checked={option.value === props.value}
            keepCheck={props.fit}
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
