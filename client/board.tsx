// Four columns with drag and drop, in a lane for each project if asked for (spec 11.2), and the
// grouped list used on narrow screens.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView as ColumnScroll, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import type { Status } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { wanted } from "./attention";
import { Card, TaskRow } from "./card";
import type { Item } from "./data";
import { recentlyDone } from "./done";
import { EntryGroup } from "./entry";
import { compare, type Filters, type Sort } from "./filters";
import { cellAt, EVERYWHERE, lanesOf, mostUrgent, visibleBand, type Box, type Lane } from "./lanes";
import { confirmation, dropZone, type DropZone } from "./moves";
import { attentionColors, mostUrgentColors, needsInput, shade, statusColor } from "./colors";
import type { Move } from "./undo";
import { Button, Confirm, GroupTitle, STATUS, styles, TextButton } from "./ui";
import { pinned, scrollBarWidth } from "./web";

interface Props {
  theme: PluginTheme;
  tasks: Item[];
  filters: Filters;
  compact: boolean;
  cancelled: boolean;
  /** Matches among the done tasks show however old they are. */
  searching: boolean;
  selected: string | null;
  move: Move;
  onOpen(id: string): void;
  onNewTodo(): void;
  /** How much of the board's right side lies under the task panel. */
  covered?: number;
}

/** The lanes of a board that has them. */
export interface Lanes {
  /** In the order of their lanes. */
  projects: ProjectRecord[];
  closed: string[];
  /** Whether filters or a search leave tasks out. */
  narrowed: boolean;
  /** Some tasks are still to come. */
  loading: boolean;
  onToggle(project: string): void;
  onNewTodo(project: string): void;
}

const COLUMNS: Status[] = ["todo", "in_progress", "in_review", "done"];
/** Room for the bottom row of a card with sub-task progress, an agent and the marks of a pull request. */
const NARROWEST = 264;
const GAP = 12;
/** A cell of a lane is no lower than this, so that a drop zone has room for its words. */
const LOWEST = 112;
/** What the four columns take at their narrowest. */
export const BOARD_WIDTH = COLUMNS.length * NARROWEST + (COLUMNS.length - 1) * GAP;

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

/**
 * Lies over a column while a card is dragged, saying what a drop there would do. A refused column
 * is faded and red, one with a move that is asked about is in the warning color. The words
 * stand `low` or high, clear of the height the card is being carried at, and within the `band` of
 * the column that is in view, where not all of it is.
 */
function Zone(props: { theme: PluginTheme; status: Status; zone: DropZone; over: boolean; low: boolean; band?: { top: number; height: number } }) {
  const { theme, status, zone, over, low } = props;
  const { text, muted } = styles(theme);
  const { kind } = zone;
  const color =
    kind === "blocked" ? theme.colors.statusDanger : kind === "effects" ? needsInput(theme).mark : theme.colors.accent;
  const icon = kind === "blocked" ? "Ban" : kind === "effects" ? "TriangleAlert" : STATUS[status].icon;
  const title = kind === "blocked" ? "Not allowed" : `${over ? "Release to move" : "Move"} to ${STATUS[status].label}`;
  const fill = { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0, borderRadius: 10 };
  const band = props.band;
  // Scrolled all but out of view, there is nothing to say it in.
  const worded = !band || band.height >= 40;
  // Closer together where there is little height, and in a short lane without the icon.
  const tight = !!band && band.height < 160;
  const short = !!band && band.height < 140;
  return (
    <View style={[fill, { pointerEvents: "none" }]}>
      {/* Pushes the cards back, so that the words can be read over them. */}
      <View style={[fill, { backgroundColor: theme.colors.surface0, opacity: 0.94 }]} />
      {/* A refused column takes no more color under the pointer. */}
      <View style={[fill, shade(theme, color, over && kind !== "blocked" ? "card" : "faint"), { borderWidth: 0 }]} />
      <View
        style={[
          fill,
          {
            borderWidth: 2,
            borderStyle: over && kind !== "blocked" ? "solid" : "dashed",
            borderColor: color,
            opacity: over ? 1 : 0.6,
          },
        ]}
      />
      {worded ? (
        <View
          style={[
            band ? { position: "absolute", left: 0, right: 0, top: band.top, height: band.height } : fill,
            { alignItems: "center", gap: tight ? 4 : 8, padding: tight ? 8 : 12, opacity: over ? 1 : 0.6 },
          ]}
        >
          <View style={{ flex: low ? 2 : 1 }} />
          {short ? null : <Icon name={icon} size={24} color={color} />}
          <Text style={[text, { fontWeight: "600", textAlign: "center" }]}>{title}</Text>
          {zone.lines.map((line) => (
            <Text key={line} style={[muted, { color: theme.colors.foreground, textAlign: "center" }]}>
              {line}
            </Text>
          ))}
          <View style={{ flex: low ? 1 : 2 }} />
        </View>
      ) : null}
    </View>
  );
}

export function Board(props: Props & { lanes?: Lanes }) {
  const { theme, tasks, filters, compact, lanes } = props;
  const { muted, text } = styles(theme);
  const toast = useToast();
  // What a card can be dropped on, by lane and column. The board without lanes has one, named "".
  const cells = useRef(new Map<string, View>());
  const [available, setAvailable] = useState(0);
  /** Lanes whose done tasks show however old they are. */
  const [allDone, setAllDone] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ task: Item; to: Status } | null>(null);
  const shown: Status[] = props.cancelled ? [...COLUMNS, "cancelled"] : COLUMNS;
  // Columns share the width equally, whatever their cards say, and scroll at their narrowest.
  const [scrollBar, setScrollBar] = useState(0);
  const room = available - (lanes ? scrollBar : 0);
  const width = compact ? NARROWEST : Math.max(NARROWEST, Math.floor((room - GAP * (shown.length - 1)) / shown.length));
  const across = shown.length * (width + GAP) - GAP;
  // The panel lies over the board, which keeps its width and scrolls to show what is underneath.
  const covered = props.covered ?? 0;
  const scroller = useRef<ScrollView>(null);
  const scrolled = useRef({ x: 0, y: 0 });
  /** How far the board is scrolled sideways, for lane names where they cannot be pinned. */
  const sideways = useRef(new Animated.Value(0)).current;
  const opened = tasks.find((t) => t.id === props.selected);
  // A sub-task has no card of its own; its parent's stands for it.
  const card = opened?.parent ? tasks.find((t) => t.key === opened.parent) : opened;
  const at = useRef(-1);
  at.current = card ? shown.indexOf(card.status) : -1;
  const visible = room - covered;
  useEffect(() => {
    // Once the room to scroll into has been laid out.
    const frame = requestAnimationFrame(() => {
      const { x, y } = scrolled.current;
      // Where another scroller goes down, this one has nowhere to.
      const down = pinned ? y : 0;
      if (!covered) {
        const most = across - room;
        if (x > Math.max(0, most)) scroller.current?.scrollTo({ x: Math.max(0, most), y: down });
        return;
      }
      if (at.current < 0) return;
      const left = at.current * (width + GAP);
      // Far enough to clear the panel, without pushing the column's own left side out of view.
      const to = Math.min(left, Math.max(x, left + width + GAP - visible));
      if (to !== x) scroller.current?.scrollTo({ x: to, y: down });
    });
    return () => cancelAnimationFrame(frame);
    // Only for a task that was just opened: it must not scroll again as tasks change.
  }, [props.selected, !!covered, available]);
  useEffect(() => {
    // Once the lanes are laid out, which may bring a scroll bar.
    const frame = requestAnimationFrame(() => setScrollBar(scrollBarWidth(scroller.current)));
    return () => cancelAnimationFrame(frame);
  });
  // Without lanes nothing goes down, and lanes shown again start at the top.
  useEffect(() => {
    if (!lanes) scrolled.current.y = 0;
  }, [!!lanes]);
  const asked = confirm ? confirmation(confirm.task, confirm.to) : null;

  // Measured as the drag starts, before anything can move the columns.
  const bounds = useRef<[Status, Box][]>([]);
  /** What of the cells can be seen: not through the task panel, nor under the column headers. */
  const view = useRef<Box>(EVERYWHERE);
  const from = useRef({ x: 0, y: 0 });
  const headers = useRef<View>(null);
  const droppedAt = useRef(0);
  // A column clips what it scrolls, so the card being dragged is a copy floating over the board.
  const board = useRef<View>(null);
  const offset = useRef(new Animated.ValueXY()).current;
  /** `middle` is where on the window the card was taken up. */
  const [ghost, setGhost] = useState<(Rect & { task: Item; middle: number; high: boolean }) | null>(null);
  const held = useRef(false);
  // The column under the dragged card.
  const [over, setOver] = useState<Status | null>(null);
  // Scrolling with a card held moves what the words of the drop zones go by.
  const [, redraw] = useState(0);
  const moved = () => ({ x: scrolled.current.x - from.current.x, y: scrolled.current.y - from.current.y });
  const columnAt = (x: number, y: number) => cellAt(bounds.current, view.current, x, y, moved());
  // Where the held card was last, for when the board scrolls under a pointer that rests.
  const pointer = useRef({ x: -Infinity, y: -Infinity });
  function follow(x: number, y: number) {
    pointer.current = { x, y };
    setOver(columnAt(x, y) ?? null);
  }
  const dragged = ghost ? (tasks.find((t) => t.id === ghost.task.id) ?? ghost.task) : null;

  /** The lane of the held card. */
  const holding = useRef("");
  /** Takes the place of what was measured before, and says so if it differs. */
  function measureCells(changed?: () => void) {
    const next: [Status, Box][] = [];
    const found = shown.flatMap((to) => {
      const view = cells.current.get(`${holding.current} ${to}`);
      return view ? [[to, view] as const] : [];
    });
    for (const [to, view] of found) {
      view.measureInWindow((left, top, width, height) => {
        // Without lanes the columns take the height there is, and only the side counts.
        next.push([to, lanes ? { left, right: left + width, top, bottom: top + height } : { ...EVERYWHERE, left, right: left + width }]);
        if (next.length < found.length) return;
        // By how far the board was scrolled when these were true.
        const at = { ...scrolled.current };
        const moved = JSON.stringify(next) !== JSON.stringify(bounds.current);
        bounds.current = next;
        from.current = at;
        if (moved) changed?.();
      });
    }
  }
  // Tasks can change while a card is held, which moves the lanes under it.
  useEffect(() => {
    if (held.current && lanes && ghost) measureCells(() => redraw((n) => n + 1));
  }, [tasks.map((t) => `${t.id} ${t.status}`).join()]);

  function start(task: Item, card: View | null) {
    held.current = true;
    offset.setValue({ x: 0, y: 0 });
    pointer.current = { x: -Infinity, y: -Infinity };
    holding.current = lanes ? task.project.id : "";
    bounds.current = [];
    measureCells();
    let below = -Infinity;
    if (lanes) headers.current?.measureInWindow((_, top, __, height) => (below = top + height));
    card?.measureInWindow((x, y, width, height) =>
      board.current?.measureInWindow((left, top, _, boardHeight) => {
        view.current = {
          ...EVERYWHERE,
          left,
          right: covered ? left + visible : Infinity,
          ...(lanes ? { top: below, bottom: top + boardHeight } : null),
        };
        const high = y - top + height / 2 < boardHeight / 2;
        if (held.current) setGhost({ task, x: x - left, y: y - top, width, middle: y + height / 2, high });
      }),
    );
  }

  function drop(task: Item, x: number, y: number) {
    // The release also reads as a press on the card; see `open`.
    droppedAt.current = Date.now();
    held.current = false;
    setGhost(null);
    setOver(null);
    const to = columnAt(x, y);
    if (!to || to === task.status) return;
    const why = task.blocked[to];
    if (why) toast.show(why);
    else if (confirmation(task, to)) setConfirm({ task, to });
    else void props.move([task], to);
  }

  function open(id: string) {
    if (Date.now() - droppedAt.current > 300) props.onOpen(id);
  }

  const cell = (lane: string, status: Status) => (view: View | null) => {
    if (view) cells.current.set(`${lane} ${status}`, view);
    else cells.current.delete(`${lane} ${status}`);
  };
  const tinted = (status: Status) => shade(theme, statusColor(theme, status), "faint").backgroundColor;

  /** A column's cards of one lane, or of the whole board. Done ones only the recent, until asked for. */
  const cardsOf = (lane: string, tasks: Item[], status: Status) => {
    // Sub-tasks are steps inside their parent's card.
    let cards = arrange(tasks, status, filters).filter((t) => !t.parent);
    const total = cards.length;
    if (status === "done" && !allDone.includes(lane) && !props.searching) {
      cards = cards.filter((t) => recentlyDone(t));
    }
    const list = (
      <>
        {cards.map((task) => (
          <Draggable
            key={task.id}
            enabled={!compact}
            offset={offset}
            onStart={(card) => start(task, card)}
            onMove={follow}
            onEnd={(x, y) => drop(task, x, y)}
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
          <Button theme={theme} label={`Show all ${total}`} onPress={() => setAllDone((lanes) => [...lanes, lane])} />
        ) : null}
      </>
    );
    return { total, list };
  };

  const zone = (status: Status, lane: string) => {
    if (!dragged || dragged.status === status) return null;
    const box = lane ? bounds.current.find(([to]) => to === status)?.[1] : undefined;
    const band = box && visibleBand(box, view.current, moved().y);
    // The words go to the half of what is seen that the card is not in.
    const low = band ? ghost!.middle + moved().y < box!.top + band.top + band.height / 2 : ghost!.high;
    return (
      <Zone
        theme={theme}
        status={status}
        zone={dropZone(dragged, status, dragged.project.automation === "running")}
        over={over === status}
        low={low}
        band={band}
      />
    );
  };

  const newTodo = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6}>
      <Icon name="Plus" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );

  const column = (status: Status) => {
    const { total, list } = cardsOf("", tasks, status);
    return (
      <View
        key={status}
        ref={cell("", status)}
        collapsable={false}
        style={{ width, minHeight: 0, borderRadius: 10, backgroundColor: tinted(status) }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", padding: 8 }}>
          <ColumnTitle theme={theme} status={status} count={total} sort={filters.sort} />
          {status === "todo" ? newTodo("New task in To Do", props.onNewTodo) : null}
        </View>
        {/* The padding is inside, to leave room for the glow of a card. */}
        <ColumnScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingBottom: 8 }}>
          {list}
          {!total ? <Text style={muted}>Nothing here</Text> : null}
        </ColumnScroll>
        {zone(status, "")}
      </View>
    );
  };

  const laneRows = lanes
    ? lanesOf(lanes.projects.map((p) => p.id), tasks, (t) => t.project.id, shown, lanes.narrowed)
    : [];

  const lane = ({ id, cards }: Lane<Item>) => {
    const project = lanes!.projects.find((p) => p.id === id)!;
    const open = !lanes!.closed.includes(id);
    // A closed lane hides the highlights of its cards, so its header carries the most urgent one.
    const urgent = open ? null : mostUrgent(cards);
    const waiting = urgent ? wanted({ ...urgent, attention: urgent.attention! }) : null;
    const counts = open ? [] : shown.map((status) => ({ status, count: cards.filter((t) => t.status === status).length }));
    const said = [
      `${project.name}, ${cards.length} card${cards.length === 1 ? "" : "s"}`,
      ...counts.map(({ status, count }) => `${count} ${STATUS[status].label}`),
      waiting?.label,
    ];
    return (
      // The others step back while a card of one lane is held.
      <View key={id} style={{ gap: 4, opacity: dragged && dragged.project.id !== id ? 0.35 : 1 }}>
        <Animated.View style={[{ alignSelf: "flex-start" }, pinned ? pinned.left : { transform: [{ translateX: sideways }] }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={said.filter(Boolean).join(", ")}
            accessibilityState={{ expanded: open }}
            aria-expanded={open}
            onPress={() => lanes!.onToggle(id)}
            style={{ minHeight: 28, flexDirection: "row", alignItems: "center", gap: 8, maxWidth: visible || undefined }}
          >
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
            <Text numberOfLines={1} style={[text, { fontWeight: "600", flexShrink: 1 }]}>
              {project.name}
            </Text>
            <Text style={muted}>{project.prefix}</Text>
            <Text style={muted}>{cards.length}</Text>
            {counts.map(({ status, count }) => (
              <View key={status} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 4 }}>
                <Icon name={STATUS[status].icon} size={13} color={statusColor(theme, status)} />
                <Text style={muted}>{count}</Text>
              </View>
            ))}
            {waiting ? <Icon name={waiting.icon} size={14} color={attentionColors(theme, urgent!.attention!).mark} /> : null}
          </Pressable>
        </Animated.View>
        {open ? (
          <View style={{ flexDirection: "row", gap: GAP, alignItems: "stretch" }}>
            {shown.map((status) => (
              <View
                key={status}
                ref={cell(id, status)}
                collapsable={false}
                style={{ width, minHeight: LOWEST, borderRadius: 10, padding: 8, gap: 8, backgroundColor: tinted(status) }}
              >
                {cardsOf(id, cards, status).list}
                {status === "todo" ? (
                  <View style={{ alignItems: "center" }}>{newTodo(`New task in To Do of ${project.name}`, () => lanes!.onNewTodo(id))}</View>
                ) : null}
                {dragged?.project.id === id ? zone(status, id) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  const swimlanes = () => {
    // Where the sideways scroller cannot scroll down too, another inside it does.
    const Body = pinned ? View : ColumnScroll;
    return (
      <View style={{ width: across, flexGrow: pinned ? 0 : 1 }}>
        <View
          ref={headers}
          collapsable={false}
          style={[{ flexDirection: "row", gap: GAP, paddingBottom: 4, backgroundColor: theme.colors.surface0 }, pinned?.top]}
        >
          {shown.map((status) => (
            <View key={status} style={{ width, borderRadius: 10, padding: 8, backgroundColor: tinted(status) }}>
              <ColumnTitle
                theme={theme}
                status={status}
                count={laneRows.reduce((sum, l) => sum + l.cards.filter((t) => t.status === status).length, 0)}
                sort={filters.sort}
              />
            </View>
          ))}
        </View>
        <Body
          {...(pinned
            ? { style: { gap: 8 } }
            : {
                style: { flex: 1 },
                contentContainerStyle: { gap: 8 },
                onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => scrolledTo({ y: e.nativeEvent.contentOffset.y }),
                scrollEventThrottle: 16,
              })}
        >
          {laneRows.map(lane)}
          {/* A search without a match is said above the board. */}
          {!laneRows.length && !lanes!.loading && !props.searching ? <Text style={muted}>No task matches the filters</Text> : null}
        </Body>
      </View>
    );
  };

  function scrolledTo(to: { x?: number; y?: number }) {
    Object.assign(scrolled.current, to);
    if (to.x !== undefined) sideways.setValue(to.x);
    if (held.current && lanes) {
      setOver(columnAt(pointer.current.x, pointer.current.y) ?? null);
      redraw((n) => n + 1);
    }
  }

  return (
    // Dragging a card must not select text.
    <View ref={board} collapsable={false} style={[{ flex: 1, minHeight: 0, gap: 8 }, { userSelect: "none" } as object]}>
      {confirm && asked ? (
        <Confirm
          theme={theme}
          {...asked}
          title={`Move ${confirm.task.key} to ${STATUS[confirm.to].label}?`}
          action="Move"
          onConfirm={(closePr) => {
            void props.move([confirm.task], confirm.to, closePr);
            setConfirm(null);
          }}
          onKeep={() => setConfirm(null)}
        />
      ) : null}
      <ScrollView
        ref={scroller}
        horizontal
        style={[{ flex: 1 }, lanes ? pinned?.bothWays : null]}
        contentContainerStyle={[
          { flexGrow: 1, paddingRight: covered ? covered + GAP : 0 },
          // As tall as the lanes, so that the headers stay in view all the way down.
          lanes && pinned ? { alignSelf: "flex-start", minHeight: "100%" } : null,
        ]}
        onScroll={(e) => {
          const { x, y } = e.nativeEvent.contentOffset;
          scrolledTo(pinned ? { x, y } : { x });
        }}
        scrollEventThrottle={16}
        onLayout={(e) => setAvailable(e.nativeEvent.layout.width)}
      >
        {lanes ? swimlanes() : <View style={{ flexDirection: "row", gap: GAP, alignItems: "stretch" }}>{shown.map(column)}</View>}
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
            zIndex: 3,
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
  onMove(x: number, y: number): void;
  onEnd(x: number, y: number): void;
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
      const finish = (x: number, y: number) => {
        setActive(false);
        latest.current.onEnd(x, y);
      };
      return PanResponder.create({
        onMoveShouldSetPanResponder: moved,
        onMoveShouldSetPanResponderCapture: moved,
        onPanResponderGrant: () => {
          setActive(true);
          latest.current.onStart(card.current);
        },
        onPanResponderMove: (_, g) => {
          latest.current.offset.setValue({ x: g.dx, y: g.dy });
          latest.current.onMove(g.moveX, g.moveY);
        },
        onPanResponderRelease: (_, g) => finish(g.moveX, g.moveY),
        // Taken away, which is on no column.
        onPanResponderTerminate: () => finish(-Infinity, -Infinity),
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
    <View style={{ gap: 20 }}>
      {order.map((status) => {
        const group = arrange(tasks, status, filters);
        if (!group.length) return null;
        if (status === "cancelled" && !props.cancelled) return null;
        const open = !closed.includes(status);
        // A closed group hides the highlights of its rows, so its title carries the most urgent one.
        const urgent = open ? null : mostUrgentColors(theme, group);
        const waiting = urgent ? group.filter((t) => t.attention).length : 0;
        const title = (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${STATUS[status].label}, ${group.length}${waiting ? `, ${waiting} waiting for you` : ""}`}
            accessibilityState={{ expanded: open }}
            onPress={() => toggle(status)}
            style={{ flexGrow: 1, minHeight: 28, flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <ColumnTitle theme={theme} status={status} count={group.length} sort={filters.sort} />
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
            {urgent ? <Icon name="TriangleAlert" size={14} color={urgent.mark} /> : null}
          </Pressable>
        );
        const rows = status === "done" && !allDone && !props.searching ? group.filter((t) => recentlyDone(t)) : group;
        return (
          <EntryGroup key={status} title={title}>
            {open
              ? rows.map((task) => (
                  <TaskRow key={task.id} theme={theme} task={task} selected={props.selected === task.id} onPress={() => props.onOpen(task.id)} />
                ))
              : null}
            {open && rows.length < group.length ? (
              <View style={{ flexDirection: "row", paddingHorizontal: 9 }}>
                <TextButton theme={theme} muted icon="ChevronsDown" label={`Show all ${group.length}`} onPress={() => setAllDone(true)} />
              </View>
            ) : null}
          </EntryGroup>
        );
      })}
    </View>
  );
}
