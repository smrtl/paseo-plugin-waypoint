// The Waypoint tab of a workspace: only that workspace's project.
import { useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { useAddProject, useProjects } from "./data";
import { ProjectSettings } from "./settings";
import { TaskList } from "./tasks";
import { Button, styles } from "./ui";

export function WaypointPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const paseoProjectId = useWorkspace(workspaceId, (w) => w.projectId);
  const { projects, paseo } = useProjects();
  const add = useAddProject();
  const [settings, setSettings] = useState(false);
  const { muted, heading, error } = styles(theme);
  const project = projects.data?.find((p) => p.paseoProjectId === paseoProjectId);
  const untracked = paseo.data?.find((p) => p.id === paseoProjectId);
  const failed = projects.error ?? paseo.error ?? add.error;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      {projects.isPending ? (
        <Text style={muted}>Loading…</Text>
      ) : project && settings ? (
        <ProjectSettings theme={theme} project={project} onClose={() => setSettings(false)} />
      ) : project ? (
        <>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Text style={[heading, { flex: 1 }]}>
              {project.name} <Text style={muted}>{project.prefix}</Text>
            </Text>
            <Button theme={theme} label="Settings" onPress={() => setSettings(true)} />
          </View>
          <TaskList theme={theme} projects={[project]} />
        </>
      ) : untracked ? (
        <View style={{ gap: 8, alignItems: "flex-start" }}>
          <Text style={muted}>Waypoint does not track {untracked.name} yet.</Text>
          <Button
            theme={theme}
            label="Track this project"
            disabled={add.isPending}
            onPress={() => add.mutate({ project: untracked })}
          />
        </View>
      ) : (
        <Text style={muted}>This workspace belongs to no project.</Text>
      )}
    </ScrollView>
  );
}
