// The ranked backlog (spec 11.3). Ranks are per project, so each project has its own list.
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Text, View } from "react-native";
import { useTask, type Act, type Item } from "./data";
import { compare, type Filters } from "./filters";
import { Arrow, Entries, Facts, Picking, rowStyle, RowText, Unfolded } from "./entry";
import { useKept } from "./kept";
import { rankBetween } from "./rank";
import { Check, Section, styles, TextButton } from "./ui";
import { watchPointer } from "./web";

export function Backlog(props: {
  theme: PluginTheme;
  tasks: Item[];
  /** Those filtered out too, whose ranks are taken. */
  all: Item[];
  filters: Filters;
  act: Act;
  /** The task in the task panel. */
  selected: string | null;
  /** Whether rows unfold in place. If not, they show their task in the panel. */
  unfolds: boolean;
  compact: boolean;
  onOpen(id: string): void;
}) {
  const { theme, filters, act } = props;
  const { muted } = styles(theme);
  const [picked, setPicked] = useState<string[]>([]);
  const [unfolded, setUnfolded] = useKept<string[]>("backlog unfolded", []);
  const isOpen = (id: string) => props.unfolds && unfolded.includes(id);
  const tasks = props.tasks.filter((t) => t.status === "backlog").sort(compare(filters.sort));
  const projects = [...new Map(tasks.map((t) => [t.project.id, t.project])).values()];
  // Dragging sets the manual order, which priority order keeps within each priority.
  const byPriority = filters.sort === "default" || filters.sort === "priority";
  const canDrag = filters.sort === "rank" || byPriority;

  /** Gives the task a rank between its new neighbours. */
  async function reorder(list: Item[], from: number, to: number) {
    if (byPriority) {
      // Stay among tasks of the same priority; priority itself is changed on the task.
      const same = list.flatMap((t, i) => (t.priority === list[from].priority ? [i] : []));
      to = Math.max(same[0], Math.min(to, same[same.length - 1]));
    }
    if (from === to) return;
    const rest = list.filter((_, i) => i !== from);
    const group = (tasks: Item[]) => tasks.filter((t) => !byPriority || t.priority === list[from].priority);
    const project = props.all.filter((t) => t.project.id === list[from].project.id);
    for (const { id, rank } of rankBetween(list[from], group(rest.slice(0, to)), group(rest.slice(to)), project)) {
      if (!(await act("task.update", { key: id, rank }))) return;
    }
  }

  if (!tasks.length) return <Text style={muted}>The backlog is empty. Planned tasks land here.</Text>;
  return (
    <View style={{ gap: 20 }}>
      {projects.map((project) => {
        const list = tasks.filter((t) => t.project.id === project.id);
        const ids = list.map((t) => t.id);
        const chosen = list.filter((t) => picked.includes(t.id));
        const none = () => setPicked((all) => all.filter((id) => !ids.includes(id)));
        return (
          <Entries
            key={project.id}
            theme={theme}
            title={project.name}
            count={list.length}
            actions={
              <Picking theme={theme} total={list.length} picked={chosen.length} onAll={() => setPicked((all) => [...new Set([...all, ...ids])])} onNone={none}>
                <TextButton
                  theme={theme}
                  muted
                  icon="ArrowRight"
                  label={`Move ${chosen.length} to To Do`}
                  onPress={async () => {
                    for (const task of chosen) await act("task.set_status", { key: task.id, status: "todo" });
                    none();
                  }}
                />
              </Picking>
            }
          >
            <Rows
              theme={theme}
              canDrag={canDrag}
              ids={ids}
              selected={props.selected}
              onReorder={(from, to) => void reorder(list, from, to)}
              render={(index) => {
                const task = list[index];
                return (
                  <RowText
                    theme={theme}
                    lead={
                      <Check
                        theme={theme}
                        label={`Select ${task.key}`}
                        checked={picked.includes(task.id)}
                        onPress={() => setPicked((all) => (all.includes(task.id) ? all.filter((id) => id !== task.id) : [...all, task.id]))}
                      />
                    }
                    leadPresses
                    title={task.title}
                    meta={
                      <>
                        {task.key} · <Facts theme={theme} priority={task.priority} labels={task.labels} />
                        {task.dependsOn.length ? ` · depends on ${task.dependsOn.join(", ")}` : ""}
                        {task.acceptance ? "" : " · no acceptance"}
                      </>
                    }
                    end={props.unfolds ? <Arrow theme={theme} open={isOpen(task.id)} /> : null}
                    full={isOpen(task.id)}
                    expanded={props.unfolds ? isOpen(task.id) : undefined}
                    selected={props.selected === task.id}
                    onPress={() =>
                      props.unfolds
                        ? setUnfolded((all) => (all.includes(task.id) ? all.filter((id) => id !== task.id) : [...all, task.id]))
                        : props.onOpen(task.id)
                    }
                  />
                );
              }}
              below={(index) =>
                isOpen(ids[index]!) ? (
                  <Unfolded compact={props.compact}>
                    <Spec theme={theme} task={list[index]!} onOpen={() => props.onOpen(ids[index]!)} />
                  </Unfolded>
                ) : null
              }
            />
          </Entries>
        );
      })}
    </View>
  );
}

/** What is planned for a task, to read through. */
function Spec({ theme, task, onOpen }: { theme: PluginTheme; task: Item; onOpen(): void }) {
  const { muted, error } = styles(theme);
  const query = useTask(task.id);
  return (
    <>
      <TextButton theme={theme} muted icon="PanelRight" label="Open task" onPress={onOpen} />
      {query.data ? (
        query.data.description ? <Markdown>{query.data.description}</Markdown> : <Text style={muted}>No description.</Text>
      ) : (
        <Text style={query.error ? error : muted}>{query.error?.message ?? "Loading…"}</Text>
      )}
      {task.acceptance ? (
        <Section theme={theme} title="Acceptance criteria">
          <Markdown>{task.acceptance}</Markdown>
        </Section>
      ) : null}
    </>
  );
}

/** How long a finger rests on a row to pick it up, in ms. Moving sooner scrolls the list. */
const HOLD = 300;
/** How far a press moves before it is no longer one. */
const SLOP = 8;

/** A list whose rows can be reordered by dragging them. */
function Rows(props: {
  theme: PluginTheme;
  canDrag: boolean;
  ids: string[];
  selected: string | null;
  render(index: number): React.ReactNode;
  /** Under a row, while it is unfolded. */
  below(index: number): React.ReactNode;
  onReorder(from: number, to: number): void;
}) {
  const heights = useRef(new Map<string, number>());
  const target = (from: number, dy: number) => {
    let to = from;
    let left = Math.abs(dy);
    const step = dy < 0 ? -1 : 1;
    while (props.ids[to + step]) {
      const height = heights.current.get(props.ids[to + step]) ?? 56;
      if (left < height / 2) break;
      left -= height;
      to += step;
    }
    return to;
  };
  return (
    <>
      {props.ids.map((id, index) => (
        <Row
          key={id}
          theme={props.theme}
          canDrag={props.canDrag}
          selected={props.selected === id}
          onHeight={(h) => heights.current.set(id, h)}
          onDrop={(dy) => props.onReorder(index, target(index, dy))}
          below={props.below(index)}
        >
          {props.render(index)}
        </Row>
      ))}
    </>
  );
}

function Row(props: {
  theme: PluginTheme;
  canDrag: boolean;
  selected: boolean;
  onHeight(height: number): void;
  onDrop(dy: number): void;
  below: React.ReactNode;
  children: React.ReactNode;
}) {
  const offset = useRef(new Animated.Value(0)).current;
  const latest = useRef(props);
  latest.current = props;
  const [active, setActive] = useState(false);
  const handle = useRef<View>(null);
  /** A mouse drags at once, as it has a wheel to scroll with. */
  const mouse = useRef(false);
  const held = useRef(false);
  /** Whether the last press picked the row up. */
  const moved = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const letGo = useRef(() => {
    clearTimeout(timer.current);
    held.current = false;
    setActive(false);
  }).current;
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    return watchPointer(handle.current, {
      onDown: (type) => {
        mouse.current = type === "mouse";
        moved.current = false;
      },
      // The browser would scroll the list under a row that is picked up.
      keepsTouch: () => held.current,
      // The row is still under the pointer that lets it go.
      dropsClick: () => moved.current,
    });
  }, []);
  const responder = useRef(
    (() => {
      const drags = (_: unknown, g: { dx: number; dy: number }) => {
        if (!latest.current.canDrag) return false;
        if (held.current) return true;
        if (Math.abs(g.dx) + Math.abs(g.dy) <= SLOP) return false;
        clearTimeout(timer.current);
        return mouse.current;
      };
      const finish = (dy: number) => {
        letGo();
        offset.setValue(0);
        latest.current.onDrop(dy);
      };
      return PanResponder.create({
        // Only looks on: a press without movement still reaches what is pressed.
        onStartShouldSetPanResponderCapture: () => {
          clearTimeout(timer.current);
          if (latest.current.canDrag && !mouse.current)
            timer.current = setTimeout(() => {
              held.current = true;
              moved.current = true;
              setActive(true);
            }, HOLD);
          return false;
        },
        onMoveShouldSetPanResponder: drags,
        onMoveShouldSetPanResponderCapture: drags,
        onPanResponderGrant: () => {
          moved.current = true;
          setActive(true);
        },
        onPanResponderMove: (_, g) => offset.setValue(g.dy),
        onPanResponderRelease: (_, g) => finish(g.dy),
        onPanResponderTerminate: () => finish(0),
        onPanResponderTerminationRequest: () => false,
      });
    })(),
  ).current;
  return (
    <Animated.View
      // A row is not background, even between its parts.
      onStartShouldSetResponder={() => true}
      onLayout={(e) => props.onHeight(e.nativeEvent.layout.height + 4)}
      style={{
        ...rowStyle(props.theme, props.selected),
        ...(active ? { borderColor: props.theme.colors.foregroundMuted } : null),
        transform: [{ translateY: offset }],
        zIndex: active ? 10 : 0,
      }}
    >
      {/* Not what is unfolded below, whose text can be selected. */}
      <View
        ref={handle}
        collapsable={false}
        {...responder.panHandlers}
        onTouchEnd={letGo}
        onTouchCancel={letGo}
        style={props.canDrag ? ({ userSelect: "none" } as object) : null}
      >
        {props.children}
      </View>
      {props.below}
    </Animated.View>
  );
}
