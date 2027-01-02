// The automation of every project shown (spec 11.1): a control that starts and pauses, and beside
// it the agents at work. With one project the control is a button with a menu to pause or stop;
// with several it opens a menu of the projects. The agents count shows the figures on hover or press.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Platform, Pressable, Text, useWindowDimensions, View, type ViewProps } from "react-native";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { AgentStatus, EngineStatus } from "../shared/views";
import { useGlobalSettings, type Act } from "./data";
import { automationColor, shade, statusColor } from "./colors";
import { limitLabel, resetTime } from "./limits";
import { MenuItem, Popover, styles } from "./ui";

/** Wide enough for project names. */
const PANEL = 300;
/** The figures and agents of a single project. */
const SINGLE = 280;

/** What is shown of an engine. */
export type Shown = Omit<EngineStatus, "lastTick">;

/** The time of the last pass is left out, as it would draw everything again at every look. Stays the same function, or it would run each time. */
const shown = ({ lastTick: _, ...status }: EngineStatus): Shown => status;

export function useEngineStatuses(projects: ProjectRecord[]) {
  const getStatus = useRpc(RPC["engine.status"]);
  return useQueries({
    queries: projects.map((p) => ({
      queryKey: ["waypoint", "engine", p.id],
      queryFn: () => getStatus({ project: p.id }) as Promise<EngineStatus>,
      // Errors and working agents change without anything being saved.
      refetchInterval: 5000,
      select: shown,
    })),
  }).map((q) => q.data);
}

export function Automation(props: {
  theme: PluginTheme;
  projects: ProjectRecord[];
  statuses: (Shown | undefined)[];
  compact: boolean;
  act: Act;
}) {
  const { theme, projects, statuses, act, compact } = props;
  const [open, setOpen] = useState(false);
  const inside = useRef(false);
  const anchor = useRef<View>(null);
  /** The split button, which its menu lines up with. */
  const split = useRef<View>(null);
  const windowWidth = useWindowDimensions().width;
  // The panel lines up with the label, unless that would push it off the window.
  const [shift, setShift] = useState(0);
  const cap = useGlobalSettings().data?.maxAgents;
  const known = statuses.flatMap((s) => (s ? [s] : []));
  const running = known.filter((s) => s.automation === "running").length;
  const troubled = known.some((s) => s.errors.length);
  // Agents of paused projects are not waited for.
  const limit = limitLabel(known.flatMap((s) => (s.automation === "running" ? s.agents : [])));
  const { text, muted } = styles(theme);
  const color = automationColor(theme, limit ? "limited" : running ? "running" : "paused");
  const label = !running ? "Paused" : running < known.length ? `${running}/${known.length} running` : (limit ?? "Running");
  const single = projects.length === 1;
  const status = statuses[0];
  // The projects share the global cap, so together they never have more slots than that.
  const slots = known.reduce((sum, s) => sum + s.maxAgents, 0);
  const active = known.reduce((sum, s) => sum + s.activeAgents, 0);
  const count = known.length === projects.length ? `${active}/${Math.min(slots, cap ?? slots)}` : "…";
  const pill = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingHorizontal: 10,
    // The shape of the search box beside it.
    height: 30,
    borderRadius: 6,
    borderWidth: 1,
    ...shade(theme, color, "card"),
  };
  const face = (
    <>
      {/* As a switch the icon shows what a press does. Over several projects a press opens a menu, so a dot shows the state. */}
      {single ? (
        <Icon name={running ? "Pause" : "Play"} size={12} color={color} />
      ) : (
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      )}
      {compact ? null : <Text style={text}>{label}</Text>}
    </>
  );

  const toggle = single ? (
    <View ref={split} collapsable={false} style={[pill, { paddingHorizontal: 0, paddingVertical: 0, gap: 0, alignItems: "stretch" }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Automation: ${label}. Press to ${running ? "pause" : "start"}`}
        disabled={!status}
        onPress={() => act(running ? "engine.pause" : "engine.start", { project: projects[0].id })}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10, paddingRight: 8, paddingVertical: 4 }}
      >
        {face}
      </Pressable>
      <View style={{ width: 1, backgroundColor: pill.borderColor }} />
      <Popover
        theme={theme}
        label="Pause or stop"
        // The figures would otherwise lie under the menu.
        onOpen={() => setOpen(false)}
        width={160}
        alignEnd={split}
        triggerStyle={{ flex: 1, justifyContent: "center", paddingLeft: 6, paddingRight: 8 }}
        trigger={<Icon name="ChevronDown" size={12} color={color} />}
      >
        {(close) => {
          const choose = (operation: "engine.pause" | "engine.stop") => () => {
            void act(operation, { project: projects[0].id });
            close();
          };
          return (
            <>
              <MenuItem theme={theme} label="Pause" icon="Pause" disabled={!running} onPress={choose("engine.pause")} />
              {/* With no agent working it would do nothing that Pause does not. */}
              <MenuItem
                theme={theme}
                label="Stop now"
                icon="Square"
                color={theme.colors.statusDanger}
                disabled={!status?.working.length}
                onPress={choose("engine.stop")}
              />
            </>
          );
        }}
      </Popover>
    </View>
  ) : (
    <Popover
      theme={theme}
      label={`Automation: ${label}. Start or pause projects`}
      onOpen={() => setOpen(false)}
      width={PANEL}
      triggerStyle={pill}
      trigger={
        <>
          {face}
          <Icon name="ChevronDown" size={12} color={color} />
        </>
      }
    >
      {() => projects.map((project, i) => <ProjectSwitch key={project.id} theme={theme} project={project} status={statuses[i]} act={act} />)}
    </Popover>
  );

  const agentsStyle = { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, paddingVertical: 4, paddingHorizontal: 2 };
  // What is wrong is told in the panel, so its label is what gives the warning.
  const agents = (
    <>
      {troubled ? <Icon name="TriangleAlert" size={12} color={automationColor(theme, "troubled")} /> : null}
      <Icon name="Bot" size={14} color={theme.colors.foregroundMuted} />
      <Text style={muted} numberOfLines={1}>
        {count}
      </Text>
    </>
  );
  const agentsLabel = `Agents working: ${count}${troubled ? ", with errors" : ""}. Show details`;
  const width = single ? SINGLE : PANEL;
  const stats = () =>
    single ? (
      <View style={{ padding: 8 }}>{status ? <Stats theme={theme} status={status} act={act} /> : <Text style={muted}>Loading…</Text>}</View>
    ) : (
      projects.map((project, i) => (
        <View key={project.id} style={i ? { borderTopWidth: 1, borderColor: theme.colors.border, marginTop: 4, paddingTop: 4 } : null}>
          <ProjectStats theme={theme} project={project} status={statuses[i]} act={act} />
        </View>
      ))
    );

  const show = (next: boolean) => {
    if (next) anchor.current?.measureInWindow((x) => setShift(Math.min(0, windowWidth - 8 - x - width)));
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

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 4 : 8 }}>
      {toggle}
      {Platform.OS !== "web" || compact ? (
        // Native has no hover, and clips what hangs outside its parent: the panel is a popup there.
        // So it is where room is short, to close on a press outside without pressing what is there.
        <Popover theme={theme} label={agentsLabel} width={width} triggerStyle={agentsStyle} trigger={agents}>
          {stats}
        </Popover>
      ) : (
        <View ref={anchor} collapsable={false} {...pointer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={agentsLabel}
            accessibilityState={{ expanded: open }}
            onPress={() => show(inside.current || !open)}
            style={agentsStyle}
          >
            {agents}
          </Pressable>
          {open ? (
            // Padding, not margin, so that the mouse can travel from the label into the panel.
            <View style={{ position: "absolute", top: "100%", left: shift, paddingTop: 6 }}>
              <View style={{ width, padding: 4, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                {stats()}
              </View>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

/** Its name at one end and what it says at the other, which goes under the name when too long for that. */
function Line({ theme, name, children }: { theme: PluginTheme; name: string; children: React.ReactNode }) {
  const { muted } = styles(theme);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12 }}>
      <Text style={muted}>{name}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto", flexShrink: 1 }}>{children}</View>
    </View>
  );
}

/** A project's figures, then the agents it uses. */
function Stats({ theme, status, act }: { theme: PluginTheme; status: Shown; act: Act }) {
  const { muted, error } = styles(theme);
  const value = [muted, { color: theme.colors.foreground, flexShrink: 1 }];
  const figures: [string, string][] = [
    ["Agents", `${status.activeAgents}/${status.maxAgents}`],
    ["Open tasks", `${status.openTasks}/${status.maxOpenTasks}`],
    ["Next", status.queue[0] ?? "nothing ready"],
  ];
  return (
    <View style={{ gap: 4 }}>
      {figures.map(([name, figure]) => (
        <Line key={name} theme={theme} name={name}>
          <Text style={value}>{figure}</Text>
        </Line>
      ))}
      {status.agents.length ? (
        <View style={{ gap: 4, marginTop: 4, paddingTop: 8, borderTopWidth: 1, borderColor: theme.colors.border }}>
          {status.agents.map((agent) => (
            <AgentLine key={agent.preset ?? ""} theme={theme} agent={agent} act={act} />
          ))}
        </View>
      ) : null}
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

/** What an agent is doing, or what it waits for. */
export function agentState({ hold, working }: Pick<AgentStatus, "hold" | "working">): string {
  // One that was already in a turn when the limit was found may still be finishing.
  if (hold) return `${hold.reason} · ${resetTime(hold.until)}`;
  return working.length ? `Working on ${working.join(", ")}` : "Idle";
}

/** One agent and what it is doing, with a dot in the color of that. */
function AgentLine({ theme, agent, act }: { theme: PluginTheme; agent: AgentStatus; act: Act }) {
  const { muted } = styles(theme);
  const { preset, hold, working } = agent;
  const limited = automationColor(theme, "limited");
  const dot = hold ? limited : working.length ? statusColor(theme, "in_progress") : theme.colors.foregroundMuted;
  return (
    <>
      <Line theme={theme} name={preset ?? "Adopted agent"}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot, opacity: hold || working.length ? 1 : 0.45 }} />
        <Text style={[muted, { flexShrink: 1, color: hold ? limited : theme.colors.foreground }]}>{agentState(agent)}</Text>
      </Line>
      {hold && preset ? (
        <View style={{ alignSelf: "flex-end" }}>
          <Badge theme={theme} icon="Play" label="Try now" color={limited} onPress={() => act("preset.release", { name: preset })} />
        </View>
      ) : null}
    </>
  );
}

/** An action inside the panel, shaped like the button that opens it. */
function Badge(props: { theme: PluginTheme; icon: string; label: string; color: string; onPress(): void }) {
  const { theme, color } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={4}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, height: 30, borderRadius: 6, borderWidth: 1, ...shade(theme, color, "card") }}
    >
      <Icon name={props.icon} size={11} color={color} />
      <Text style={styles(theme).text}>{props.label}</Text>
    </Pressable>
  );
}

interface ProjectProps {
  theme: PluginTheme;
  project: ProjectRecord;
  status: Shown | undefined;
  act: Act;
}

/** One project's row in the menu of the play button: its state, and what can be done about it. */
function ProjectSwitch({ theme, project, status, act }: ProjectProps) {
  const { text, muted, row } = styles(theme);
  const running = status?.automation === "running";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 8 }}>
      <View style={{ flex: 1 }}>
        <Text style={text}>{project.name}</Text>
        <Text style={muted}>{status ? (running ? "running" : "paused") : "…"}</Text>
      </View>
      {status ? (
        <View style={row}>
          {running ? (
            <>
              <Badge theme={theme} icon="Pause" label="Pause" color={automationColor(theme, "paused")} onPress={() => act("engine.pause", { project: project.id })} />
              {/* With no agent working it would do nothing that Pause does not. */}
              {status.working.length ? (
                <Badge theme={theme} icon="Square" label="Stop now" color={theme.colors.statusDanger} onPress={() => act("engine.stop", { project: project.id })} />
              ) : null}
            </>
          ) : (
            <Badge theme={theme} icon="Play" label="Start" color={automationColor(theme, "running")} onPress={() => act("engine.start", { project: project.id })} />
          )}
        </View>
      ) : null}
    </View>
  );
}

/** One project's figures in the panel of all of them. */
function ProjectStats({ theme, project, status, act }: ProjectProps) {
  const { text, muted } = styles(theme);
  if (!status) return <Text style={[muted, { padding: 8 }]}>{project.name}…</Text>;
  const running = status.automation === "running";
  return (
    <View style={{ gap: 8, padding: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: automationColor(theme, running ? "running" : "paused") }} />
        <Text style={[text, { flex: 1, fontWeight: "700" }]}>{project.name}</Text>
        <Text style={muted}>{running ? "running" : "paused"}</Text>
      </View>
      <Stats theme={theme} status={status} act={act} />
    </View>
  );
}
