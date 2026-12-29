// Agent presets of one project (spec 5): who runs a task, and with which instructions.
import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo } from "@getpaseo/plugin/client";
import { SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Preset, ProjectRecord } from "../shared/core/ports";
import { useAct, usePresets } from "./data";
import { Button, Field, styles } from "./ui";

export function Presets({ theme, project }: { theme: PluginTheme; project: ProjectRecord }) {
  const presets = usePresets(project.id);
  const [editing, setEditing] = useState<string | null>(null);
  const { text, muted, row } = styles(theme);
  return (
    <SettingsSection title="Agent presets">
      {presets.data?.map((preset) =>
        editing === preset.id ? (
          <Editor key={preset.id} theme={theme} project={project} preset={preset} onClose={() => setEditing(null)} />
        ) : (
          <View key={preset.id} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <View style={{ flex: 1 }}>
              <Text style={text}>{preset.name}</Text>
              <Text style={muted}>{preset.provider || "No model chosen yet"}</Text>
            </View>
            <Button theme={theme} label="Edit" onPress={() => setEditing(preset.id)} />
          </View>
        ),
      )}
      {editing === "new" ? (
        <Editor theme={theme} project={project} onClose={() => setEditing(null)} />
      ) : (
        <View style={row}>
          <Button theme={theme} label="New preset" onPress={() => setEditing("new")} />
        </View>
      )}
    </SettingsSection>
  );
}

function Editor(props: { theme: PluginTheme; project: ProjectRecord; preset?: Preset; onClose(): void }) {
  const { theme, project, preset } = props;
  const act = useAct();
  const { row } = styles(theme);
  const [draft, setDraft] = useState({
    name: preset?.name ?? "",
    description: preset?.description ?? "",
    provider: preset?.provider ?? "",
    mode: preset?.mode ?? "",
    thinking: preset?.thinking ?? "",
    prompt: preset?.prompt ?? "",
  });
  const fields: ["name" | "description" | "prompt", string][] = [
    ["name", "Name"],
    ["description", "Description"],
    ["prompt", "Instructions for the agent"],
  ];
  // What this host can actually run.
  const paseo = usePaseo();
  const host = useQuery({ queryKey: ["waypoint", "providers"], queryFn: () => paseo.providers.snapshot() });
  const models = (host.data?.entries ?? []).flatMap((entry) =>
    (entry.models ?? []).map((model) => ({ entry, model, value: `${entry.provider}/${model.id}` })),
  );
  const current = models.find((m) => m.value === draft.provider);
  /** Keeps a saved value selectable even if the host no longer offers it. */
  const options = (none: string, offered: { label: string; value: string }[], saved: string) => [
    { label: none, value: "" },
    ...offered,
    ...(saved && !offered.some((o) => o.value === saved) ? [{ label: saved, value: saved }] : []),
  ];

  async function save() {
    const { name, mode, thinking, ...rest } = draft;
    const values = { ...rest, mode: mode.trim() || null, thinking: thinking.trim() || null };
    const saved = preset
      ? await act("preset.update", {
          project: project.id,
          name: preset.name,
          ...(name !== preset.name && { newName: name }),
          ...values,
        })
      : await act("preset.create", { project: project.id, name, ...values });
    if (saved) props.onClose();
  }

  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}>
      {fields.map(([field, label]) => (
        <View key={field} style={{ gap: 4 }}>
          <Text style={styles(theme).muted}>{label}</Text>
          <Field
            theme={theme}
            label={label}
            initial={draft[field]}
            multiline={field === "prompt"}
            onChange={(value) => setDraft((d) => ({ ...d, [field]: value }))}
          />
        </View>
      ))}
      <SettingsSelect
        label="Model"
        value={draft.provider}
        options={options(
          "Not chosen",
          models.map((m) => ({ label: `${m.entry.label ?? m.entry.provider}: ${m.model.label}`, value: m.value })),
          draft.provider,
        )}
        onValueChange={(provider) => setDraft((d) => ({ ...d, provider, mode: "", thinking: "" }))}
      />
      <SettingsSelect
        label="Permission mode"
        value={draft.mode}
        options={options(
          "Provider default",
          (current?.entry.modes ?? []).map((m) => ({ label: m.label, value: m.id })),
          draft.mode,
        )}
        onValueChange={(mode) => setDraft((d) => ({ ...d, mode }))}
      />
      <SettingsSelect
        label="Thinking level"
        value={draft.thinking}
        options={options(
          "Model default",
          (current?.model.thinkingOptions ?? []).map((o) => ({ label: o.label, value: o.id })),
          draft.thinking,
        )}
        onValueChange={(thinking) => setDraft((d) => ({ ...d, thinking }))}
      />
      <View style={row}>
        <Button theme={theme} selected label="Save preset" onPress={save} />
        <Button theme={theme} label="Cancel" onPress={props.onClose} />
        {preset ? (
          <Button
            theme={theme}
            danger
            label="Delete preset"
            onPress={async () => {
              if (await act("preset.delete", { project: project.id, name: preset.name })) props.onClose();
            }}
          />
        ) : null}
      </View>
    </View>
  );
}
