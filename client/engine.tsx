// The status panel of one project's automation: start, pause, stop now (spec 11.1).
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import type { Act } from "./data";
import { Button, styles, tint } from "./ui";

export function EnginePanel(props: { theme: PluginTheme; project: ProjectRecord; act: Act }) {
  const { theme, project, act } = props;
  const getStatus = useRpc(RPC["engine.status"]);
  const status = useQuery({
    queryKey: ["waypoint", "engine", project.id],
    queryFn: () => getStatus({ project: project.id }) as Promise<EngineStatus>,
    // Errors and working agents change without anything being saved.
    refetchInterval: 5000,
  });
  const [confirming, setConfirming] = useState(false);
  const { text, muted, error, row } = styles(theme);
  const engine = status.data;
  if (!engine) return status.error ? <Text style={error}>{status.error.message}</Text> : null;
  const running = engine.automation === "running";
  const pill = running ? theme.colors.statusSuccess : theme.colors.foregroundMuted;

  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}>
      <View style={row}>
        <Text style={text}>{project.name}</Text>
        <Text
          style={[muted, { color: pill, backgroundColor: tint(pill), paddingHorizontal: 8, borderRadius: 8 }]}
        >
          {running ? "Running" : "Paused"}
        </Text>
        <Text style={muted}>
          Agents {engine.activeAgents}/{engine.maxAgents} · Open tasks {engine.openTasks}/{engine.maxOpenTasks}
          {engine.working.length ? ` · Working on ${engine.working.join(", ")}` : ""}
          {engine.queue.length ? ` · Next ${engine.queue[0]}` : ""}
        </Text>
        <View style={{ flexGrow: 1 }} />
        {running ? (
          <>
            <Button theme={theme} label="Pause" onPress={() => act("engine.pause", { project: project.id })} />
            <Button theme={theme} danger label="Stop now" onPress={() => act("engine.stop", { project: project.id })} />
          </>
        ) : confirming ? null : (
          <Button theme={theme} label="Start" onPress={() => setConfirming(true)} />
        )}
      </View>
      {confirming && !running ? (
        <View style={row}>
          <Text style={text}>
            {engine.queue.length
              ? `Agents will start on ${engine.queue.join(", ")}, within the limits.`
              : "Nothing is ready to start. Tasks in To Do start as they appear."}
          </Text>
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
      ) : null}
      {engine.errors.map((e, i) => (
        <Text key={i} style={error}>
          {e.key ? `${e.key}: ` : ""}
          {e.message}
        </Text>
      ))}
    </View>
  );
}
