// The Waypoint screen: every project's tasks together, and project management.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { useProjects } from "./data";
import { Presets } from "./presets";
import { Projects } from "./projects";
import { ProjectSettings } from "./settings";
import { Tracker } from "./tracker";
import { styles } from "./ui";

export function WaypointScreen({ theme, layout, navigation }: PluginScreenProps) {
  const { projects, archived, paseo } = useProjects();
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const { muted, error } = styles(theme);
  const all = projects.data ?? [];
  const editing = all.find((p) => p.id === settingsFor);
  const failed = projects.error ?? archived.error ?? paseo.error;
  const page = { padding: layout.compact ? 16 : 24, gap: 16 };

  const manage = (
    <Projects
      theme={theme}
      projects={all}
      archived={archived.data ?? []}
      paseo={paseo.data ?? []}
      onSettings={setSettingsFor}
    />
  );

  // Settings take the whole screen; with no project yet, start where they are added.
  if (editing || !all.length) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={page}>
        {failed ? <Text style={error}>{failed.message}</Text> : null}
        {projects.isPending ? (
          <Text style={muted}>Loading…</Text>
        ) : editing ? (
          <ProjectSettings
            key={editing.id}
            theme={theme}
            project={editing}
            onClose={() => setSettingsFor(null)}
            onArchived={() => setSettingsFor(null)}
          />
        ) : (
          <View>{manage}</View>
        )}
      </ScrollView>
    );
  }
  return (
    <Tracker
      theme={theme}
      compact={layout.compact}
      scope="all"
      navigation={navigation}
      projects={all}
      pages={[
        { label: "Manage projects", icon: "Settings", content: manage },
        { label: "Agent presets", icon: "Bot", content: <Presets theme={theme} /> },
      ]}
    />
  );
}
