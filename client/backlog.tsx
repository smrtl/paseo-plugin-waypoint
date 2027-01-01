// The ranked backlog (spec 11.3). Ranks are per project, so each project has its own list.
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, PanResponder, Text, View, type GestureResponderEvent } from "react-native";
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

  /** The first and last place a task can be dragged to. */
  function reach(list: Item[], from: number): [number, number] {
    if (!byPriority) return [0, list.length - 1];
    // Stay among tasks of the same priority; priority itself is changed on the task.
    const same = list.flatMap((t, i) => (t.priority === list[from].priority ? [i] : []));
    return [same[0], same[same.length - 1]];
  }

  /** Gives the task a rank between its new neighbours. */
  async function reorder(list: Item[], from: number, to: number) {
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
              reach={(from) => reach(list, from)}
              onReorder={(from, to) => reorder(list, from, to)}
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
/** How long rows take to make room, in ms. */
const GLIDE = 150;
/** How much is left of a row that the dragged one cannot trade places with. */
const FADED = 0.3;

/** A list whose rows can be reordered by dragging them. The others make room where the dragged one would drop, or fade if it cannot go there. */
function Rows(props: {
  theme: PluginTheme;
  canDrag: boolean;
  ids: string[];
  selected: string | null;
  render(index: number): React.ReactNode;
  /** Under a row, while it is unfolded. */
  below(index: number): React.ReactNode;
  /** The first and last place a row can go to. */
  reach(from: number): [number, number];
  /** Done once the new order has been read back. */
  onReorder(from: number, to: number): Promise<void>;
}) {
  const heights = useRef(new Map<string, number>());
  const heightOf = (id: string) => heights.current.get(id) ?? 56;
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  /** The order after a drop, shown while it is being saved. */
  const [dropped, setDropped] = useState<string[] | null>(null);
  const [still, setStill] = useState(false);
  useEffect(() => void AccessibilityInfo.isReduceMotionEnabled().then(setStill), []);
  const { ids } = props;
  const shown = dropped ? [...dropped.filter((id) => ids.includes(id)), ...ids.filter((id) => !dropped.includes(id))] : ids;

  const target = (from: number, dy: number) => {
    const [first, last] = props.reach(from);
    let to = from;
    let left = Math.abs(dy);
    const step = dy < 0 ? -1 : 1;
    while (to + step >= first && to + step <= last) {
      const height = heightOf(ids[to + step]!);
      if (left < height / 2) break;
      left -= height;
      to += step;
    }
    return to;
  };
  /** Returns how far down the row's own place has moved. */
  const drop = (id: string, dy: number) => {
    setDrag(null);
    const from = ids.indexOf(id);
    const to = from < 0 ? from : target(from, dy);
    if (to === from) return 0;
    const order = ids.filter((other) => other !== id);
    order.splice(to, 0, id);
    setDropped(order);
    void props.onReorder(from, to).finally(() => setDropped(null));
    const passed = to > from ? ids.slice(from + 1, to + 1) : ids.slice(to, from);
    return Math.sign(to - from) * passed.reduce((sum, other) => sum + heightOf(other), 0);
  };

  const from = drag ? shown.indexOf(drag.id) : -1;
  const shift = (place: number) => {
    if (!drag || from < 0) return 0;
    if (place > from && place <= drag.to) return -heightOf(drag.id);
    return place < from && place >= drag.to ? heightOf(drag.id) : 0;
  };
  const [first, last] = drag && ids.includes(drag.id) ? props.reach(ids.indexOf(drag.id)) : [0, ids.length - 1];
  return (
    <>
      {shown.map((id, place) => {
        const index = ids.indexOf(id);
        return (
          <Row
            key={id}
            theme={props.theme}
            canDrag={props.canDrag && !dropped}
            selected={props.selected === id}
            place={place}
            shift={shift(place)}
            faded={place < first || place > last}
            still={still}
            onHeight={(h) => heights.current.set(id, h)}
            onMove={(dy) => {
              const to = target(index, dy);
              setDrag((now) => (now?.id === id && now.to === to ? now : { id, to }));
            }}
            onDrop={(dy) => drop(id, dy)}
            below={props.below(index)}
          >
            {props.render(index)}
          </Row>
        );
      })}
    </>
  );
}

function Row(props: {
  theme: PluginTheme;
  canDrag: boolean;
  selected: boolean;
  /** Its position in the list as shown. */
  place: number;
  /** How far it is out of its place, to make room for the dragged row. */
  shift: number;
  /** Out of reach of the dragged row. */
  faded: boolean;
  /** Moves without animation. */
  still: boolean;
  onHeight(height: number): void;
  /** With 0 when it is picked up. */
  onMove(dy: number): void;
  /** Returns how far down the row's own place has moved. */
  onDrop(dy: number): number;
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
  const dragging = useRef(false);
  /** Where the press began, and how far down it is now. A quick mouse is not seen on all of its way, so steps are not added up. */
  const start = useRef({ x: 0, y: 0 });
  const down = useRef(0);
  /** Where a dropped row is let go, from its new place. Null once it is on its way there. */
  const landing = useRef<number | null>(null);
  /** Whether the last press picked the row up. */
  const moved = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const letGo = useRef(() => {
    clearTimeout(timer.current);
    held.current = false;
    if (dragging.current) return;
    setActive(false);
    // Picked up, but not moved.
    if (moved.current) latest.current.onDrop(0);
  }).current;
  const glide = useRef((to: number, then?: () => void) => {
    Animated.timing(offset, { toValue: to, duration: latest.current.still ? 0 : GLIDE, useNativeDriver: false }).start(then);
  }).current;
  const settle = useRef(() =>
    glide(0, () => {
      if (!dragging.current) setActive(false);
    }),
  ).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const { place, shift, faded } = props;
  useEffect(() => {
    Animated.timing(opacity, { toValue: faded ? FADED : 1, duration: latest.current.still ? 0 : GLIDE, useNativeDriver: false }).start();
  }, [faded, opacity]);
  const placed = useRef(place);
  // Before the new order is painted, as what moved a row out of its place and its new place are the same spot.
  useLayoutEffect(() => {
    const replaced = placed.current !== place;
    placed.current = place;
    if (dragging.current) return;
    if (landing.current !== null) {
      offset.setValue(landing.current);
      landing.current = null;
      settle();
    } else if (replaced) offset.setValue(shift);
    else glide(shift);
  }, [place, shift]);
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
      follows: () => latest.current.canDrag,
    });
  }, []);
  const responder = useRef(
    (() => {
      const drags = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        if (!latest.current.canDrag) return false;
        if (held.current) return true;
        if (Math.abs(pageX - start.current.x) + Math.abs(pageY - start.current.y) <= SLOP) return false;
        clearTimeout(timer.current);
        return mouse.current;
      };
      const finish = (dy: number) => {
        dragging.current = false;
        clearTimeout(timer.current);
        held.current = false;
        const replaced = latest.current.onDrop(dy);
        if (replaced) landing.current = dy - replaced;
        else settle();
      };
      return PanResponder.create({
        // Only looks on: a press without movement still reaches what is pressed.
        onStartShouldSetPanResponderCapture: ({ nativeEvent: { pageX, pageY } }) => {
          // Another finger.
          if (dragging.current) return false;
          start.current = { x: pageX, y: pageY };
          down.current = 0;
          clearTimeout(timer.current);
          if (latest.current.canDrag && !mouse.current)
            timer.current = setTimeout(() => {
              held.current = true;
              moved.current = true;
              setActive(true);
              latest.current.onMove(0);
            }, HOLD);
          return false;
        },
        onMoveShouldSetPanResponder: drags,
        onMoveShouldSetPanResponderCapture: drags,
        onPanResponderGrant: () => {
          moved.current = true;
          dragging.current = true;
          setActive(true);
          latest.current.onMove(0);
        },
        onPanResponderMove: ({ nativeEvent: { pageY } }) => {
          down.current = pageY - start.current.y;
          offset.setValue(down.current);
          latest.current.onMove(down.current);
        },
        onPanResponderRelease: () => finish(down.current),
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
        opacity,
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
