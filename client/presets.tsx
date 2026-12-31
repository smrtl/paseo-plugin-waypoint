// The agent presets, one list for all projects (spec 3.1): who runs a task, and with which instructions.
import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Preset, ProjectRecord } from "../shared/core/ports";
import { agentState, useEngineStatuses } from "./automation";
import { automationColor } from "./colors";
import { useAct, usePresets, useProjects } from "./data";
import { FORM_WIDTH, FormRow, ListCard, Select } from "./form";
import { BuiltInInstructions, Instructions } from "./instructions";
import { Button, Field, styles, TextButton } from "./ui";

export function Presets({ theme }: { theme: PluginTheme }) {
  const presets = usePresets();
  const projects = useProjects().projects.data ?? [];
  const statuses = useEngineStatuses(projects);
  const act = useAct();
  const [editing, setEditing] = useState<string | null>(null);
  const [builtIn, setBuiltIn] = useState(false);
  const { text, muted, row } = styles(theme);
  const usedBy = (name: string, field: keyof ProjectRecord) =>
    projects.filter((p) => p[field] === name).map((p) => p.prefix);
  return (
    <View style={{ gap: 10, width: "100%", maxWidth: FORM_WIDTH }}>
      <Text style={muted}>Shared by all projects. Each project picks its default developer and reviewer in its settings.</Text>
      <View style={row}>
        <TextButton theme={theme} icon="ScrollText" label="View built-in instructions" onPress={() => setBuiltIn(true)} />
      </View>
      {builtIn ? <BuiltInInstructions theme={theme} onClose={() => setBuiltIn(false)} /> : null}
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
          <ListCard key={preset.id} theme={theme}>
            <View style={{ flex: 1 }}>
              <Text style={[text, { fontWeight: "600" }]}>{preset.name}</Text>
              <Text style={muted}>{preset.provider || "No model chosen yet"}</Text>
              {uses.length ? <Text style={muted}>{uses.join(" · ")}</Text> : null}
              {preset.provider ? (
                <Text style={[muted, hold ? { color: automationColor(theme, "limited") } : null]}>{agentState({ hold, working })}</Text>
              ) : null}
            </View>
            {hold ? <Button theme={theme} label="Try now" onPress={() => act("preset.release", { name: preset.name })} /> : null}
            <Button theme={theme} label="Edit" onPress={() => setEditing(preset.id)} />
          </ListCard>
        );
      })}
      {editing === "new" ? (
        <Editor theme={theme} onClose={() => setEditing(null)} />
      ) : (
        <View style={row}>
          <Button theme={theme} label="New preset" onPress={() => setEditing("new")} />
        </View>
      )}
    </View>
  );
}

function Editor(props: { theme: PluginTheme; preset?: Preset; onClose(): void }) {
  const { theme, preset } = props;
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
  const fields: ["name" | "description", string][] = [
    ["name", "Name"],
    ["description", "Description"],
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
          name: preset.name,
          ...(name !== preset.name && { newName: name }),
          ...values,
        })
      : await act("preset.create", { name, ...values });
    if (saved) props.onClose();
  }

  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}>
      {fields.map(([field, label]) => (
        <FormRow key={field} theme={theme} label={label}>
          <Field
            theme={theme}
            label={label}
            initial={draft[field]}
            onChange={(value) => setDraft((d) => ({ ...d, [field]: value }))}
          />
        </FormRow>
      ))}
      <FormRow theme={theme} label="Instructions for the agent" hint="Added to the built-in ones">
        <Instructions
          theme={theme}
          title={draft.name ? `Instructions for ${draft.name}` : "Instructions"}
          value={draft.prompt}
          onChange={(prompt) => setDraft((d) => ({ ...d, prompt }))}
        />
      </FormRow>
      <FormRow theme={theme} label="Model">
        <Select
          theme={theme}
          label="Model"
          value={draft.provider}
          options={options(
            "Not chosen",
            models.map((m) => ({ label: `${m.entry.label ?? m.entry.provider}: ${m.model.label}`, value: m.value })),
            draft.provider,
          )}
          onChange={(provider) => setDraft((d) => ({ ...d, provider, mode: "", thinking: "" }))}
        />
      </FormRow>
      <FormRow theme={theme} label="Permission mode">
        <Select
          theme={theme}
          label="Permission mode"
          value={draft.mode}
          options={options(
            "Provider default",
            (current?.entry.modes ?? []).map((m) => ({ label: m.label, value: m.id })),
            draft.mode,
          )}
          onChange={(mode) => setDraft((d) => ({ ...d, mode }))}
        />
      </FormRow>
      <FormRow theme={theme} label="Thinking level">
        <Select
          theme={theme}
          label="Thinking level"
          value={draft.thinking}
          options={options(
            "Model default",
            (current?.model.thinkingOptions ?? []).map((o) => ({ label: o.label, value: o.id })),
            draft.thinking,
          )}
          onChange={(thinking) => setDraft((d) => ({ ...d, thinking }))}
        />
      </FormRow>
      <View style={row}>
        <Button theme={theme} selected label="Save preset" onPress={save} />
        <Button theme={theme} label="Cancel" onPress={props.onClose} />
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
      </View>
    </View>
  );
}
