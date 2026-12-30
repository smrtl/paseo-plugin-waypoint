// The Waypoint tab of a workspace: only that workspace's project.
import { useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Text, View } from "react-native";
import { useAddProject, useProjects } from "./data";
import { ProjectSettings } from "./settings";
import { Tracker } from "./tracker";
import { Button, styles } from "./ui";

export function WaypointPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const paseoProjectId = useWorkspace(workspaceId, (w) => w.projectId);
  const { projects, paseo } = useProjects();
  const add = useAddProject();
  // Remounting the settings returns to the form after it closes itself.
  const [visit, setVisit] = useState(0);
  const { muted, error } = styles(theme);
  const project = projects.data?.find((p) => p.paseoProjectId === paseoProjectId);
  const untracked = paseo.data?.find((p) => p.id === paseoProjectId);
  const failed = projects.error ?? paseo.error ?? add.error;

  if (project) {
    return (
      <Tracker
        theme={theme}
        compact={layout.compact}
        scope={project.id}
        navigation={navigation}
        projects={[project]}
        pages={[
          {
            label: "Project settings",
            icon: "Settings",
            content: <ProjectSettings key={visit} theme={theme} project={project} onClose={() => setVisit((n) => n + 1)} />,
          },
        ]}
      />
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0, padding: 16, gap: 8, alignItems: "flex-start" }}>
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      {projects.isPending ? (
        <Text style={muted}>Loading…</Text>
      ) : untracked ? (
        <>
          <Text style={muted}>
            Waypoint does not track {untracked.name}. If it was archived, adding it brings its tasks back.
          </Text>
          <Button theme={theme} label="Track this project" disabled={add.isPending} onPress={() => add.mutate({ project: untracked })} />
        </>
      ) : (
        <Text style={muted}>This workspace belongs to no project.</Text>
      )}
    </View>
  );
}
