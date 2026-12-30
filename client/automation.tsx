// One control for the automation of every project shown (spec 11.1). With one project it is a
// switch; with several it opens a panel.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import type { Act } from "./data";
import { Button, Popover, shade, styles } from "./ui";

export function useEngineStatuses(projects: ProjectRecord[]) {
  const getStatus = useRpc(RPC["engine.status"]);
  return useQueries({
    queries: projects.map((p) => ({
      queryKey: ["waypoint", "engine", p.id],
      queryFn: () => getStatus({ project: p.id }) as Promise<EngineStatus>,
      // Errors and working agents change without anything being saved.
      refetchInterval: 5000,
    })),
  }).map((q) => q.data);
}

export function Automation(props: {
  theme: PluginTheme;
  projects: ProjectRecord[];
  statuses: (EngineStatus | undefined)[];
  compact: boolean;
  act: Act;
}) {
  const { theme, projects, statuses, act, compact } = props;
  const [hovered, setHovered] = useState(false);
  const known = statuses.flatMap((s) => (s ? [s] : []));
  const running = known.filter((s) => s.automation === "running").length;
  const troubled = known.some((s) => s.errors.length);
  const { text } = styles(theme);
  const color = troubled
    ? theme.colors.statusWarning
    : running
      ? theme.colors.statusSuccess
      : theme.colors.foregroundMuted;
  const label = !running ? "Paused" : running === known.length ? "Running" : `${running}/${known.length} running`;
  const single = projects.length === 1;
  const pill = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
    ...shade(theme, color, "card"),
  };
  // As a switch the icon shows what a press does; otherwise it shows the state.
  const icon = troubled ? "TriangleAlert" : (running > 0) === single ? "Pause" : "Play";
  const face = (
    <>
      <Icon name={icon} size={12} color={color} />
      {compact ? null : <Text style={text}>{label}</Text>}
    </>
  );
  const details = () =>
    projects.map((project, i) => (
      <ProjectAutomation key={project.id} theme={theme} project={project} status={statuses[i]} act={act} />
    ));

  if (!single) {
    return (
      <Popover theme={theme} label={`Automation: ${label}`} width={300} triggerStyle={pill} trigger={face}>
        {details}
      </Popover>
    );
  }
  const status = statuses[0];
  return (
    <View>
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: !!running }}
        accessibilityLabel={`Automation: ${label}. Press to ${running ? "pause" : "start"}`}
        disabled={!status}
        onPress={() => act(running ? "engine.pause" : "engine.start", { project: projects[0].id })}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={pill}
      >
        {face}
      </Pressable>
      {hovered && status ? (
        <View
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: 6,
            width: 260,
            padding: 10,
            gap: 4,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            pointerEvents: "none",
          }}
        >
          <Stats theme={theme} status={status} />
        </View>
      ) : null}
    </View>
  );
}

function Stats({ theme, status }: { theme: PluginTheme; status: EngineStatus }) {
  const { muted, error } = styles(theme);
  return (
    <>
      <Text style={muted}>
        Agents {status.activeAgents}/{status.maxAgents} · Open tasks {status.openTasks}/{status.maxOpenTasks}
      </Text>
      {status.working.length ? <Text style={muted}>Working on {status.working.join(", ")}</Text> : null}
      <Text style={muted}>{status.queue.length ? `Next: ${status.queue[0]}` : "Nothing is ready to start"}</Text>
      {status.errors.map((e, i) => (
        <Text key={i} style={error}>
          {e.key ? `${e.key}: ` : ""}
          {e.message}
        </Text>
      ))}
    </>
  );
}

function ProjectAutomation(props: {
  theme: PluginTheme;
  project: ProjectRecord;
  status: EngineStatus | undefined;
  act: Act;
}) {
  const { theme, project, status, act } = props;
  const { text, muted, row } = styles(theme);
  if (!status) return <Text style={[muted, { padding: 8 }]}>{project.name}…</Text>;
  const running = status.automation === "running";
  return (
    <View style={{ gap: 6, padding: 8 }}>
      <Text style={[text, { fontWeight: "600" }]}>
        {project.name}
        <Text style={muted}> · {running ? "running" : "paused"}</Text>
      </Text>
      <Stats theme={theme} status={status} />
      <View style={row}>
        {running ? (
          <>
            <Button theme={theme} label="Pause" onPress={() => act("engine.pause", { project: project.id })} />
            <Button theme={theme} danger label="Stop now" onPress={() => act("engine.stop", { project: project.id })} />
          </>
        ) : (
          <Button theme={theme} label="Start" onPress={() => act("engine.start", { project: project.id })} />
        )}
      </View>
    </View>
  );
}
