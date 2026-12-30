// One control for the automation of every project shown (spec 11.1).
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import type { Act } from "./data";
import { Button, Popover, shade, styles } from "./ui";

export function Automation(props: { theme: PluginTheme; projects: ProjectRecord[]; compact: boolean; act: Act }) {
  const { theme, projects, act, compact } = props;
  const getStatus = useRpc(RPC["engine.status"]);
  const queries = useQueries({
    queries: projects.map((p) => ({
      queryKey: ["waypoint", "engine", p.id],
      queryFn: () => getStatus({ project: p.id }) as Promise<EngineStatus>,
      // Errors and working agents change without anything being saved.
      refetchInterval: 5000,
    })),
  });
  const known = queries.flatMap((q) => (q.data ? [q.data] : []));
  const running = known.filter((s) => s.automation === "running").length;
  const troubled = known.some((s) => s.errors.length);
  const { text } = styles(theme);
  const color = troubled
    ? theme.colors.statusWarning
    : running
      ? theme.colors.statusSuccess
      : theme.colors.foregroundMuted;
  const label = !running ? "Paused" : running === known.length ? "Running" : `${running}/${known.length} running`;

  return (
    <Popover
      theme={theme}
      label={`Automation: ${label}${troubled ? ", needs a look" : ""}`}
      width={300}
      triggerStyle={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, ...shade(theme, color, "card") }}
      trigger={
        <>
          <Icon name={troubled ? "TriangleAlert" : running ? "Play" : "Pause"} size={12} color={color} />
          {compact ? null : <Text style={text}>{label}</Text>}
        </>
      }
    >
      {() =>
        projects.map((project, i) => (
          <ProjectAutomation key={project.id} theme={theme} project={project} status={queries[i]?.data} act={act} />
        ))
      }
    </Popover>
  );
}

function ProjectAutomation(props: {
  theme: PluginTheme;
  project: ProjectRecord;
  status: EngineStatus | undefined;
  act: Act;
}) {
  const { theme, project, status, act } = props;
  const [confirming, setConfirming] = useState(false);
  const { text, muted, error, row } = styles(theme);
  if (!status) return <Text style={[muted, { padding: 8 }]}>{project.name}…</Text>;
  const running = status.automation === "running";
  return (
    <View style={{ gap: 6, padding: 8 }}>
      <Text style={[text, { fontWeight: "600" }]}>
        {project.name}
        <Text style={muted}> · {running ? "running" : "paused"}</Text>
      </Text>
      <Text style={muted}>
        Agents {status.activeAgents}/{status.maxAgents} · Open tasks {status.openTasks}/{status.maxOpenTasks}
      </Text>
      {status.working.length ? <Text style={muted}>Working on {status.working.join(", ")}</Text> : null}
      {status.queue.length ? <Text style={muted}>Next: {status.queue[0]}</Text> : null}
      {status.errors.map((e, i) => (
        <Text key={i} style={error}>
          {e.key ? `${e.key}: ` : ""}
          {e.message}
        </Text>
      ))}
      {confirming && !running ? (
        <>
          <Text style={text}>
            {status.queue.length
              ? `Agents will start on ${status.queue.join(", ")}, within the limits.`
              : "Nothing is ready to start. Tasks in To Do start as they appear."}
          </Text>
          <View style={row}>
            <Button
              theme={theme}
              selected
              label="Start automation"
              onPress={async () => {
                await act("engine.start", { project: project.id });
                setConfirming(false);
              }}
            />
            <Button theme={theme} label="Not now" onPress={() => setConfirming(false)} />
          </View>
        </>
      ) : (
        <View style={row}>
          {running ? (
            <>
              <Button theme={theme} label="Pause" onPress={() => act("engine.pause", { project: project.id })} />
              <Button theme={theme} danger label="Stop now" onPress={() => act("engine.stop", { project: project.id })} />
            </>
          ) : (
            <Button theme={theme} label="Start" onPress={() => setConfirming(true)} />
          )}
        </View>
      )}
    </View>
  );
}
