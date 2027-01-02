import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import { useAddProject, useRefresh, type PaseoProject } from "./data";
import { Controls, Page } from "./form";
import { Button, styles } from "./ui";

export function Projects(props: {
  theme: PluginTheme;
  projects: ProjectRecord[];
  archived: ProjectRecord[];
  paseo: PaseoProject[];
  onSettings(projectId: string): void;
}) {
  const { theme, projects, paseo } = props;
  const { error } = styles(theme);
  const add = useAddProject();
  const untracked = paseo.filter((p) => !projects.some((t) => t.paseoProjectId === p.id));

  return (
    <Page>
      <SettingsSection title="Tracked projects">
        <SettingsCard>
          {projects.length ? (
            projects.map((p) => (
              <SettingsRow key={p.id} label={`${p.name} (${p.prefix})`} hint={paseo.find((x) => x.id === p.paseoProjectId)?.path ?? "No longer a Paseo project"}>
                <Button theme={theme} label="Settings" onPress={() => props.onSettings(p.id)} />
              </SettingsRow>
            ))
          ) : (
            <SettingsRow label="No projects yet" hint="Add one below. Each has its own tasks and settings." />
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Add a project">
        <SettingsCard>
          {untracked.length ? (
            untracked.map((p) => (
              <SettingsRow key={p.id} label={p.name} hint={p.path}>
                <Button theme={theme} label="Add" disabled={add.isPending} onPress={() => add.mutate(p)} />
              </SettingsRow>
            ))
          ) : (
            <SettingsRow label="Nothing to add" hint="Projects added to Paseo show up here." />
          )}
        </SettingsCard>
      </SettingsSection>
      {add.error ? <Text style={error}>{add.error.message}</Text> : null}
      {props.archived.length ? (
        <SettingsSection title="Archived">
          {props.archived.map((p) => (
            <Archived key={p.id} theme={theme} project={p} />
          ))}
        </SettingsSection>
      ) : null}
    </Page>
  );
}

function Archived({ theme, project }: { theme: PluginTheme; project: ProjectRecord }) {
  const restore = useRpc(RPC["project.unarchive"]);
  const erase = useRpc(RPC["project.delete"]);
  const refresh = useRefresh();
  const { error } = styles(theme);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const run = useMutation({
    mutationFn: (call: typeof restore) => call({ project: project.id }),
    onSuccess: refresh,
  });
  return (
    <View style={{ gap: 8 }}>
      <SettingsCard>
        <SettingsRow label={`${project.name} (${project.prefix})`}>
          <Controls>
            <Button theme={theme} label="Restore" onPress={() => run.mutate(restore)} />
            <Button theme={theme} danger label="Delete…" onPress={() => {
                setTyped("");
                setDeleting(!deleting);
              }}
            />
          </Controls>
        </SettingsRow>
        {deleting ? (
          <SettingsInput
            label={`Type ${project.prefix} to confirm`}
            hint="This erases the project, its tasks and comments. It cannot be undone."
            onChangeText={setTyped}
          />
        ) : null}
        {deleting ? (
          <SettingsRow label="Delete for good">
            <Button
              theme={theme}
              danger
              label="Delete permanently"
              disabled={typed.trim().toUpperCase() !== project.prefix}
              onPress={() => run.mutate(erase)}
            />
          </SettingsRow>
        ) : null}
      </SettingsCard>
      {run.error ? <Text style={error}>{run.error.message}</Text> : null}
    </View>
  );
}
