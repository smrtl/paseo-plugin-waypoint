import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { DEFAULT_SETTINGS, type Settings } from "../shared/core/model";
import type { Preset, ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import { useRefresh } from "./data";
import { Button, styles } from "./ui";

type NumberKey = {
  [K in keyof Settings]: Settings[K] extends number ? K : never;
}[keyof Settings];

/** Label, and how many milliseconds or items one typed unit stands for. */
const MAIN: [NumberKey, string, number][] = [
  ["maxAgents", "Agents working at once", 1],
  ["maxRounds", "Review rounds before asking you", 1],
];
const ADVANCED: [NumberKey, string, number][] = [
  ["maxOpenTasks", "Tasks open at once", 1],
  ["maxProposalsPerSession", "Proposals per agent session", 1],
  ["stalledAfterMs", "Minutes before an agent counts as stalled", 60_000],
  ["idleNudgeAfterMs", "Seconds before an idle agent is nudged", 1000],
  ["maxNudges", "Nudges before asking you", 1],
];

export function ProjectSettings(props: {
  theme: PluginTheme;
  project: ProjectRecord;
  onClose(): void;
}) {
  const { theme, project } = props;
  const update = useRpc(RPC["project.update"]);
  const setDefault = useRpc(RPC["preset.set-default"]);
  const remove = useRpc(RPC["project.remove"]);
  const listPresets = useRpc(RPC["preset.list"]);
  const refresh = useRefresh();
  const presets = useQuery({
    queryKey: ["waypoint", "presets", project.id],
    queryFn: () => listPresets({ project: project.id }) as Promise<Preset[]>,
  });

  const [name, setName] = useState(project.name);
  const [prefix, setPrefix] = useState(project.prefix);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [advanced, setAdvanced] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Remounts the inputs, which keep their own text, after a reset.
  const [resets, setResets] = useState(0);
  const value = { ...project.settings, ...draft };
  const set = (patch: Partial<Settings>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = name !== project.name || prefix !== project.prefix || Object.keys(draft).length > 0;
  const changedAdvanced = [...ADVANCED.map(([k]) => k), "mergeMethod", "archiveWorkspaceOnDone", "branchPattern"]
    .filter((k) => value[k as keyof Settings] !== DEFAULT_SETTINGS[k as keyof Settings]).length;

  const save = useMutation({
    mutationFn: () => update({ project: project.id, name, prefix, settings: draft }),
    onSuccess: () => {
      setDraft({});
      void refresh();
    },
  });
  const choose = useMutation({
    mutationFn: (input: { role: "developer" | "reviewer"; name: string }) =>
      setDefault({ project: project.id, ...input }),
    onSuccess: refresh,
  });
  const drop = useMutation({
    mutationFn: () => remove({ project: project.id }),
    onSuccess: () => {
      void refresh();
      props.onClose();
    },
  });
  const failed = save.error ?? choose.error ?? drop.error ?? presets.error;
  const { muted, heading, error } = styles(theme);

  const numbers = (fields: typeof MAIN) =>
    fields.map(([key, label, unit]) => (
      <SettingsInput
        key={`${key}-${resets}`}
        label={label}
        hint={`Default ${DEFAULT_SETTINGS[key] / unit}`}
        initialValue={String(value[key] / unit)}
        onChangeText={(t) => set({ [key]: t.trim() ? Math.round(Number(t) * unit) : Number.NaN })}
      />
    ));
  const presetOptions = (presets.data ?? []).map((p) => ({ label: p.name, value: p.name }));

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Button theme={theme} label="Back" onPress={props.onClose} />
        <Text style={heading}>{project.name} settings</Text>
      </View>
      <SettingsSection title="Project">
        <SettingsInput label="Name" initialValue={project.name} onChangeText={setName} />
        <SettingsInput
          label="Key prefix"
          hint="Renaming changes the keys shown. Old keys keep working."
          initialValue={project.prefix}
          onChangeText={(t) => setPrefix(t.trim().toUpperCase())}
        />
      </SettingsSection>
      <SettingsSection title="Automation">
        <Text style={muted}>These take effect once the engine is built.</Text>
        <SettingsSelect
          label="Default developer preset"
          value={project.defaultDeveloperPreset}
          options={presetOptions}
          onValueChange={(name) => choose.mutate({ role: "developer", name })}
        />
        <SettingsSelect
          label="Default reviewer preset"
          value={project.defaultReviewerPreset}
          options={presetOptions}
          onValueChange={(name) => choose.mutate({ role: "reviewer", name })}
        />
        <SettingsSelect
          label="Merging"
          value={value.mergeMode}
          options={[
            { label: "I merge approved pull requests", value: "manual" },
            { label: "Merge automatically", value: "auto" },
          ]}
          onValueChange={(mergeMode) => set({ mergeMode })}
        />
        {numbers(MAIN)}
      </SettingsSection>
      <View style={{ alignItems: "flex-start" }}>
        <Button
          theme={theme}
          label={`${advanced ? "Hide" : "Show"} advanced${changedAdvanced ? ` (${changedAdvanced} changed)` : ""}`}
          onPress={() => setAdvanced((v) => !v)}
        />
      </View>
      {advanced ? (
        <SettingsSection title="Advanced">
          {numbers(ADVANCED)}
          <SettingsSelect
            label="Merge method"
            value={value.mergeMethod}
            options={(["squash", "merge", "rebase"] as const).map((v) => ({ label: v, value: v }))}
            onValueChange={(mergeMethod) => set({ mergeMethod })}
          />
          <SettingsSwitch
            label="Archive the workspace when a task is done"
            value={value.archiveWorkspaceOnDone}
            onValueChange={(archiveWorkspaceOnDone) => set({ archiveWorkspaceOnDone })}
          />
          <SettingsInput
            key={`branch-${resets}`}
            label="Branch name pattern"
            hint={`Default ${DEFAULT_SETTINGS.branchPattern}`}
            initialValue={value.branchPattern}
            onChangeText={(branchPattern) => set({ branchPattern })}
          />
          <SettingsAction
            label="Advanced settings"
            actionLabel="Reset to defaults"
            disabled={!changedAdvanced}
            onPress={() => {
              const defaults = [...ADVANCED.map(([k]) => k), "mergeMethod", "archiveWorkspaceOnDone", "branchPattern"];
              set(Object.fromEntries(defaults.map((k) => [k, DEFAULT_SETTINGS[k as keyof Settings]])));
              setResets((n) => n + 1);
            }}
          />
        </SettingsSection>
      ) : null}
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Button theme={theme} label="Save" selected disabled={!dirty || save.isPending} onPress={() => save.mutate()} />
        {save.isSuccess && !dirty ? <Text style={muted}>Saved</Text> : null}
      </View>
      <SettingsSection title="Remove from Waypoint">
        <Text style={muted}>
          Hides the project and its tasks. Nothing is deleted, and adding it again brings everything back. The
          Paseo project is not touched.
        </Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button
            theme={theme}
            danger
            label={confirming ? `Yes, remove ${project.name}` : "Remove project"}
            onPress={() => (confirming ? drop.mutate() : setConfirming(true))}
          />
          {confirming ? <Button theme={theme} label="Cancel" onPress={() => setConfirming(false)} /> : null}
        </View>
      </SettingsSection>
    </View>
  );
}
