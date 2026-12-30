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
import { PageHeader, styles } from "./ui";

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

  // With no project yet, start where they are added.
  if (!all.length) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={page}>
        {failed ? <Text style={error}>{failed.message}</Text> : null}
        {projects.isPending ? <Text style={muted}>Loading…</Text> : <View>{manage}</View>}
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
        {
          label: "Manage projects",
          icon: "Settings",
          onOpen: () => setSettingsFor(null),
          content: (close) =>
            editing ? (
              <ProjectSettings
                key={editing.id}
                theme={theme}
                project={editing}
                onBack={() => setSettingsFor(null)}
                onArchived={() => setSettingsFor(null)}
              />
            ) : (
              <>
                <PageHeader theme={theme} title="Manage projects" backLabel="Back to tasks" onBack={close} />
                {manage}
              </>
            ),
        },
        {
          label: "Agent presets",
          icon: "Bot",
          content: (close) => (
            <>
              <PageHeader theme={theme} title="Agent presets" backLabel="Back to tasks" onBack={close} />
              <Presets theme={theme} />
            </>
          ),
        },
      ]}
    />
  );
}
