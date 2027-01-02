import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { DEFAULT_SETTINGS, type Settings } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import { useGlobalSettings, usePresets, useRefresh } from "./data";
import { Controls, Page } from "./form";
import { doneOptions } from "./done";
import { Presets } from "./presets";
import { Button, PageHeader, styles, TextButton } from "./ui";

type NumberKey = {
  [K in keyof Settings]: Settings[K] extends number ? K : never;
}[keyof Settings];

const ROUTES = { github: "GitHub pull requests", remote: "Push the base branch", local: "Merge locally" } as const;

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
const ADVANCED_KEYS: (keyof Settings)[] = [
  ...ADVANCED.map(([k]) => k),
  "setupNotice",
  "branchPattern",
  "baseBranch",
];

export function ProjectSettings(props: {
  theme: PluginTheme;
  project: ProjectRecord;
  onBack(): void;
  onArchived?(): void;
}) {
  const { theme, project } = props;
  const update = useRpc(RPC["project.update"]);
  const setDefault = useRpc(RPC["preset.set-default"]);
  const remove = useRpc(RPC["project.archive"]);
  const refresh = useRefresh();
  const presets = usePresets();
  const cap = useGlobalSettings().data?.maxAgents;
  const getStatus = useRpc(RPC["engine.status"]);
  const status = useQuery({
    queryKey: ["waypoint", "status", project.id, "settings"],
    queryFn: () => getStatus({ project: project.id }) as Promise<EngineStatus>,
  });
  const detected = status.data?.forge.detected;
  const [name, setName] = useState(project.name);
  const [prefix, setPrefix] = useState(project.prefix);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [advanced, setAdvanced] = useState(false);
  const [managing, setManaging] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Remounts the inputs, which keep their own text, after a reset.
  const [resets, setResets] = useState(0);
  // The same for the name and prefix after a save, which may tidy what was typed.
  const [saves, setSaves] = useState(0);
  const value = { ...project.settings, ...draft };
  const set = (patch: Partial<Settings>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = name !== project.name || prefix !== project.prefix || Object.keys(draft).length > 0;
  const changedAdvanced = ADVANCED_KEYS.filter((k) => value[k] !== DEFAULT_SETTINGS[k]).length;
  const blank = [...MAIN, ...ADVANCED].find(([k]) => Number.isNaN(draft[k]))?.[1];

  const save = useMutation({
    mutationFn: (sent: { name: string; prefix: string; settings: Partial<Settings> }) =>
      update({ project: project.id, ...sent }) as Promise<ProjectRecord>,
    onSuccess: async (saved, sent) => {
      // First, as the page would show the old values until the saved ones are read.
      await refresh();
      // What was changed since the save began is still to be saved.
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => v !== sent.settings[k as keyof Settings])));
      setName((now) => (now === sent.name ? saved.name : now));
      setPrefix((now) => (now === sent.prefix ? saved.prefix : now));
      if (saved.name !== sent.name || saved.prefix !== sent.prefix) setSaves((n) => n + 1);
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
      props.onArchived?.();
    },
  });
  const failed = save.error ?? choose.error ?? presets.error;
  const { muted, error } = styles(theme);

  const numbers = (fields: typeof MAIN) =>
    fields.map(([key, label, unit]) => (
      <SettingsInput
        key={`${key}-${resets}`}
        label={label}
        hint={
          key === "maxAgents" && cap !== undefined && value.maxAgents > cap
            ? `Limited to ${cap} by the global settings`
            : `Default ${DEFAULT_SETTINGS[key] / unit}`
        }
        initialValue={Number.isNaN(value[key]) ? "" : String(value[key] / unit)}
        onChangeText={(t) => set({ [key]: t.trim() ? Math.round(Number(t) * unit) : Number.NaN })}
      />
    ));
  const presetOptions = (presets.data ?? []).map((p) => ({ label: p.name, value: p.name }));

  return (
    <Page>
      {managing ? (
        <>
          <PageHeader theme={theme} title="Agent presets" backLabel="Back to settings" onBack={() => setManaging(false)} />
          <Presets theme={theme} title="Presets" />
        </>
      ) : null}
      {/* Hidden rather than removed, so that unsaved changes survive the visit. */}
      <View style={{ display: managing ? "none" : "flex" }}>
        <PageHeader theme={theme} title={`${project.name} settings`} backLabel="Back" onBack={props.onBack} />
        <SettingsSection title="Project">
          <SettingsCard>
            <SettingsInput key={`name-${saves}`} label="Name" initialValue={name} onChangeText={setName} />
            <SettingsInput
              key={`prefix-${saves}`}
              label="Key prefix"
              hint="Old keys keep working after a change."
              initialValue={prefix}
              onChangeText={(t) => setPrefix(t.trim().toUpperCase())}
            />
            <SettingsSelect
              label="Show done tasks for"
              hint={`Default ${DEFAULT_SETTINGS.doneDays} days`}
              value={String(value.doneDays)}
              options={doneOptions(value.doneDays)}
              onValueChange={(days) => set({ doneDays: Number(days) })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Agents">
          <SettingsCard>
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
            <SettingsRow label="Agent presets" hint="Shared by all projects.">
              <Button theme={theme} label="Manage" onPress={() => setManaging(true)} />
            </SettingsRow>
            {numbers(MAIN)}
            <SettingsSelect
              label="Fix non-blocking findings"
              hint="Sends an approved task back to the developer, while a review round is left."
              value={value.fixFindings}
              options={[
                { value: "never", label: "Never" },
                { value: "first_review", label: "In the first review" },
                { value: "while_rounds_left", label: "While rounds are left" },
              ]}
              onValueChange={(fixFindings) => set({ fixFindings })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Merging">
          <SettingsCard>
            <SettingsSwitch
              label="Merge approved work automatically"
              hint="Off, you merge it yourself."
              value={value.mergeMode === "auto"}
              onValueChange={(on) => set({ mergeMode: on ? "auto" : "manual" })}
            />
            <SettingsSwitch
              label="Archive the workspace when a task is done"
              value={value.archiveWorkspaceOnDone}
              onValueChange={(archiveWorkspaceOnDone) => set({ archiveWorkspaceOnDone })}
            />
            <SettingsSelect
              label="How work is merged"
              hint="Automatic goes by the repository's remote."
              value={value.forge}
              options={[
                { value: "auto", label: detected ? `Automatic (${ROUTES[detected]})` : "Automatic" },
                ...(["github", "remote", "local"] as const).map((v) => ({ value: v, label: ROUTES[v] })),
              ]}
              onValueChange={(forge) => set({ forge })}
            />
            <SettingsSelect
              label="Merge method"
              value={value.mergeMethod}
              options={[
                { value: "merge", label: "Merge commit" },
                { value: "squash", label: "Squash" },
                { value: "rebase", label: "Rebase" },
              ]}
              onValueChange={(mergeMethod) => set({ mergeMethod })}
            />
            <SettingsInput
              key={`check-${resets}`}
              label="Check before merging"
              hint="A shell command run in the task's workspace. It must pass for an approval to be merged."
              initialValue={value.checkCommand}
              onChangeText={(t) => set({ checkCommand: t.trim() })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection
          title="Advanced"
          trailing={
            <TextButton
              theme={theme}
              muted
              icon={advanced ? "ChevronDown" : "ChevronRight"}
              label={`${advanced ? "Hide" : "Show"}${changedAdvanced ? ` · ${changedAdvanced} changed` : ""}`}
              accessibilityLabel={`Advanced settings${changedAdvanced ? `, ${changedAdvanced} changed` : ""}`}
              expanded={advanced}
              onPress={() => setAdvanced((v) => !v)}
            />
          }
        >
          {advanced ? (
            <>
              <SettingsCard>
                {numbers(ADVANCED)}
                <SettingsSwitch
                  label="Warn agents about worktree setup"
                  hint="Tells them to wait for a setup script that may still be running."
                  value={value.setupNotice}
                  onValueChange={(setupNotice) => set({ setupNotice })}
                />
                <SettingsInput
                  key={`branch-${resets}`}
                  label="Branch name pattern"
                  hint={`Default ${DEFAULT_SETTINGS.branchPattern}`}
                  initialValue={value.branchPattern}
                  onChangeText={(branchPattern) => set({ branchPattern })}
                />
                <SettingsInput
                  key={`base-${resets}`}
                  label="Base branch"
                  hint="Empty uses the repository's default."
                  initialValue={value.baseBranch}
                  onChangeText={(t) => set({ baseBranch: t.trim() })}
                />
              </SettingsCard>
              <Controls>
                <Button
                  theme={theme}
                  label="Reset to defaults"
                  disabled={!changedAdvanced}
                  onPress={() => {
                    set(Object.fromEntries(ADVANCED_KEYS.map((k) => [k, DEFAULT_SETTINGS[k]])));
                    setResets((n) => n + 1);
                  }}
                />
              </Controls>
            </>
          ) : null}
        </SettingsSection>

        <View style={{ gap: 8, marginBottom: 32 }}>
          {failed ? <Text style={error}>{failed.message}</Text> : null}
          {blank ? <Text style={error}>Enter a number for “{blank}”.</Text> : null}
          <Controls>
            {save.isSuccess && !dirty ? <Text style={muted}>Saved</Text> : null}
            <Button theme={theme} label="Save" selected disabled={!dirty || !!blank || save.isPending} onPress={() => save.mutate({ name, prefix, settings: draft })} />
          </Controls>
        </View>

        <SettingsSection title="Danger zone">
          <SettingsCard>
            <SettingsRow
              label="Archive this project"
              error={drop.error?.message}
              hint="Hides the project and its tasks, and keeps everything. Restore it, or delete it for good, from the list of archived projects. The Paseo project is not touched."
            >
              <Controls>
                {confirming ? <Button theme={theme} label="Cancel" onPress={() => setConfirming(false)} /> : null}
                <Button
                  theme={theme}
                  danger
                  label={confirming ? `Yes, archive ${project.name}` : "Archive project"}
                  onPress={() => (confirming ? drop.mutate() : setConfirming(true))}
                />
              </Controls>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      </View>
    </Page>
  );
}
