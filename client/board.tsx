// Four columns with drag and drop (spec 11.2), and the grouped list used on narrow screens.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Animated, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import type { Status } from "../shared/core/model";
import { Card } from "./card";
import type { Act, Item } from "./data";
import { compare, type Filters } from "./filters";
import { Button, shade, STATUS, statusColor, styles } from "./ui";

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
}

const COLUMNS: Status[] = ["todo", "in_progress", "in_review", "done"];
const GAP = 12;
const WEEK = 7 * 24 * 60 * 60 * 1000;

/** Tasks needing input first, longest waiting on top; the rest in the chosen order. */
function arrange(tasks: Item[], status: Status, filters: Filters): Item[] {
  const order = compare(filters.sort);
  return tasks
    .filter((t) => t.status === status)
    .sort((a, b) => {
      if (a.attention && b.attention) return a.attention.since.localeCompare(b.attention.since);
      return Number(!!b.attention) - Number(!!a.attention) || order(a, b);
    });
}

function ColumnTitle({ theme, status, count }: { theme: PluginTheme; status: Status; count: number }) {
  const { text, muted } = styles(theme);
  const color = statusColor(theme, status);
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <View style={{ flexDirection: "row", gap: 6, alignItems: "center", paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, borderWidth: 1, ...shade(theme, color, "strong") }}>
        <Icon name={STATUS[status].icon} size={14} color={color} />
        <Text style={[text, { fontWeight: "600" }]}>{STATUS[status].label}</Text>
      </View>
      <Text style={muted}>{count}</Text>
    </View>
  );
}

export function Board(props: Props) {
  const { theme, tasks, filters, compact, act } = props;
  const { muted } = styles(theme);
  const toast = useToast();
  const columns = useRef(new Map<Status, View>());
  const [dragging, setDragging] = useState<Status | null>(null);
  const [available, setAvailable] = useState(0);
  const [allDone, setAllDone] = useState(false);
  const [confirm, setConfirm] = useState<{ task: Item; to: Status } | null>(null);
  const shown: Status[] =
    props.cancelled || filters.chosen.status.includes("cancelled") ? [...COLUMNS, "cancelled"] : COLUMNS;
  // Columns share the width equally, whatever their cards say, and scroll at their narrowest.
  const width = compact ? 260 : Math.max(190, Math.floor((available - GAP * (shown.length - 1)) / shown.length));
  const move = (task: Item, to: Status) => act("task.set_status", { key: task.id, status: to });

  // Measured as the drag starts, before anything can move the columns.
  const bounds = useRef<[Status, number, number][]>([]);
  const droppedAt = useRef(0);

  function start(status: Status) {
    setDragging(status);
    bounds.current = [];
    for (const [to, column] of columns.current) {
      column.measureInWindow((left, _, width) => bounds.current.push([to, left, left + width]));
    }
  }

  function drop(task: Item, x: number) {
    // The release also reads as a press on the card; see `open`.
    droppedAt.current = Date.now();
    setDragging(null);
    const to = bounds.current.find(([, left, right]) => x >= left && x <= right)?.[0];
    if (!to || to === task.status) return;
    const why = task.blocked[to];
    if (why) toast.show(why);
    else if (task.agent && to !== "done") setConfirm({ task, to });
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
      cards = cards.filter((t) => Date.now() - Date.parse(t.updatedAt) < WEEK);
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
          gap: 8,
          padding: 8,
          borderRadius: 10,
          backgroundColor: shade(theme, statusColor(theme, status), "faint").backgroundColor,
          zIndex: dragging === status ? 10 : 0,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <ColumnTitle theme={theme} status={status} count={total} />
          {status === "todo" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="New task in To Do" onPress={props.onNewTodo}>
              <Icon name="Plus" size={16} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        {cards.map((task) => (
          <Draggable
            key={task.id}
            enabled={!compact}
            onStart={() => start(status)}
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
      </View>
    );
  };

  const row = <View style={{ flexDirection: "row", gap: GAP, alignItems: "flex-start" }}>{shown.map(column)}</View>;
  return (
    // Dragging a card must not select text.
    <View style={[{ gap: 8 }, { userSelect: "none" } as object]}>
      {confirm ? (
        <View style={styles(theme).row}>
          <Text style={styles(theme).text}>
            Moving {confirm.task.key} stops its agent.
          </Text>
          <Button
            theme={theme}
            danger
            label="Move"
            onPress={() => {
              void move(confirm.task, confirm.to);
              setConfirm(null);
            }}
          />
          <Button theme={theme} label="Keep" onPress={() => setConfirm(null)} />
        </View>
      ) : null}
      <ScrollView
        horizontal
        onLayout={(e) => setAvailable(e.nativeEvent.layout.width)}
        style={{ overflow: dragging ? "visible" : undefined }}
      >
        {row}
      </ScrollView>
    </View>
  );
}

/** Lets its child be dragged; a press without movement still reaches the child. */
function Draggable(props: {
  enabled: boolean;
  onStart(): void;
  onEnd(x: number): void;
  children: React.ReactNode;
}) {
  const offset = useRef(new Animated.ValueXY()).current;
  const latest = useRef(props);
  latest.current = props;
  const [active, setActive] = useState(false);
  const responder = useRef(
    (() => {
      const moved = (_: unknown, g: { dx: number; dy: number }) =>
        latest.current.enabled && Math.abs(g.dx) + Math.abs(g.dy) > 8;
      const finish = (x: number | null) => {
        setActive(false);
        offset.setValue({ x: 0, y: 0 });
        latest.current.onEnd(x ?? -1);
      };
      return PanResponder.create({
        onMoveShouldSetPanResponder: moved,
        onMoveShouldSetPanResponderCapture: moved,
        onPanResponderGrant: () => {
          setActive(true);
          latest.current.onStart();
        },
        onPanResponderMove: (_, g) => offset.setValue({ x: g.dx, y: g.dy }),
        onPanResponderRelease: (_, g) => finish(g.moveX),
        onPanResponderTerminate: () => finish(null),
        onPanResponderTerminationRequest: () => false,
      });
    })(),
  ).current;
  return (
    <Animated.View
      {...responder.panHandlers}
      style={{ transform: offset.getTranslateTransform(), zIndex: active ? 10 : 0, opacity: active ? 0.85 : 1 }}
    >
      {props.children}
    </Animated.View>
  );
}

/** Every task grouped by status, including done and cancelled. */
export function TaskList(props: Props) {
  const { theme, tasks, filters } = props;
  const order: Status[] = ["in_review", "in_progress", "todo", "backlog", "done", "cancelled"];
  return (
    <View style={{ gap: 16 }}>
      {order.map((status) => {
        const group = arrange(tasks, status, filters);
        if (!group.length) return null;
        if (status === "cancelled" && !props.cancelled && !filters.chosen.status.includes("cancelled")) return null;
        return (
          <View key={status} style={{ gap: 8 }}>
            <ColumnTitle theme={theme} status={status} count={group.length} />
            {group.map((task) => (
              <Card
                key={task.id}
                theme={theme}
                task={task}
                compact={props.compact}
                selected={props.selected === task.id}
                onPress={() => props.onOpen(task.id)}
              />
            ))}
          </View>
        );
      })}
    </View>
  );
}
