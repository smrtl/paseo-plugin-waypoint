// Four columns with drag and drop (spec 11.2), and the grouped list used on narrow screens.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView as ColumnScroll, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import type { Status } from "../shared/core/model";
import { Card } from "./card";
import type { Act, Item } from "./data";
import { recentlyDone } from "./done";
import { compare, type Filters, type Sort } from "./filters";
import { confirmation } from "./moves";
import { mostUrgentColors, shade, statusColor } from "./colors";
import { Button, Confirm, GroupTitle, STATUS, styles } from "./ui";

interface Props {
  theme: PluginTheme;
  tasks: Item[];
  filters: Filters;
  compact: boolean;
  cancelled: boolean;
  selected: string | null;
  act: Act;
  onOpen(id: string): void;
  onNewTodo(): void;
  /** How much of the board's right side lies under the task panel. */
  covered?: number;
}

const COLUMNS: Status[] = ["todo", "in_progress", "in_review", "done"];
const GAP = 12;

/** Where a card is on the window. */
interface Rect {
  x: number;
  y: number;
  width: number;
}

/** Tasks needing input first, longest waiting on top; the rest in the chosen order. */
function arrange(tasks: Item[], status: Status, filters: Filters): Item[] {
  const order = compare(filters.sort, status);
  return tasks
    .filter((t) => t.status === status)
    .sort((a, b) => {
      if (a.attention && b.attention) return a.attention.since.localeCompare(b.attention.since);
      return Number(!!b.attention) - Number(!!a.attention) || order(a, b);
    });
}

function ColumnTitle({ theme, status, count, sort }: { theme: PluginTheme; status: Status; count: number; sort: Sort }) {
  const title = <GroupTitle theme={theme} icon={STATUS[status].icon} color={statusColor(theme, status)} label={STATUS[status].label} count={count} />;
  // Says that this one is ordered unlike the others.
  if (status !== "done" || sort !== "default") return title;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {title}
      <Text style={styles(theme).muted}>· latest first</Text>
    </View>
  );
}

export function Board(props: Props) {
  const { theme, tasks, filters, compact, act } = props;
  const { muted } = styles(theme);
  const toast = useToast();
  const columns = useRef(new Map<Status, View>());
  const [available, setAvailable] = useState(0);
  const [allDone, setAllDone] = useState(false);
  const [confirm, setConfirm] = useState<{ task: Item; to: Status } | null>(null);
  const shown: Status[] = props.cancelled ? [...COLUMNS, "cancelled"] : COLUMNS;
  // Columns share the width equally, whatever their cards say, and scroll at their narrowest.
  const width = compact ? 260 : Math.max(190, Math.floor((available - GAP * (shown.length - 1)) / shown.length));
  // The panel lies over the board, which keeps its width and scrolls to show what is underneath.
  const covered = props.covered ?? 0;
  const scroller = useRef<ScrollView>(null);
  const scrolled = useRef(0);
  const opened = tasks.find((t) => t.id === props.selected);
  // A sub-task has no card of its own; its parent's stands for it.
  const card = opened?.parent ? tasks.find((t) => t.key === opened.parent) : opened;
  const at = useRef(-1);
  at.current = card ? shown.indexOf(card.status) : -1;
  const visible = available - covered;
  useEffect(() => {
    // Once the room to scroll into has been laid out.
    const frame = requestAnimationFrame(() => {
      const x = scrolled.current;
      if (!covered) {
        const most = shown.length * (width + GAP) - GAP - available;
        if (x > Math.max(0, most)) scroller.current?.scrollTo({ x: Math.max(0, most) });
        return;
      }
      if (at.current < 0) return;
      const left = at.current * (width + GAP);
      // Far enough to clear the panel, without pushing the column's own left side out of view.
      const to = Math.min(left, Math.max(x, left + width + GAP - visible));
      if (to !== x) scroller.current?.scrollTo({ x: to });
    });
    return () => cancelAnimationFrame(frame);
    // Only for a task that was just opened: it must not scroll again as tasks change.
  }, [props.selected, !!covered, available]);
  const move = (task: Item, to: Status, closePr?: boolean) => act("task.set_status", { key: task.id, status: to, closePr });
  const asked = confirm ? confirmation(confirm.task, confirm.to) : null;

  // Measured as the drag starts, before anything can move the columns.
  const bounds = useRef<[Status, number, number][]>([]);
  const droppedAt = useRef(0);
  // Nothing can be dropped on a column through the task panel.
  const edge = useRef(Infinity);
  // A column clips what it scrolls, so the card being dragged is a copy floating over the board.
  const board = useRef<View>(null);
  const offset = useRef(new Animated.ValueXY()).current;
  const [ghost, setGhost] = useState<(Rect & { task: Item }) | null>(null);
  const held = useRef(false);

  function start(task: Item, card: View | null) {
    held.current = true;
    offset.setValue({ x: 0, y: 0 });
    card?.measureInWindow((x, y, width) =>
      board.current?.measureInWindow((left, top) => {
        edge.current = covered ? left + visible : Infinity;
        if (held.current) setGhost({ task, x: x - left, y: y - top, width });
      }),
    );
    bounds.current = [];
    for (const [to, column] of columns.current) {
      column.measureInWindow((left, _, width) => bounds.current.push([to, left, left + width]));
    }
  }

  function drop(task: Item, x: number) {
    // The release also reads as a press on the card; see `open`.
    droppedAt.current = Date.now();
    held.current = false;
    setGhost(null);
    const to = x < edge.current ? bounds.current.find(([, left, right]) => x >= left && x <= right)?.[0] : undefined;
    if (!to || to === task.status) return;
    const why = task.blocked[to];
    if (why) toast.show(why);
    else if (confirmation(task, to)) setConfirm({ task, to });
    else void move(task, to);
  }

  function open(id: string) {
    if (Date.now() - droppedAt.current > 300) props.onOpen(id);
  }

  const column = (status: Status) => {
    // Sub-tasks are steps inside their parent's card.
    let cards = arrange(tasks, status, filters).filter((t) => !t.parent);
    const total = cards.length;
    if (status === "done" && !allDone) {
      cards = cards.filter((t) => recentlyDone(t));
    }
    return (
      <View
        key={status}
        ref={(view) => {
          if (view) columns.current.set(status, view);
          else columns.current.delete(status);
        }}
        collapsable={false}
        style={{
          width,
          minHeight: 0,
          borderRadius: 10,
          backgroundColor: shade(theme, statusColor(theme, status), "faint").backgroundColor,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", padding: 8 }}>
          <ColumnTitle theme={theme} status={status} count={total} sort={filters.sort} />
          {status === "todo" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="New task in To Do" onPress={props.onNewTodo}>
              <Icon name="Plus" size={16} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        {/* The padding is inside, to leave room for the glow of a card. */}
        <ColumnScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingBottom: 8 }}>
          {cards.map((task) => (
            <Draggable
              key={task.id}
              enabled={!compact}
              offset={offset}
              onStart={(card) => start(task, card)}
              onEnd={(x) => drop(task, x)}
            >
              <Card
                theme={theme}
                task={task}
                compact={compact}
                selected={props.selected === task.id}
                onPress={() => open(task.id)}
              />
            </Draggable>
          ))}
          {cards.length < total ? (
            <Button theme={theme} label={`Show all ${total}`} onPress={() => setAllDone(true)} />
          ) : null}
          {!total ? <Text style={muted}>Nothing here</Text> : null}
        </ColumnScroll>
      </View>
    );
  };

  const row = <View style={{ flexDirection: "row", gap: GAP, alignItems: "stretch" }}>{shown.map(column)}</View>;
  return (
    // Dragging a card must not select text.
    <View ref={board} collapsable={false} style={[{ flex: 1, minHeight: 0, gap: 8 }, { userSelect: "none" } as object]}>
      {confirm && asked ? (
        <Confirm
          theme={theme}
          {...asked}
          action="Move"
          style={{ paddingRight: covered }}
          onConfirm={(closePr) => {
            void move(confirm.task, confirm.to, closePr);
            setConfirm(null);
          }}
          onKeep={() => setConfirm(null)}
        />
      ) : null}
      <ScrollView
        ref={scroller}
        horizontal
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, paddingRight: covered ? covered + GAP : 0 }}
        onScroll={(e) => {
          scrolled.current = e.nativeEvent.contentOffset.x;
        }}
        scrollEventThrottle={16}
        onLayout={(e) => setAvailable(e.nativeEvent.layout.width)}
      >
        {row}
      </ScrollView>
      {ghost ? (
        <Animated.View
          style={{
            position: "absolute",
            left: ghost.x,
            top: ghost.y,
            width: ghost.width,
            transform: offset.getTranslateTransform(),
            pointerEvents: "none",
          }}
        >
          <Card theme={theme} task={ghost.task} compact={compact} selected onPress={() => {}} />
        </Animated.View>
      ) : null}
    </View>
  );
}

/** Lets its child be dragged; a press without movement still reaches the child. */
function Draggable(props: {
  enabled: boolean;
  /** Follows the drag, for the floating copy. */
  offset: Animated.ValueXY;
  onStart(card: View | null): void;
  onEnd(x: number): void;
  children: React.ReactNode;
}) {
  const card = useRef<View>(null);
  const latest = useRef(props);
  latest.current = props;
  const [active, setActive] = useState(false);
  const responder = useRef(
    (() => {
      const moved = (_: unknown, g: { dx: number; dy: number }) =>
        latest.current.enabled && Math.abs(g.dx) + Math.abs(g.dy) > 8;
      const finish = (x: number | null) => {
        setActive(false);
        latest.current.onEnd(x ?? -1);
      };
      return PanResponder.create({
        onMoveShouldSetPanResponder: moved,
        onMoveShouldSetPanResponderCapture: moved,
        onPanResponderGrant: () => {
          setActive(true);
          latest.current.onStart(card.current);
        },
        onPanResponderMove: (_, g) => latest.current.offset.setValue({ x: g.dx, y: g.dy }),
        onPanResponderRelease: (_, g) => finish(g.moveX),
        onPanResponderTerminate: () => finish(null),
        onPanResponderTerminationRequest: () => false,
      });
    })(),
  ).current;
  return (
    <View ref={card} collapsable={false} {...responder.panHandlers} style={{ opacity: active ? 0.35 : 1 }}>
      {props.children}
    </View>
  );
}

/** The list's closed groups, remembered while the app is open. */
let closedGroups: Status[] = [];

/** Every task grouped by status, including done and cancelled. A press on a group's title closes or opens it. */
export function TaskList(props: Props) {
  const { theme, tasks, filters } = props;
  const [allDone, setAllDone] = useState(false);
  const [closed, setClosed] = useState(closedGroups);
  const toggle = (status: Status) => {
    // From the shared choice: another list on screen may have changed it since this one read it.
    const others = closedGroups.filter((s) => s !== status);
    closedGroups = closed.includes(status) ? others : [...others, status];
    setClosed(closedGroups);
  };
  const order: Status[] = ["in_review", "in_progress", "todo", "backlog", "done", "cancelled"];
  return (
    <View style={{ gap: 16 }}>
      {order.map((status) => {
        const group = arrange(tasks, status, filters);
        if (!group.length) return null;
        if (status === "cancelled" && !props.cancelled) return null;
        const open = !closed.includes(status);
        // A closed group hides its cards' highlights, so its title carries the most urgent one.
        const urgent = open ? null : mostUrgentColors(theme, group);
        const waiting = urgent ? group.filter((t) => t.attention).length : 0;
        const title = (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${STATUS[status].label}, ${group.length}${waiting ? `, ${waiting} waiting for you` : ""}`}
            accessibilityState={{ expanded: open }}
            onPress={() => toggle(status)}
            hitSlop={6}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <ColumnTitle theme={theme} status={status} count={group.length} sort={filters.sort} />
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
            {urgent ? <Icon name="TriangleAlert" size={14} color={urgent.mark} /> : null}
          </Pressable>
        );
        if (!open) return <View key={status}>{title}</View>;
        return (
          <View key={status} style={{ gap: 8 }}>
            {title}
            {(status === "done" && !allDone ? group.filter((t) => recentlyDone(t)) : group).map((task) => (
              <Card
                key={task.id}
                theme={theme}
                task={task}
                compact={props.compact}
                selected={props.selected === task.id}
                onPress={() => props.onOpen(task.id)}
              />
            ))}
            {status === "done" && !allDone && !group.every((t) => recentlyDone(t)) ? (
              <Button theme={theme} label={`Show all ${group.length}`} onPress={() => setAllDone(true)} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
