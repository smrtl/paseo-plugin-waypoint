// The Waypoint screen: every project's tasks together. With none yet, the place to add one.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { useProjects } from "./data";
import { Projects } from "./projects";
import { Tracker } from "./tracker";
import { styles } from "./ui";

export function WaypointScreen({ theme, layout, navigation, params }: PluginScreenProps) {
  const { projects, archived, paseo } = useProjects();
  const { muted, error } = styles(theme);
  const all = projects.data ?? [];
  const failed = projects.error ?? archived.error ?? paseo.error;
  const page = { padding: layout.compact ? 16 : 24, gap: 16 };

  // With no project yet, start where they are added.
  if (!all.length) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={page}>
        {failed ? <Text style={error}>{failed.message}</Text> : null}
        {projects.isPending ? (
          <Text style={muted}>Loading…</Text>
        ) : (
          <View>
            {/* Nothing is tracked, so there are no settings to open. */}
            <Projects theme={theme} projects={all} archived={archived.data ?? []} paseo={paseo.data ?? []} onSettings={() => {}} />
          </View>
        )}
      </ScrollView>
    );
  }
  const request = typeof params?.task === "string" ? { id: params.task, at: params.at } : undefined;
  return <Tracker theme={theme} compact={layout.compact} scope="all" navigation={navigation} projects={all} request={request} />;
}
