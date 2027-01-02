// The agent presets, one list for all projects (spec 3.1): who runs a task, and with which instructions.
import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Preset, ProjectRecord } from "../shared/core/ports";
import { agentState, useEngineStatuses } from "./automation";
import { automationColor } from "./colors";
import { useAct, usePresets, useProjects } from "./data";
import { Controls } from "./form";
import { BuiltInInstructions, Instructions } from "./instructions";
import { Button, styles, TextButton } from "./ui";

export function Presets({ theme, title = "Agent presets" }: { theme: PluginTheme; title?: string }) {
  const presets = usePresets();
  const projects = useProjects().projects.data ?? [];
  const statuses = useEngineStatuses(projects);
  const act = useAct();
  const [editing, setEditing] = useState<string | null>(null);
  const [builtIn, setBuiltIn] = useState(false);
  const { muted } = styles(theme);
  const usedBy = (name: string, field: keyof ProjectRecord) =>
    projects.filter((p) => p[field] === name).map((p) => p.prefix);
  return (
    <SettingsSection
      title={title}
      trailing={<TextButton theme={theme} muted icon="ScrollText" label="View built-in instructions" onPress={() => setBuiltIn(true)} />}
    >
      {builtIn ? <BuiltInInstructions theme={theme} onClose={() => setBuiltIn(false)} /> : null}
      <Text style={[muted, { marginBottom: 8, paddingHorizontal: 4 }]}>Shared by all projects. Each project picks its default developer and reviewer in its settings.</Text>
      <View style={{ gap: 8 }}>
        {presets.data?.map((preset) => {
          if (editing === preset.id) {
            return <Editor key={preset.id} theme={theme} preset={preset} onClose={() => setEditing(null)} />;
          }
          const uses = [
            ["developer", usedBy(preset.name, "defaultDeveloperPreset")] as const,
            ["reviewer", usedBy(preset.name, "defaultReviewerPreset")] as const,
          ].flatMap(([role, where]) => (where.length ? [`Default ${role} in ${where.join(", ")}`] : []));
          const hold = preset.hold ?? null;
          const working = statuses.flatMap((s) => s?.agents.find((a) => a.preset === preset.name)?.working ?? []);
          return (
            <SettingsCard key={preset.id}>
              <SettingsRow label={preset.name} hint={[preset.provider || "No model chosen yet", ...uses].join(" · ")}>
                <Controls>
                  {preset.provider ? (
                    <Text style={[muted, hold ? { color: automationColor(theme, "limited") } : null]}>{agentState({ hold, working })}</Text>
                  ) : null}
                  {hold ? <Button theme={theme} label="Try now" onPress={() => act("preset.release", { name: preset.name })} /> : null}
                  <Button theme={theme} label="Edit" onPress={() => setEditing(preset.id)} />
                </Controls>
              </SettingsRow>
            </SettingsCard>
          );
        })}
        {editing === "new" ? (
          <Editor theme={theme} onClose={() => setEditing(null)} />
        ) : (
          <Controls>
            <Button theme={theme} label="New preset" onPress={() => setEditing("new")} />
          </Controls>
        )}
      </View>
    </SettingsSection>
  );
}

function Editor(props: { theme: PluginTheme; preset?: Preset; onClose(): void }) {
  const { theme, preset } = props;
  const act = useAct();
  const [draft, setDraft] = useState({
    name: preset?.name ?? "",
    description: preset?.description ?? "",
    provider: preset?.provider ?? "",
    mode: preset?.mode ?? "",
    thinking: preset?.thinking ?? "",
    prompt: preset?.prompt ?? "",
  });
  const fields: ["name" | "description", string][] = [
    ["name", "Name"],
    ["description", "Description"],
  ];
  // What this host can actually run.
  const paseo = usePaseo();
  const { text, muted } = styles(theme);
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
          name: preset.name,
          ...(name !== preset.name && { newName: name }),
          ...values,
        })
      : await act("preset.create", { name, ...values });
    if (saved) props.onClose();
  }

  return (
    <View style={{ gap: 8 }}>
      <SettingsCard>
        {fields.map(([field, label]) => (
          <SettingsInput key={field} label={label} initialValue={draft[field]} onChangeText={(value) => setDraft((d) => ({ ...d, [field]: value }))} />
        ))}
        {/* Not a row: the text takes the whole width, on any screen. */}
        <View style={{ padding: 16, gap: 8 }}>
          <View style={{ gap: 2 }}>
            <Text style={text}>Instructions for the agent</Text>
            <Text style={muted}>Added to the built-in ones</Text>
          </View>
          <Instructions
            theme={theme}
            title={draft.name ? `Instructions for ${draft.name}` : "Instructions"}
            value={draft.prompt}
            onChange={(prompt) => setDraft((d) => ({ ...d, prompt }))}
          />
        </View>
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
      </SettingsCard>
      <Controls>
        {preset ? (
          <Button
            theme={theme}
            danger
            label="Delete preset"
            onPress={async () => {
              if (await act("preset.delete", { name: preset.name })) props.onClose();
            }}
          />
        ) : null}
        <Button theme={theme} label="Cancel" onPress={props.onClose} />
        <Button theme={theme} selected label="Save preset" onPress={save} />
      </Controls>
    </View>
  );
}
