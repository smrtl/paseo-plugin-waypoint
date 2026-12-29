// The Waypoint screen: every project's tasks together, and project management.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { useProjects } from "./data";
import { Projects } from "./projects";
import { ProjectSettings } from "./settings";
import { TaskList } from "./tasks";
import { Button, styles } from "./ui";

export function WaypointScreen({ theme, layout }: PluginScreenProps) {
  const { projects, paseo } = useProjects();
  const [tab, setTab] = useState<"tasks" | "projects">("tasks");
  const [filter, setFilter] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const { muted, error } = styles(theme);
  const all = projects.data ?? [];
  const editing = all.find((p) => p.id === settingsFor);
  const shown = all.some((p) => p.id === filter) ? all.filter((p) => p.id === filter) : all;
  // With nothing to show, start where projects are added.
  const view = projects.data && !all.length ? "projects" : tab;
  const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 };
  const failed = projects.error ?? paseo.error;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      {editing ? (
        <ProjectSettings theme={theme} project={editing} onClose={() => setSettingsFor(null)} />
      ) : (
        <>
          <View style={row}>
            {(["tasks", "projects"] as const).map((t) => (
              <Button
                key={t}
                theme={theme}
                label={t === "tasks" ? "Tasks" : "Projects"}
                selected={view === t}
                onPress={() => setTab(t)}
              />
            ))}
          </View>
          {projects.isPending ? <Text style={muted}>Loading…</Text> : null}
          {view === "projects" ? (
            <Projects theme={theme} projects={all} paseo={paseo.data ?? []} onSettings={setSettingsFor} />
          ) : (
            <>
              {all.length > 1 ? (
                <View style={row}>
                  <Button theme={theme} label="All projects" selected={shown === all} onPress={() => setFilter(null)} />
                  {all.map((p) => (
                    <Button
                      key={p.id}
                      theme={theme}
                      label={`${p.prefix} · ${p.name}`}
                      selected={filter === p.id}
                      onPress={() => setFilter(p.id)}
                    />
                  ))}
                </View>
              ) : null}
              <TaskList theme={theme} projects={shown} />
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}
