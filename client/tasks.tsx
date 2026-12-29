// The tasks of one or more projects, grouped by status. The board replaces this in M4.
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Status } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import type { TaskSummary } from "../shared/views";
import { useTasks } from "./data";
import { styles } from "./ui";

const GROUPS: [Status, string][] = [
  ["in_review", "In Review"],
  ["in_progress", "In Progress"],
  ["todo", "To Do"],
  ["backlog", "Backlog"],
  ["proposed", "Proposed"],
  ["done", "Done"],
  ["cancelled", "Cancelled"],
];

export function TaskList({ theme, projects }: { theme: PluginTheme; projects: ProjectRecord[] }) {
  const queries = useTasks(projects);
  const [showCancelled, setShowCancelled] = useState(false);
  const { text, muted, heading, error } = styles(theme);
  const tasks = queries.flatMap((q) => q.data ?? []);
  const failed = queries.find((q) => q.error)?.error;

  if (failed) return <Text style={error}>{failed.message}</Text>;
  if (queries.some((q) => q.isPending)) return <Text style={muted}>Loading…</Text>;
  if (!tasks.length) return <Text style={muted}>No tasks yet. Ask an agent to plan work in Waypoint.</Text>;

  return (
    <View style={{ gap: 16 }}>
      {GROUPS.map(([status, label]) => {
        const group = tasks.filter((t) => t.status === status);
        if (!group.length) return null;
        const hidden = status === "cancelled" && !showCancelled;
        return (
          <View key={status} style={{ gap: 4 }}>
            <Pressable
              accessibilityRole="button"
              disabled={status !== "cancelled"}
              onPress={() => setShowCancelled((v) => !v)}
            >
              <Text style={heading}>
                {label} <Text style={muted}>{group.length}</Text>
                {hidden ? <Text style={muted}> · show</Text> : null}
              </Text>
            </Pressable>
            {hidden ? null : group.map((task) => <Row key={task.id} task={task} theme={theme} />)}
          </View>
        );
      })}
    </View>
  );
}

function Row({ task, theme }: { task: TaskSummary; theme: PluginTheme }) {
  const { text, muted } = styles(theme);
  const notes = [
    task.priority,
    task.parent && `part of ${task.parent}`,
    task.waitingOn.length ? `waits on ${task.waitingOn.join(", ")}` : null,
    task.phase?.name.replace(/_/g, " "),
    ...task.labels,
  ].filter(Boolean);
  return (
    <View
      style={{
        padding: 8,
        borderRadius: 6,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: task.attention ? theme.colors.statusWarning : theme.colors.surface1,
      }}
    >
      <Text style={text}>
        <Text style={muted}>{task.key} </Text>
        {task.title}
      </Text>
      <Text style={muted}>{notes.join(" · ")}</Text>
      {task.attention ? (
        <Text style={{ color: theme.colors.statusWarning }}>⚠ Needs input: {task.attention.message}</Text>
      ) : null}
    </View>
  );
}
