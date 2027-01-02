// The ranked backlog (spec 11.3). Ranks are per project, so each project has its own list.
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AccessibilityInfo, Animated, PanResponder, Platform, Text, View, type GestureResponderEvent } from "react-native";
import { isClosed } from "../shared/core/lifecycle";
import { useTask, type Act, type Item } from "./data";
import { compare, type Filters } from "./filters";
import { Arrow, Entries, Facts, Picking, rowStyle, RowText, Unfolded } from "./entry";
import { useKept } from "./kept";
import { ScrollLock } from "./keyboard";
import { rankBetween } from "./rank";
import { Check, Section, styles, TextButton } from "./ui";
import type { Move } from "./undo";
import { watchPointer } from "./web";

export function Backlog(props: {
  theme: PluginTheme;
  tasks: Item[];
  /** Those filtered out too, whose places count when one is dragged. */
  all: Item[];
  filters: Filters;
  act: Act;
  move: Move;
  /** The task in the task panel. */
  selected: string | null;
  /** Whether rows unfold in place. If not, they show their task in the panel. */
  unfolds: boolean;
  compact: boolean;
  searching: boolean;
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
    // Without the finished ones, as a save would make them count as just finished.
    const project = props.all.filter((t) => t.project.id === list[from].project.id && !isClosed(t.status));
    const ranks = rankBetween(list[from], group(rest.slice(0, to)), group(rest.slice(to)), project);
    for (const [i, { id, rank }] of ranks.entries()) {
      if (!(await act("task.update", { key: id, rank }, { more: i < ranks.length - 1 }))) return;
    }
  }

  // A search that matches nothing is spoken of above.
  if (!tasks.length) return props.searching ? null : <Text style={muted}>The backlog is empty. Planned tasks land here.</Text>;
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
                    await props.move(chosen, "todo");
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
              render={(index, press) => {
                const task = list[index];
                return (
                  <RowText
                    theme={theme}
                    lead={
                      <Check
                        theme={theme}
                        label={`Select ${task.key}`}
                        checked={picked.includes(task.id)}
                        onPress={press(() => setPicked((all) => (all.includes(task.id) ? all.filter((id) => id !== task.id) : [...all, task.id])))}
                      />
                    }
                    leadPresses
                    title={task.title}
                    found={task.found}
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
                    onPress={press(() =>
                      props.unfolds
                        ? setUnfolded((all) => (all.includes(task.id) ? all.filter((id) => id !== task.id) : [...all, task.id]))
                        : props.onOpen(task.id),
                    )}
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
  /** What it does on a press goes through `press`, which leaves out the one that picks a row up. */
  render(index: number, press: (run: () => void) => () => void): React.ReactNode;
  /** Under a row, while it is unfolded. */
  below(index: number): React.ReactNode;
  /** The first and last place a row can go to. */
  reach(from: number): [number, number];
  /** Done once it is saved or has failed, and everything is read back. */
  onReorder(from: number, to: number): Promise<void>;
}) {
  const heights = useRef(new Map<string, number>());
  const heightOf = (id: string) => heights.current.get(id) ?? 56;
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  /** How far down the dragged row is. Not in the state, as rows only change when its target does. */
  const dragged = useRef(0);
  /** Whether the last press picked a row up. */
  const lifted = useRef(false);
  // Browsers drop the click themselves, see `watchPointer`.
  const press = (run: () => void) => () => {
    if (Platform.OS === "web" || !lifted.current) run();
  };
  /** The order after a drop, shown while it is being saved. */
  const [dropped, setDropped] = useState<string[] | null>(null);
  const [still, setStill] = useState(false);
  useEffect(() => void AccessibilityInfo.isReduceMotionEnabled().then(setStill), []);
  const { ids } = props;
  const shown = dropped ? [...dropped.filter((id) => ids.includes(id)), ...ids.filter((id) => !dropped.includes(id))] : ids;
  // As soon as the order is read back. What else is being read does not matter to the next drag.
  const saved = !!dropped && shown.every((id, i) => id === ids[i]);
  useEffect(() => {
    if (saved) setDropped(null);
  }, [saved]);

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
    void props.onReorder(from, to).finally(() => setDropped((now) => (now === order ? null : now)));
    const passed = to > from ? ids.slice(from + 1, to + 1) : ids.slice(to, from);
    return Math.sign(to - from) * passed.reduce((sum, other) => sum + heightOf(other), 0);
  };

  const from = drag ? ids.indexOf(drag.id) : -1;
  // Worked out again, as the list may have changed under a row that is held still.
  const to = from < 0 ? -1 : target(from, dragged.current);
  const shift = (place: number) => {
    if (!drag || from < 0) return 0;
    if (place > from && place <= to) return -heightOf(drag.id);
    return place < from && place >= to ? heightOf(drag.id) : 0;
  };
  const [first, last] = from >= 0 ? props.reach(from) : [0, ids.length - 1];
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
            lifted={lifted}
            onHeight={(h) => heights.current.set(id, h)}
            onMove={(dy) => {
              dragged.current = dy;
              const next = target(index, dy);
              setDrag((now) => (now?.id === id && now.to === next ? now : { id, to: next }));
            }}
            onDrop={(dy) => drop(id, dy)}
            below={props.below(index)}
          >
            {props.render(index, press)}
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
  /** Set while a press picks the row up, and until what that press does is past. */
  lifted: RefObject<boolean>;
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
  /**
   * Whether a pointer came down here that is yet to be dealt with. Once a finger is lifted, browsers also tell of a
   * mouse press at that spot, which may by then be another row, and nothing says when that one ends.
   */
  const pressed = useRef(Platform.OS !== "web");
  const held = useRef(false);
  const dragging = useRef(false);
  const lock = useContext(ScrollLock);
  /** The finger that began the press. Others are ignored. */
  const finger = useRef<unknown>(null);
  /** Where the press began, and how far down it is now. A quick mouse is not seen on all of its way, so steps are not added up. */
  const start = useRef({ x: 0, y: 0 });
  const down = useRef(0);
  /** Where a dropped row is let go, from its new place. Null once it is on its way there. */
  const landing = useRef<number | null>(null);
  const { lifted } = props;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pickUp = useRef(() => {
    lifted.current = true;
    lock(true);
    setActive(true);
    latest.current.onMove(down.current);
  }).current;
  const putDown = useRef(() => {
    clearTimeout(timer.current);
    held.current = false;
    dragging.current = false;
    lock(false);
    // On native the press itself is still to come, and nothing else tells when the next one starts for a screen reader.
    if (Platform.OS !== "web") setTimeout(() => (lifted.current = false));
  }).current;
  /** The press is over. A drag has an end of its own. */
  const letGo = useRef(() => {
    clearTimeout(timer.current);
    if (dragging.current || !held.current) return;
    putDown();
    setActive(false);
    latest.current.onDrop(0);
  }).current;
  const glide = useRef((to: number, then?: () => void) => {
    Animated.timing(offset, { toValue: to, duration: latest.current.still ? 0 : GLIDE, useNativeDriver: false }).start(then);
  }).current;
  const settle = useRef(() =>
    glide(0, () => {
      if (!dragging.current) setActive(false);
    }),
  ).current;
  const finish = useRef((dy: number) => {
    if (!dragging.current) return;
    putDown();
    // The order may have been changed to one that is not set by dragging.
    const replaced = latest.current.onDrop(latest.current.canDrag ? dy : 0);
    if (replaced) landing.current = dy - replaced;
    else settle();
  }).current;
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
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (!held.current && !dragging.current) return;
      putDown();
      latest.current.onDrop(0);
    },
    [],
  );
  useEffect(() => {
    return watchPointer(handle.current, {
      onDown: (type) => {
        mouse.current = type === "mouse";
        pressed.current = true;
        lifted.current = false;
      },
      onUp: (cancelled) => {
        if (cancelled) finish(0);
        letGo();
      },
      // The browser would scroll the list under a row that is picked up.
      keepsTouch: () => held.current || dragging.current,
      // The row is still under the pointer that lets it go.
      dropsClick: () => lifted.current,
      follows: () => latest.current.canDrag,
    });
  }, []);
  const responder = useRef(
    (() => {
      /** Where the finger that began the press is. Null if the event is about another one only. */
      const follow = ({ nativeEvent }: GestureResponderEvent) => {
        const touch = nativeEvent.touches.find((t) => t.identifier === finger.current);
        if (touch) down.current = touch.pageY - start.current.y;
        return touch ?? null;
      };
      const drags = (event: GestureResponderEvent) => {
        if (!latest.current.canDrag) return false;
        const touch = follow(event);
        if (!touch) return false;
        if (held.current) return true;
        if (Math.abs(touch.pageX - start.current.x) + Math.abs(down.current) <= SLOP) return false;
        clearTimeout(timer.current);
        return mouse.current;
      };
      return PanResponder.create({
        // Only looks on: a press without movement still reaches what is pressed.
        onStartShouldSetPanResponderCapture: ({ nativeEvent: { touches } }) => {
          if (touches.length !== 1) {
            // Two fingers do not hold a row, and a second one does not disturb the first.
            clearTimeout(timer.current);
            return false;
          }
          if (!pressed.current) return false;
          if (Platform.OS === "web") pressed.current = false;
          finger.current = touches[0]!.identifier;
          start.current = { x: touches[0]!.pageX, y: touches[0]!.pageY };
          down.current = 0;
          clearTimeout(timer.current);
          if (latest.current.canDrag && !mouse.current)
            timer.current = setTimeout(() => {
              // Saving the last drop may have begun since.
              if (!latest.current.canDrag) return;
              held.current = true;
              down.current = 0;
              pickUp();
            }, HOLD);
          return false;
        },
        onMoveShouldSetPanResponder: drags,
        onMoveShouldSetPanResponderCapture: drags,
        onPanResponderGrant: () => {
          dragging.current = true;
          offset.setValue(down.current);
          pickUp();
        },
        onPanResponderMove: (event) => {
          // One that was taken away may still be told about.
          if (!dragging.current || !follow(event)) return;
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
