// What applies to all projects: the cap on agents, the presets, and the way to the projects.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings as Values } from "../shared/core/model";
import { RPC } from "../shared/rpc";
import { useGlobalSettings, useProjects, useRefresh } from "./data";
import { Controls, Page } from "./form";
import { Presets } from "./presets";
import { Projects } from "./projects";
import { ProjectSettings } from "./settings";
import { Button, PageHeader, styles } from "./ui";

export function GlobalSettings({ theme, onClose }: { theme: PluginTheme; onClose(): void }) {
  const { projects, archived, paseo } = useProjects();
  const settings = useGlobalSettings();
  const [managing, setManaging] = useState(false);
  const { muted, error } = styles(theme);
  const all = projects.data ?? [];
  const failed = projects.error ?? archived.error ?? paseo.error ?? settings.error;

  return (
    <Page>
      {managing ? <ManageProjects theme={theme} backLabel="Back to global settings" onBack={() => setManaging(false)} /> : null}
      {/* Hidden rather than removed, so that unsaved changes survive the visit. */}
      <View style={{ display: managing ? "none" : "flex" }}>
        <PageHeader theme={theme} title="Global settings" backLabel="Back to tasks" onBack={onClose} />
        {failed ? <Text style={error}>{failed.message}</Text> : null}
        <SettingsSection title="Automation">
          {settings.data ? <Automation theme={theme} settings={settings.data} /> : <Text style={muted}>Loading…</Text>}
        </SettingsSection>
        <Presets theme={theme} />
        <SettingsSection title="Projects">
          <SettingsCard>
            <SettingsRow
              label="Tracked projects"
              hint={`${all.length} ${all.length === 1 ? "project" : "projects"}${archived.data?.length ? `, ${archived.data.length} archived` : ""}`}
            >
              <Button theme={theme} label="Manage" onPress={() => setManaging(true)} />
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      </View>
    </Page>
  );
}

/** The list of projects, and the settings of the one chosen from it. */
export function ManageProjects({ theme, backLabel, onBack }: { theme: PluginTheme; backLabel: string; onBack(): void }) {
  const { projects, archived, paseo } = useProjects();
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const { error } = styles(theme);
  const all = projects.data ?? [];
  const editing = all.find((p) => p.id === settingsFor);
  const failed = projects.error ?? archived.error ?? paseo.error;
  if (editing) {
    return (
      <ProjectSettings
        key={editing.id}
        theme={theme}
        project={editing}
        onBack={() => setSettingsFor(null)}
        onArchived={() => setSettingsFor(null)}
      />
    );
  }
  return (
    <Page>
      <PageHeader theme={theme} title="Manage projects" backLabel={backLabel} onBack={onBack} />
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      <Projects theme={theme} projects={all} archived={archived.data ?? []} paseo={paseo.data ?? []} onSettings={setSettingsFor} />
    </Page>
  );
}

/** Saved on its own, apart from the presets below, each of which has its own button. */
function Automation({ theme, settings }: { theme: PluginTheme; settings: Values }) {
  const update = useRpc(RPC["settings.update"]);
  const refresh = useRefresh();
  const { muted, error } = styles(theme);
  const [draft, setDraft] = useState<number | null>(null);
  const dirty = draft !== null && draft !== settings.maxAgents;
  const blank = Number.isNaN(draft);
  const save = useMutation({
    mutationFn: () => update({ maxAgents: draft! }),
    onSuccess: async () => {
      await refresh();
      setDraft(null);
    },
  });
  return (
    <>
      <SettingsCard>
        <SettingsInput
          label="Agents working at once"
          hint={`Over all projects. Default ${DEFAULT_GLOBAL_SETTINGS.maxAgents}`}
          initialValue={String(settings.maxAgents)}
          onChangeText={(t) => setDraft(t.trim() ? Number(t) : Number.NaN)}
        />
      </SettingsCard>
      {save.error ? <Text style={error}>{save.error.message}</Text> : null}
      {blank ? <Text style={error}>Enter a number of agents.</Text> : null}
      <Controls>
        {save.isSuccess && !dirty ? <Text style={muted}>Saved</Text> : null}
        <Button theme={theme} label="Save" selected disabled={!dirty || blank || save.isPending} onPress={() => save.mutate()} />
      </Controls>
    </>
  );
}
