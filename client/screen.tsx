// A first look at what is tracked. The board replaces this in M4.
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { changes, RPC } from "../shared/rpc";
import type { TaskSummary } from "../shared/views";

type PaseoProject = { id: string; name: string; path: string };

export function WaypointScreen({ theme, layout }: PluginScreenProps) {
  const listProjects = useRpc(RPC["project.list"]);
  const listTasks = useRpc(RPC["task.list"]);
  const listPaseo = useRpc(RPC["project.paseo"]);
  const createProject = useRpc(RPC["project.create"]);
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["waypoint"] });
  useSubscription(changes, {}, refresh);

  const projects = useQuery({
    queryKey: ["waypoint", "projects"],
    queryFn: () => listProjects({}) as Promise<ProjectRecord[]>,
  });
  const paseo = useQuery({
    queryKey: ["waypoint", "paseo"],
    queryFn: () => listPaseo({}) as Promise<PaseoProject[]>,
  });
  const tasks = useQuery({
    queryKey: ["waypoint", "tasks", projects.data?.map((p) => p.id)],
    enabled: !!projects.data,
    queryFn: () =>
      Promise.all(
        projects.data!.map(async (p) => [p.id, (await listTasks({ project: p.id })) as TaskSummary[]] as const),
      ),
  });

  const [prefix, setPrefix] = useState("");
  const add = useMutation({
    mutationFn: (p: PaseoProject) => createProject({ paseoProjectId: p.id, name: p.name, prefix }),
    onSuccess: refresh,
  });

  const text = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted };
  const heading = { ...text, fontSize: theme.fontSize?.lg ?? 18 };
  const error = projects.error ?? paseo.error ?? tasks.error ?? add.error;
  const untracked = paseo.data?.filter((p) => !projects.data?.some((t) => t.paseoProjectId === p.id)) ?? [];
  const byProject = new Map(tasks.data);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 8 }}
    >
      {error ? <Text style={text}>{error.message}</Text> : null}
      {projects.data?.map((project) => (
        <View key={project.id} style={{ gap: 4 }}>
          <Text style={heading}>
            {project.name} ({project.prefix})
          </Text>
          {byProject.get(project.id)?.map((task) => (
            <Text key={task.id} style={[text, task.parent ? { paddingLeft: 16 } : null]}>
              {task.key} · {task.status} · {task.title}
            </Text>
          ))}
          {byProject.get(project.id)?.length === 0 ? <Text style={muted}>No tasks yet</Text> : null}
        </View>
      ))}
      {untracked.length ? (
        <View style={{ gap: 8 }}>
          <Text style={heading}>Track a project</Text>
          <TextInput
            value={prefix}
            onChangeText={setPrefix}
            autoCapitalize="characters"
            placeholder="Prefix, such as PRJ"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{ ...text, backgroundColor: theme.colors.surface1, padding: 8 }}
          />
          {untracked.map((p) => (
            <Pressable key={p.id} accessibilityRole="button" onPress={() => add.mutate(p)}>
              <Text style={text}>+ {p.name}</Text>
              <Text style={muted}>{p.path}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}
