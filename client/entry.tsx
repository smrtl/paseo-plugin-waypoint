// A row of the Inbox: what it is about in two lines, which a press unfolds into what can be done about it.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { styles } from "./ui";

/** Narrow enough for the eye to follow a text from one line to the next. */
const READABLE = 800;
const LEAD = 20;

export function Entry(props: {
  theme: PluginTheme;
  /** In front of the title: an icon or a checkbox. */
  lead: React.ReactNode;
  title: string;
  age: string;
  /** The second line, kept to one line. */
  meta: React.ReactNode;
  /** What is left out of the second line once it can be read below. */
  preview: string;
  open: boolean;
  /** Shown in the task panel now. */
  selected: boolean;
  compact: boolean;
  onPress(): void;
  children: React.ReactNode;
}) {
  const { theme, open } = props;
  const { text, muted } = styles(theme);
  // Made when first unfolded, and only hidden after that, so that what was typed in it stays.
  const [made, setMade] = useState(open);
  if (open && !made) setMade(true);
  return (
    <View style={{ borderRadius: 6, borderWidth: 1, borderColor: props.selected ? theme.colors.foreground : "transparent", backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", gap: 8, padding: 8 }}>
        <View style={{ width: LEAD, alignItems: "center", paddingTop: 1 }}>{props.lead}</View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open, selected: props.selected }}
          onPress={props.onPress}
          style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 8 }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={open ? undefined : 1} style={[text, { fontWeight: "600" }]}>
              {props.title}
            </Text>
            <Text numberOfLines={1} style={muted}>
              {props.meta}
              {!open && props.preview ? ` · ${props.preview}` : ""}
            </Text>
          </View>
          <View style={{ flexDirection: "row", gap: 8, height: 18, alignItems: "center" }}>
            <Text style={muted}>{props.age}</Text>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
          </View>
        </Pressable>
      </View>
      {made ? (
        // Under the title, where there is room for that.
        <View style={{ display: open ? "flex" : "none", gap: 12, maxWidth: READABLE, padding: 8, paddingTop: 4, paddingBottom: 12, paddingLeft: props.compact ? 8 : 8 + LEAD + 8 }}>
          {props.children}
        </View>
      ) : null}
    </View>
  );
}

/** A titled group of rows. */
export function Entries(props: {
  theme: PluginTheme;
  title: string;
  color?: string;
  count: number;
  /** At the far end of the title, so that it coming and going moves nothing. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { text, muted } = styles(props.theme);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", columnGap: 20, minHeight: 28 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text accessibilityRole="header" style={[text, { fontWeight: "600" }, props.color ? { color: props.color } : null]}>
            {props.title}
          </Text>
          <Text style={muted}>{props.count}</Text>
        </View>
        {props.actions}
      </View>
      {props.children}
    </View>
  );
}
