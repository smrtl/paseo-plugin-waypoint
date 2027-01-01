// The ranked backlog (spec 11.3). Ranks are per project, so each project has its own list.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Animated, PanResponder, Text, View } from "react-native";
import type { Act, Item } from "./data";
import { compare, type Filters } from "./filters";
import { Entries, Facts, Picking, rowStyle, RowText } from "./entry";
import { rankBetween } from "./rank";
import { Check, styles, TextButton } from "./ui";

export function Backlog(props: {
  theme: PluginTheme;
  tasks: Item[];
  /** Those filtered out too, whose ranks are taken. */
  all: Item[];
  filters: Filters;
  act: Act;
  /** The task in the task panel. */
  selected: string | null;
  onOpen(id: string): void;
}) {
  const { theme, filters, act } = props;
  const { muted } = styles(theme);
  const [picked, setPicked] = useState<string[]>([]);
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
                    title={task.title}
                    meta={
                      <>
                        {task.key} · <Facts theme={theme} priority={task.priority} labels={task.labels} />
                        {task.dependsOn.length ? ` · depends on ${task.dependsOn.join(", ")}` : ""}
                        {task.acceptance ? "" : " · no acceptance"}
                      </>
                    }
                    selected={props.selected === task.id}
                    onPress={() => props.onOpen(task.id)}
                  />
                );
              }}
            />
          </Entries>
        );
      })}
    </View>
  );
}

/** A list whose rows can be reordered by their grip. */
function Rows(props: {
  theme: PluginTheme;
  canDrag: boolean;
  ids: string[];
  selected: string | null;
  render(index: number): React.ReactNode;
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
  children: React.ReactNode;
}) {
  const offset = useRef(new Animated.Value(0)).current;
  const latest = useRef(props);
  latest.current = props;
  const [active, setActive] = useState(false);
  const responder = useRef(
    (() => {
      const finish = (dy: number) => {
        setActive(false);
        offset.setValue(0);
        latest.current.onDrop(dy);
      };
      return PanResponder.create({
        onStartShouldSetPanResponder: () => latest.current.canDrag,
        onPanResponderGrant: () => setActive(true),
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
        flexDirection: "row",
        gap: 8,
        alignItems: "center",
        padding: 8,
        transform: [{ translateY: offset }],
        zIndex: active ? 10 : 0,
      }}
    >
      {props.canDrag ? (
        <View {...responder.panHandlers} accessibilityLabel="Drag to reorder" style={{ padding: 4 }}>
          <Icon name="GripVertical" size={16} color={props.theme.colors.foregroundMuted} />
        </View>
      ) : null}
      {props.children}
    </Animated.View>
  );
}
