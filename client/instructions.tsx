// An agent's instructions are long text, so they are read and edited in a dialog (spec 11.8).
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { builtInPrompt } from "../shared/core/prompts";
import { BACKDROP } from "./colors";
import { useKeyboardOverlap } from "./keyboard";
import { Button, IconButton, styles } from "./ui";

/**
 * Most of the window, up to a comfortable line length. All of it when the window is narrow.
 * Either way no more than the on-screen keyboard leaves, so that the buttons stay in reach.
 */
function Dialog(props: {
  theme: PluginTheme;
  title: string;
  onClose(): void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { theme } = props;
  const window = useWindowDimensions();
  const narrow = window.width < 600;
  const { heading, row } = styles(theme);
  const root = useRef<View>(null);
  const keyboard = useKeyboardOverlap(root);
  return (
    <Modal transparent visible onRequestClose={props.onClose}>
      {/* A press beside the dialog does nothing, so that it cannot throw text away. */}
      <View
        ref={root}
        collapsable={false}
        style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: keyboard, backgroundColor: BACKDROP }}
      >
        <View
          style={{
            width: narrow ? window.width : Math.min(820, window.width - 48),
            height: narrow ? "100%" : window.height * 0.85,
            maxHeight: "100%",
            gap: 10,
            padding: 16,
            borderRadius: narrow ? 0 : 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text accessibilityRole="header" style={[heading, { flex: 1 }]}>
              {props.title}
            </Text>
            <IconButton theme={theme} icon="X" label="Close" onPress={props.onClose} />
          </View>
          {props.children}
          {props.footer ? <View style={row}>{props.footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

const box = (theme: PluginTheme) => ({
  borderWidth: 1,
  borderRadius: 6,
  borderColor: theme.colors.border,
  backgroundColor: theme.colors.surface1,
});

/** The start of the text in the form; a press opens all of it for editing. */
export function Instructions(props: { theme: PluginTheme; title: string; value: string; onChange(value: string): void }) {
  const { theme, value } = props;
  const { text, muted } = styles(theme);
  // Null while the dialog is closed.
  const [draft, setDraft] = useState<string | null>(null);
  const close = () => setDraft(null);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Edit instructions"
        onPress={() => setDraft(value)}
        style={[box(theme), { padding: 8, minHeight: 96, gap: 6 }]}
      >
        <Text style={value ? text : muted} numberOfLines={4}>
          {value || "None yet"}
        </Text>
        <Text style={[muted, { marginTop: "auto", alignSelf: "flex-end" }]}>Edit</Text>
      </Pressable>
      {draft === null ? null : (
        <Dialog
          theme={theme}
          title={props.title}
          // The X and Escape leave only what is unchanged; Cancel says to drop the edits.
          onClose={() => {
            if (draft === value) close();
          }}
          footer={
            <>
              <Button
                theme={theme}
                selected
                label="Done"
                onPress={() => {
                  props.onChange(draft);
                  close();
                }}
              />
              <Button theme={theme} label="Cancel" onPress={close} />
              <Text style={muted}>Kept once you save the preset.</Text>
            </>
          }
        >
          <TextInput
            accessibilityLabel="Instructions for the agent"
            placeholder="How this agent should work"
            placeholderTextColor={theme.colors.foregroundMuted}
            value={draft}
            onChangeText={setDraft}
            autoFocus
            multiline
            style={[box(theme), text, { flex: 1, padding: 12, textAlignVertical: "top" }]}
          />
        </Dialog>
      )}
    </>
  );
}

/** Waypoint's own part of the prompt, to read. */
export function BuiltInInstructions({ theme, onClose }: { theme: PluginTheme; onClose(): void }) {
  const { text, muted, row } = styles(theme);
  const [role, setRole] = useState<"developer" | "reviewer">("developer");
  return (
    <Dialog theme={theme} title="Built-in instructions" onClose={onClose}>
      <Text style={muted}>Every agent gets these from Waypoint. A preset's instructions are added at the end.</Text>
      <View style={row}>
        <Button theme={theme} selected={role === "developer"} label="Developer" onPress={() => setRole("developer")} />
        <Button theme={theme} selected={role === "reviewer"} label="Reviewer" onPress={() => setRole("reviewer")} />
      </View>
      <ScrollView key={role} style={[box(theme), { flex: 1 }]} contentContainerStyle={{ padding: 12 }}>
        <Text selectable style={[text, { lineHeight: Math.round((text.fontSize ?? 14) * 1.45) }]}>
          {builtInPrompt(role)}
        </Text>
      </ScrollView>
    </Dialog>
  );
}
