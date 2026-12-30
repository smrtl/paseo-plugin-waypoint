// A value that becomes an edit box when pressed, without moving anything around it.
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, View, type TextStyle } from "react-native";
import { IconButton } from "./ui";
import { onLink } from "./web";

export function Editable(props: {
  theme: PluginTheme;
  label: string;
  value: string;
  multiline?: boolean;
  textStyle: TextStyle;
  startEditing?: boolean;
  /** `was` is the value the edit started from. Returns whether it was saved; the box stays open otherwise. */
  onSave(value: string, was: string): Promise<boolean>;
  /** How the value reads when not being edited. */
  children: React.ReactNode;
}) {
  const { theme, multiline } = props;
  const [draft, setDraft] = useState<string | null>(props.startEditing ? props.value : null);
  // Kept from when the box opened, as the value refreshes under it.
  const [was, setWas] = useState(props.value);
  const [height, setHeight] = useState(0);
  // The same box in both states, so the text does not move.
  const box = { borderWidth: 1, borderRadius: 6, padding: 6, marginHorizontal: -7 };

  async function save() {
    if (draft === null) return;
    if (draft === was || (await props.onSave(draft, was))) setDraft(null);
  }

  if (draft === null) {
    return (
      <Pressable
        accessibilityLabel={`${props.label}. Press to edit`}
        onPress={(e) => {
          if (onLink(e)) return;
          setWas(props.value);
          setDraft(props.value);
        }}
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
        // The outline on hover says it can be edited.
        style={(state) => [box, { borderColor: (state as { hovered?: boolean }).hovered ? theme.colors.border : "transparent" }]}
      >
        {props.children}
      </Pressable>
    );
  }
  return (
    // OK and Cancel sit inside the box, so nothing below it moves.
    <View>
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
            // Room for the buttons: beside a single line, under several.
            paddingRight: multiline ? 6 : 64,
            paddingBottom: multiline ? 34 : 6,
            // As tall as what was shown, and enough for a few lines when it was nearly empty.
            height: multiline ? Math.max(height, 100) : height || undefined,
          },
        ]}
      />
      <View style={{ position: "absolute", right: -4, bottom: multiline ? 3 : 0, top: multiline ? undefined : 0, flexDirection: "row", alignItems: "center" }}>
        <IconButton theme={theme} icon="Check" label="OK" onPress={save} />
        <IconButton theme={theme} icon="X" label="Cancel" onPress={() => setDraft(null)} />
      </View>
    </View>
  );
}
