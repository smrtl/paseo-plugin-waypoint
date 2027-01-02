// Searching the tab being looked at: the box, what is typed in each, and matches marked in rows and cards.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useEffect, useRef, useState, type ComponentRef } from "react";
import { Text, View } from "react-native";
import { marked, type Found } from "../shared/core/search";
import { needsInput, shade } from "./colors";
import { IconButton, styles } from "./ui";
import { selectText } from "./web";

/** The action of the keyboard shortcut, and the scope it applies in. */
export const SEARCH_ACTION = "search";
export const SEARCH_SCOPE = "tasks";

/** Remembered per view and tab while the app is open, and no longer: a forgotten search makes tasks look lost. */
const remembered = new Map<string, string>();

export function useQuery(scope: string, tab: string) {
  const [, redraw] = useState(0);
  const key = `${scope}/${tab}`;
  const set = (value: string, of = tab) => {
    remembered.set(`${scope}/${of}`, value);
    redraw((n) => n + 1);
  };
  return [remembered.get(key) ?? "", set] as const;
}

/** The words being searched for, for whatever shows a match. */
export const SearchWords = createContext<string[]>([]);

/** A text with the words searched for marked in it. */
export function Marked({ theme, children }: { theme: PluginTheme; children: string }) {
  const words = useContext(SearchWords);
  if (!words.length) return children;
  const mark = { backgroundColor: shade(theme, needsInput(theme).mark, "strong").backgroundColor };
  return marked(children, words).map((part, i) =>
    part.hit ? (
      <Text key={i} style={mark}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

/** Says where a task matched. */
export function Match({ theme, found }: { theme: PluginTheme; found: Found }) {
  return (
    <>
      {found.field}: <Marked theme={theme}>{found.text}</Marked>
    </>
  );
}

export function SearchBox(props: {
  theme: PluginTheme;
  value: string;
  placeholder: string;
  /** How many match, or null before that is known. */
  count: number | null;
  /** The box was asked for, to type in. */
  asked: boolean;
  /** So that it does not take the focus again when it is next shown. */
  onAnswered(): void;
  width?: number;
  onChange(value: string): void;
  /** Escape, or the X. */
  onClose(): void;
}) {
  const { theme, value } = props;
  const { muted, text } = styles(theme);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!props.asked) return;
    input.current?.focus();
    // So that typing replaces what was searched for last.
    selectText(input.current);
    props.onAnswered();
  }, [props.asked]);
  const close = () => {
    input.current?.clear();
    input.current?.blur();
    props.onClose();
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        width: props.width,
        height: 30,
        paddingLeft: 8,
        paddingRight: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: focused ? theme.colors.foregroundMuted : theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
      <TextInput
        ref={input}
        accessibilityLabel={props.placeholder}
        onKeyPress={(e) => {
          if (e.nativeEvent.key === "Escape") close();
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={props.placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        defaultValue={value}
        onChangeText={props.onChange}
        // The box has the border; a focus ring round the input alone would leave the X outside it.
        style={[text, { flex: 1, minWidth: 0, paddingVertical: 0 }, { outlineStyle: "none" } as object]}
      />
      {value.trim() ? (
        <>
          {props.count === null ? null : <Text style={muted}>{props.count}</Text>}
          <IconButton theme={theme} icon="X" label="Clear search" onPress={close} />
        </>
      ) : (
        <Shortcut action={SEARCH_ACTION} />
      )}
    </View>
  );
}
