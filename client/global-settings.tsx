// What applies to all projects: the cap on agents, the presets, and the way to the projects.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings as Values } from "../shared/core/model";
import { RPC } from "../shared/rpc";
import { useGlobalSettings, useProjects, useRefresh } from "./data";
import { FORM_WIDTH, FormRow, FormSection } from "./form";
import { Presets } from "./presets";
import { Projects } from "./projects";
import { ProjectSettings } from "./settings";
import { Button, Field, PageHeader, styles } from "./ui";

export function GlobalSettings({ theme, onClose }: { theme: PluginTheme; onClose(): void }) {
  const { projects, archived, paseo } = useProjects();
  const settings = useGlobalSettings();
  const [managing, setManaging] = useState(false);
  const { text, muted, error } = styles(theme);
  const all = projects.data ?? [];
  const failed = projects.error ?? archived.error ?? paseo.error ?? settings.error;

  return (
    <View style={{ width: "100%", maxWidth: FORM_WIDTH }}>
      {managing ? <ManageProjects theme={theme} backLabel="Back to global settings" onBack={() => setManaging(false)} /> : null}
      {/* Hidden rather than removed, so that unsaved changes survive the visit. */}
      <View style={{ gap: 28, display: managing ? "none" : "flex" }}>
        <PageHeader theme={theme} title="Global settings" backLabel="Back to tasks" onBack={onClose} />
        {failed ? <Text style={error}>{failed.message}</Text> : null}
        <FormSection theme={theme} title="Automation">
          {settings.data ? <Automation theme={theme} settings={settings.data} /> : <Text style={muted}>Loading…</Text>}
        </FormSection>
        <FormSection theme={theme} title="Agent presets">
          <Presets theme={theme} />
        </FormSection>
        <FormSection theme={theme} title="Projects">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Manage projects"
            onPress={() => setManaging(true)}
            style={{ flexDirection: "row", gap: 8, alignItems: "center", padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}
          >
            <View style={{ flex: 1 }}>
              <Text style={[text, { fontWeight: "600" }]}>Manage projects</Text>
              <Text style={muted}>
                {all.length} {all.length === 1 ? "project" : "projects"}
                {archived.data?.length ? `, ${archived.data.length} archived` : ""}
              </Text>
            </View>
            <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        </FormSection>
      </View>
    </View>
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
  return (
    <View style={{ width: "100%", maxWidth: FORM_WIDTH }}>
      {editing ? (
        <ProjectSettings
          key={editing.id}
          theme={theme}
          project={editing}
          onBack={() => setSettingsFor(null)}
          onArchived={() => setSettingsFor(null)}
        />
      ) : (
        <View style={{ gap: 16 }}>
          <PageHeader theme={theme} title="Manage projects" backLabel={backLabel} onBack={onBack} />
          {failed ? <Text style={error}>{failed.message}</Text> : null}
          <Projects theme={theme} projects={all} archived={archived.data ?? []} paseo={paseo.data ?? []} onSettings={setSettingsFor} />
        </View>
      )}
    </View>
  );
}

/** Saved on its own, apart from the presets below, each of which has its own button. */
function Automation({ theme, settings }: { theme: PluginTheme; settings: Values }) {
  const update = useRpc(RPC["settings.update"]);
  const refresh = useRefresh();
  const { muted, error } = styles(theme);
  const [draft, setDraft] = useState<number | null>(null);
  const dirty = draft !== null && draft !== settings.maxAgents;
  const save = useMutation({
    mutationFn: () => update({ maxAgents: draft! }),
    onSuccess: async () => {
      await refresh();
      setDraft(null);
    },
  });
  const label = "Agents working at once";
  return (
    <>
      <FormRow theme={theme} label={label} hint={`Over all projects. Default ${DEFAULT_GLOBAL_SETTINGS.maxAgents}`}>
        <Field
          theme={theme}
          label={label}
          initial={String(settings.maxAgents)}
          onChange={(t) => setDraft(t.trim() ? Number(t) : Number.NaN)}
        />
      </FormRow>
      {save.error ? <Text style={error}>{save.error.message}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "flex-end" }}>
        {save.isSuccess && !dirty ? <Text style={muted}>Saved</Text> : null}
        <Button theme={theme} label="Save" selected disabled={!dirty || save.isPending} onPress={() => save.mutate()} />
      </View>
    </>
  );
}
