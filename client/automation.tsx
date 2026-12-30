// One control for the automation of every project shown (spec 11.1). With one project it is a
// switch; with several it opens a panel. Either way the figures show on hover.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Platform, Pressable, Text, useWindowDimensions, View, type ViewProps } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { EngineStatus } from "../shared/views";
import type { Act } from "./data";
import { Popover, shade, styles } from "./ui";

/** Wide enough for project names. */
const PANEL = 300;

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
  const [open, setOpen] = useState(false);
  const inside = useRef(false);
  const anchor = useRef<View>(null);
  const windowWidth = useWindowDimensions().width;
  // The panel lines up with the control, unless that would push it off the window.
  const [shift, setShift] = useState(0);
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

  const show = (next: boolean) => {
    if (next) anchor.current?.measureInWindow((x) => setShift(Math.min(0, windowWidth - 8 - x - (single ? 180 : PANEL))));
    setOpen(next);
  };
  // The mouse opens and closes the panel by being over it. A touch has no such thing, and
  // reports entering and leaving around a tap, so it is left to the press.
  const hover = (entered: boolean) => (e: { nativeEvent: unknown }) => {
    if ((e.nativeEvent as { pointerType?: string }).pointerType === "touch") return;
    inside.current = entered;
    show(entered);
  };
  const pointer = { onPointerEnter: hover(true), onPointerLeave: hover(false) } as ViewProps;
  const status = statuses[0];

  // Native has no hover, and clips what hangs outside its parent: the panel is a popup there.
  if (!single && Platform.OS !== "web") {
    return (
      <Popover theme={theme} label={`Automation: ${label}`} width={PANEL} triggerStyle={pill} trigger={face}>
        {details}
      </Popover>
    );
  }
  return (
    <View ref={anchor} collapsable={false} {...pointer}>
      {single ? (
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: !!running }}
          accessibilityLabel={`Automation: ${label}. Press to ${running ? "pause" : "start"}`}
          disabled={!status}
          onPress={() => act(running ? "engine.pause" : "engine.start", { project: projects[0].id })}
          style={pill}
        >
          {face}
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Automation: ${label}`}
          accessibilityState={{ expanded: open }}
          onPress={() => show(inside.current || !open)}
          style={pill}
        >
          {face}
        </Pressable>
      )}
      {open && (!single || status) ? (
        // Padding, not margin, so that the mouse can travel from the control into the panel.
        <View style={{ position: "absolute", top: "100%", left: shift, paddingTop: 6 }}>
          <View
            style={{
              width: single ? 180 : PANEL,
              padding: single ? 10 : 4,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            {single && status ? <Stats theme={theme} status={status} /> : details()}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** One figure per line. */
function Stats({ theme, status }: { theme: PluginTheme; status: EngineStatus }) {
  const { muted, error } = styles(theme);
  const lines: [string, string][] = [
    ["Agents", `${status.activeAgents}/${status.maxAgents}`],
    ["Open tasks", `${status.openTasks}/${status.maxOpenTasks}`],
    ...(status.working.length ? [["Working on", status.working.join(", ")] as [string, string]] : []),
    ["Next", status.queue[0] ?? "nothing ready"],
  ];
  return (
    <View style={{ gap: 2, alignItems: "flex-start" }}>
      {lines.map(([name, value]) => (
        <Text key={name} style={muted}>
          <Text style={{ fontWeight: "700", color: theme.colors.foreground }}>{name}</Text> {value}
        </Text>
      ))}
      {status.waiting.map((w) => (
        <Text key={w.key} style={muted}>
          {w.key}: {w.message}
        </Text>
      ))}
      {status.errors.map((e, i) => (
        <Text key={i} style={[error, { fontSize: theme.fontSize?.sm ?? 12 }]}>
          {e.key ? `${e.key}: ` : ""}
          {e.message}
        </Text>
      ))}
    </View>
  );
}

/** A rounded action inside the panel. */
function Badge(props: { theme: PluginTheme; icon: string; label: string; color: string; onPress(): void }) {
  const { theme, color } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={4}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, borderWidth: 1, ...shade(theme, color, "card") }}
    >
      <Icon name={props.icon} size={11} color={color} />
      <Text style={styles(theme).text}>{props.label}</Text>
    </Pressable>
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
  const { statusSuccess, statusDanger, foregroundMuted } = theme.colors;
  return (
    <View style={{ gap: 6, padding: 8 }}>
      <Text style={[text, { fontWeight: "700" }]}>
        {project.name}
        <Text style={[muted, { fontWeight: "400" }]}> · {running ? "running" : "paused"}</Text>
      </Text>
      <Stats theme={theme} status={status} />
      <View style={row}>
        {running ? (
          <>
            <Badge theme={theme} icon="Pause" label="Pause" color={foregroundMuted} onPress={() => act("engine.pause", { project: project.id })} />
            {/* With no agent working it would do nothing that Pause does not. */}
            {status.working.length ? (
              <Badge theme={theme} icon="Square" label="Stop now" color={statusDanger} onPress={() => act("engine.stop", { project: project.id })} />
            ) : null}
          </>
        ) : (
          <Badge theme={theme} icon="Play" label="Start" color={statusSuccess} onPress={() => act("engine.start", { project: project.id })} />
        )}
      </View>
      {running && status.working.length ? <Text style={muted}>Stop now cancels the running agent.</Text> : null}
    </View>
  );
}
