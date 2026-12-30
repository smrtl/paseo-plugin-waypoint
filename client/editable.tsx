// A value that becomes an edit box on a double press, without moving anything around it.
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, View, type TextStyle } from "react-native";
import { Button } from "./ui";

const DOUBLE_MS = 400;

export function Editable(props: {
  theme: PluginTheme;
  label: string;
  value: string;
  multiline?: boolean;
  textStyle: TextStyle;
  startEditing?: boolean;
  /** Returns whether it was saved; the box stays open otherwise. */
  onSave(value: string): Promise<boolean>;
  /** How the value reads when not being edited. */
  children: React.ReactNode;
}) {
  const { theme, multiline } = props;
  const [draft, setDraft] = useState<string | null>(props.startEditing ? props.value : null);
  const [height, setHeight] = useState(0);
  const pressed = useRef(0);
  // The same box in both states, so the text does not move.
  const box = { borderWidth: 1, borderRadius: 6, padding: 6, marginHorizontal: -7 };

  async function save() {
    if (draft === null) return;
    if (draft === props.value || (await props.onSave(draft))) setDraft(null);
  }

  if (draft === null) {
    return (
      <Pressable
        accessibilityLabel={`${props.label}. Press twice to edit`}
        onPress={() => {
          if (Date.now() - pressed.current < DOUBLE_MS) setDraft(props.value);
          pressed.current = Date.now();
        }}
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
        style={[box, { borderColor: "transparent" }]}
      >
        {props.children}
      </Pressable>
    );
  }
  return (
    <View style={{ gap: 6 }}>
      <TextInput
        accessibilityLabel={props.label}
        autoFocus
        value={draft}
        onChangeText={setDraft}
        multiline={multiline}
        onSubmitEditing={multiline ? undefined : save}
        onKeyPress={(e) => {
          if (e.nativeEvent.key === "Escape") setDraft(null);
        }}
        style={[
          props.textStyle,
          box,
          {
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.surface1,
            textAlignVertical: "top",
            // Room for what was shown, and for a few lines when it was nearly empty.
            height: multiline ? Math.max(height, 120) : height || undefined,
          },
        ]}
      />
      <View style={{ flexDirection: "row", gap: 6, justifyContent: "flex-end" }}>
        <Button theme={theme} label="Cancel" onPress={() => setDraft(null)} />
        <Button theme={theme} selected label="OK" onPress={save} />
      </View>
    </View>
  );
}
