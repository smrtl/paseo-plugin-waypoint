import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_SETTINGS, type Settings } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import { useGlobalSettings, usePresets, useRefresh } from "./data";
import { DangerZone, FORM_WIDTH, FormRow, FormSection, Select, sectionTitle, Toggle } from "./form";
import { doneOptions } from "./done";
import { Presets } from "./presets";
import { Button, Field, PageHeader, styles } from "./ui";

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
  "mergeMethod",
  "archiveWorkspaceOnDone",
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
  const value = { ...project.settings, ...draft };
  const set = (patch: Partial<Settings>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = name !== project.name || prefix !== project.prefix || Object.keys(draft).length > 0;
  const changedAdvanced = ADVANCED_KEYS.filter((k) => value[k] !== DEFAULT_SETTINGS[k]).length;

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
      props.onArchived?.();
    },
  });
  const failed = save.error ?? choose.error ?? drop.error ?? presets.error;
  const { text, muted, error, row } = styles(theme);

  const numbers = (fields: typeof MAIN) =>
    fields.map(([key, label, unit]) => (
      <FormRow
        key={`${key}-${resets}`}
        theme={theme}
        label={label}
        hint={
          key === "maxAgents" && cap !== undefined && value.maxAgents > cap
            ? `Limited to ${cap} by the global settings`
            : `Default ${DEFAULT_SETTINGS[key] / unit}`
        }
      >
        <Field
          theme={theme}
          label={label}
          initial={String(value[key] / unit)}
          onChange={(t) => set({ [key]: t.trim() ? Math.round(Number(t) * unit) : Number.NaN })}
        />
      </FormRow>
    ));
  const presetOptions = (presets.data ?? []).map((p) => ({ label: p.name, value: p.name }));

  return (
    <View style={{ width: "100%", maxWidth: FORM_WIDTH }}>
      {managing ? (
        <View style={{ gap: 12 }}>
          <PageHeader theme={theme} title="Agent presets" backLabel="Back to settings" onBack={() => setManaging(false)} />
          <Presets theme={theme} />
        </View>
      ) : null}
      {/* Hidden rather than removed, so that unsaved changes survive the visit. */}
      <View style={{ gap: 28, display: managing ? "none" : "flex" }}>
        <PageHeader theme={theme} title={`${project.name} settings`} backLabel="Back" onBack={props.onBack} />
        <FormSection theme={theme} title="Project">
          <FormRow theme={theme} label="Name">
            <Field theme={theme} label="Name" initial={project.name} onChange={setName} />
          </FormRow>
          <FormRow theme={theme} label="Key prefix" hint="Old keys keep working after a change.">
            <Field theme={theme} label="Key prefix" initial={project.prefix} onChange={(t) => setPrefix(t.trim().toUpperCase())} />
          </FormRow>
          <FormRow theme={theme} label="Show done tasks for" hint={`Default ${DEFAULT_SETTINGS.doneDays} days`}>
            <Select
              theme={theme}
              label="Show done tasks for"
              value={String(value.doneDays)}
              options={doneOptions(value.doneDays)}
              onChange={(days) => set({ doneDays: Number(days) })}
            />
          </FormRow>
        </FormSection>
        <FormSection theme={theme} title="Automation">
          <FormRow theme={theme} label="Default developer preset">
            <Select
              theme={theme}
              label="Default developer preset"
              value={project.defaultDeveloperPreset}
              options={presetOptions}
              onChange={(name) => choose.mutate({ role: "developer", name })}
            />
          </FormRow>
          <FormRow theme={theme} label="Default reviewer preset">
            <Select
              theme={theme}
              label="Default reviewer preset"
              value={project.defaultReviewerPreset}
              options={presetOptions}
              onChange={(name) => choose.mutate({ role: "reviewer", name })}
            />
          </FormRow>
          <View style={{ alignItems: "flex-end" }}>
            <Button theme={theme} label="Manage agent presets" onPress={() => setManaging(true)} />
          </View>
          <FormRow theme={theme} label="How work is merged" hint="Automatic goes by the repository's remote.">
            <Select
              theme={theme}
              label="How work is merged"
              value={value.forge}
              options={[
                { value: "auto", label: detected ? `Automatic (${ROUTES[detected]})` : "Automatic" },
                ...(["github", "remote", "local"] as const).map((v) => ({ value: v, label: ROUTES[v] })),
              ]}
              onChange={(forge) => set({ forge })}
            />
          </FormRow>
          <FormRow theme={theme} label="Merging">
            <Select
              theme={theme}
              label="Merging"
              value={value.mergeMode}
              options={[
                { label: "I merge approved work", value: "manual" },
                { label: "Merge automatically", value: "auto" },
              ]}
              onChange={(mergeMode) => set({ mergeMode })}
            />
          </FormRow>
          <FormRow theme={theme} label="Check before merging" hint="A shell command run in the task's workspace. It must pass for an approval to be merged.">
            <Field
              key={`check-${resets}`}
              theme={theme}
              label="Check before merging"
              initial={value.checkCommand}
              onChange={(t) => set({ checkCommand: t.trim() })}
            />
          </FormRow>
          {numbers(MAIN)}
          <FormRow theme={theme} label="Fix non-blocking findings" hint="Sends an approved task back to the developer, while a review round is left.">
            <Select
              theme={theme}
              label="Fix non-blocking findings"
              value={value.fixFindings}
              options={[
                { value: "never", label: "Never" },
                { value: "first_review", label: "In the first review" },
                { value: "while_rounds_left", label: "While rounds are left" },
              ]}
              onChange={(fixFindings) => set({ fixFindings })}
            />
          </FormRow>
        </FormSection>

        <View style={advanced ? { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 } : null}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Advanced settings"
            accessibilityState={{ expanded: advanced }}
            onPress={() => setAdvanced((v) => !v)}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: advanced ? 12 : 0 }}
          >
            <Icon name={advanced ? "ChevronDown" : "ChevronRight"} size={16} color={theme.colors.foregroundMuted} />
            <Text style={sectionTitle(theme)}>Advanced</Text>
            {changedAdvanced ? <Text style={muted}>{changedAdvanced} changed</Text> : null}
            {advanced ? null : <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />}
          </Pressable>
          {advanced ? (
            <View style={{ gap: 8, padding: 12, paddingTop: 4 }}>
              {numbers(ADVANCED)}
              <FormRow theme={theme} label="Merge method">
                <Select
                  theme={theme}
                  label="Merge method"
                  value={value.mergeMethod}
                  options={(["merge", "squash", "rebase"] as const).map((v) => ({ label: v, value: v }))}
                  onChange={(mergeMethod) => set({ mergeMethod })}
                />
              </FormRow>
              <FormRow theme={theme} label="Archive the workspace when a task is done">
                <Toggle
                  theme={theme}
                  label="Archive the workspace when a task is done"
                  value={value.archiveWorkspaceOnDone}
                  onChange={(archiveWorkspaceOnDone) => set({ archiveWorkspaceOnDone })}
                />
              </FormRow>
              <FormRow theme={theme} label="Warn agents about worktree setup" hint="Tells them to wait for a setup script that may still be running.">
                <Toggle
                  theme={theme}
                  label="Warn agents about worktree setup"
                  value={value.setupNotice}
                  onChange={(setupNotice) => set({ setupNotice })}
                />
              </FormRow>
              <FormRow theme={theme} label="Branch name pattern" hint={`Default ${DEFAULT_SETTINGS.branchPattern}`}>
                <Field
                  key={`branch-${resets}`}
                  theme={theme}
                  label="Branch name pattern"
                  initial={value.branchPattern}
                  onChange={(branchPattern) => set({ branchPattern })}
                />
              </FormRow>
              <FormRow theme={theme} label="Base branch" hint="Empty uses the repository's default.">
                <Field
                  key={`base-${resets}`}
                  theme={theme}
                  label="Base branch"
                  initial={value.baseBranch}
                  onChange={(t) => set({ baseBranch: t.trim() })}
                />
              </FormRow>
              <View style={{ alignItems: "flex-end" }}>
                <Button
                  theme={theme}
                  label="Reset to defaults"
                  disabled={!changedAdvanced}
                  onPress={() => {
                    set(Object.fromEntries(ADVANCED_KEYS.map((k) => [k, DEFAULT_SETTINGS[k]])));
                    setResets((n) => n + 1);
                  }}
                />
              </View>
            </View>
          ) : null}
        </View>

        {failed ? <Text style={error}>{failed.message}</Text> : null}
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "flex-end" }}>
          {save.isSuccess && !dirty ? <Text style={muted}>Saved</Text> : null}
          <Button theme={theme} label="Save" selected disabled={!dirty || save.isPending} onPress={() => save.mutate()} />
        </View>

        <DangerZone theme={theme}>
          <Text style={text}>Archive this project</Text>
          <Text style={muted}>
            Hides the project and its tasks, and keeps everything. Restore it, or delete it for good, from the
            list of archived projects. The Paseo project is not touched.
          </Text>
          <View style={row}>
            <Button
              theme={theme}
              danger
              label={confirming ? `Yes, archive ${project.name}` : "Archive project"}
              onPress={() => (confirming ? drop.mutate() : setConfirming(true))}
            />
            {confirming ? <Button theme={theme} label="Cancel" onPress={() => setConfirming(false)} /> : null}
          </View>
        </DangerZone>
      </View>
    </View>
  );
}
