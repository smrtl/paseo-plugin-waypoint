import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import { useAddProject, useRefresh, type PaseoProject } from "./data";
import { FORM_WIDTH, ListCard, sectionTitle } from "./form";
import { Button, Field, styles } from "./ui";

export function Projects(props: {
  theme: PluginTheme;
  projects: ProjectRecord[];
  archived: ProjectRecord[];
  paseo: PaseoProject[];
  onSettings(projectId: string): void;
}) {
  const { theme, projects, paseo } = props;
  const { text, muted, error } = styles(theme);
  const heading = sectionTitle(theme);
  const name = [text, { fontWeight: "600" as const }];
  const [folder, setFolder] = useState("");
  const [prefix, setPrefix] = useState("");
  // Clears the inputs, which keep their own text, after adding.
  const [added, setAdded] = useState(0);
  const add = useAddProject(() => {
    setFolder("");
    setPrefix("");
    setAdded((n) => n + 1);
  });
  const untracked = paseo.filter((p) => !projects.some((t) => t.paseoProjectId === p.id));
  const input = { ...text, backgroundColor: theme.colors.surface1, padding: 8, borderRadius: 6 };
  const row = { flexDirection: "row" as const, gap: 8, alignItems: "center" as const };

  return (
    <View style={{ gap: 28, width: "100%", maxWidth: FORM_WIDTH }}>
      <View style={{ gap: 10 }}>
        <Text style={muted}>The projects Waypoint tracks. Each has its own tasks and settings.</Text>
        {projects.map((p) => (
          <ListCard key={p.id} theme={theme}>
            <View style={{ flex: 1 }}>
              <Text style={name}>
                {p.name} <Text style={[muted, { fontWeight: "400" }]}>{p.prefix}</Text>
              </Text>
              <Text style={muted}>
                {paseo.find((x) => x.id === p.paseoProjectId)?.path ?? "No longer a Paseo project"}
              </Text>
            </View>
            <Button theme={theme} label="Settings" onPress={() => props.onSettings(p.id)} />
          </ListCard>
        ))}
        {projects.length ? null : <Text style={muted}>No projects yet. Add one below.</Text>}
      </View>
      {untracked.length ? (
        <View style={{ gap: 10 }}>
          <Text style={heading}>Add a Paseo project</Text>
          {untracked.map((p) => (
            <ListCard key={p.id} theme={theme}>
              <View style={{ flex: 1 }}>
                <Text style={name}>{p.name}</Text>
                <Text style={muted}>{p.path}</Text>
              </View>
              <Button theme={theme} label="Add" disabled={add.isPending} onPress={() => add.mutate({ project: p })} />
            </ListCard>
          ))}
        </View>
      ) : null}
      <View style={{ gap: 10 }}>
        <Text style={heading}>Add a folder</Text>
        <Text style={muted}>A folder on the Paseo host. It is added to Paseo too.</Text>
        <TextInput
          key={`folder-${added}`}
          onChangeText={setFolder}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="/path/to/project"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={input}
        />
        <TextInput
          key={`prefix-${added}`}
          onChangeText={setPrefix}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="Key prefix (optional)"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={input}
        />
        <View style={row}>
          <Button
            theme={theme}
            label="Add folder"
            disabled={!folder.trim() || add.isPending}
            onPress={() => add.mutate({ folder, prefix })}
          />
        </View>
      </View>
      {add.error ? <Text style={error}>{add.error.message}</Text> : null}
      {props.archived.length ? (
        <View style={{ gap: 10 }}>
          <Text style={heading}>Archived</Text>
          {props.archived.map((p) => (
            <Archived key={p.id} theme={theme} project={p} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Archived({ theme, project }: { theme: PluginTheme; project: ProjectRecord }) {
  const restore = useRpc(RPC["project.unarchive"]);
  const erase = useRpc(RPC["project.delete"]);
  const refresh = useRefresh();
  const { text, muted, error, row } = styles(theme);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const run = useMutation({
    mutationFn: (call: typeof restore) => call({ project: project.id }),
    onSuccess: refresh,
  });
  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}>
      <View style={row}>
        <Text style={[text, { flex: 1, fontWeight: "600" }]}>
          {project.name} <Text style={[muted, { fontWeight: "400" }]}>{project.prefix}</Text>
        </Text>
        <Button theme={theme} label="Restore" onPress={() => run.mutate(restore)} />
        <Button theme={theme} danger label="Delete…" onPress={() => setDeleting(!deleting)} />
      </View>
      {deleting ? (
        <View style={{ gap: 8 }}>
          <Text style={muted}>
            This erases the project, its tasks and comments. It cannot be undone. Type {project.prefix} to
            confirm.
          </Text>
          <Field theme={theme} label={`Type ${project.prefix}`} onChange={setTyped} />
          <View style={row}>
            <Button
              theme={theme}
              danger
              label="Delete permanently"
              disabled={typed.trim().toUpperCase() !== project.prefix}
              onPress={() => run.mutate(erase)}
            />
          </View>
        </View>
      ) : null}
      {run.error ? <Text style={error}>{run.error.message}</Text> : null}
    </View>
  );
}
