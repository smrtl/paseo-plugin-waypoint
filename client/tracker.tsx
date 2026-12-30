// The task manager for one or several projects, used by the screen and the workspace tab.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { PanResponder, Pressable, Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { Automation, useEngineStatuses } from "./automation";
import { Backlog } from "./backlog";
import { Board, TaskList } from "./board";
import { useAct, useTasks, type Act } from "./data";
import type { Navigation } from "./attention";
import { Detail } from "./detail";
import { applyFilters, FilterChips, FilterMenu, SORTS, useFilters } from "./filters";
import { Inbox } from "./inbox";
import { Button, Dropdown, Field, IconButton, MenuItem, Popover, goldText, priorityColor, styles } from "./ui";

type Tab = "board" | "backlog" | "inbox";
type View_ = "auto" | "columns" | "list";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "board", label: "Board", icon: "SquareKanban" },
  { id: "backlog", label: "Backlog", icon: "CircleDashed" },
  { id: "inbox", label: "Inbox", icon: "Inbox" },
];

/** Below this the four columns are too narrow to read, so the list is shown. */
const NARROW = 720;
/** Below this the bar has no room for the words on its controls. */
const ROOMY = 780;
const STACKED = 620;
const DRAWER = { min: 340, start: 440, rest: 320 };

/** Display choices, remembered while the app is open. */
const display: { view: View_; cancelled: boolean; drawer: number } = {
  view: "auto",
  cancelled: false,
  drawer: DRAWER.start,
};

/** A page opened from the menu, in place of the tasks. */
export interface Page {
  label: string;
  icon: string;
  /** Draws the whole page, header included; `close` returns to the tasks. */
  content(close: () => void): React.ReactNode;
  /** Chosen from the menu: the page should start at its beginning. */
  onOpen?(): void;
}

export function Tracker(props: {
  theme: PluginTheme;
  compact: boolean;
  scope: string;
  projects: ProjectRecord[];
  navigation?: Navigation;
  pages: Page[];
}) {
  const { theme, projects } = props;
  const { muted, error, text } = styles(theme);
  const act = useAct();
  const [tab, setTab] = useState<Tab>("board");
  const [page, setPage] = useState<string | null>(null);
  const [filters, setFilters] = useFilters(props.scope);
  const [view, setView] = useState(display.view);
  const [cancelled, setCancelled] = useState(display.cancelled);
  const [searching, setSearching] = useState(!!filters.search);
  const [filterProject, setFilterProject] = useState("all");
  const [open, setOpen] = useState<{ id: string; edit: boolean } | null>(null);
  const [creating, setCreating] = useState<"backlog" | "todo" | null>(null);
  const [width, setWidth] = useState(0);
  const [drawer, setDrawer] = useState(display.drawer);

  const narrow = props.compact || (width > 0 && width < NARROW);
  const scoped = projects.some((p) => p.id === filterProject)
    ? projects.filter((p) => p.id === filterProject)
    : projects;
  const { tasks, loading, error: failed } = useTasks(scoped);
  const visible = applyFilters(tasks, filters);
  const proposals = tasks.filter((t) => t.status === "proposed").length;
  const waiting = tasks.filter((t) => t.attention).length;
  const statuses = useEngineStatuses(scoped);
  const single = scoped.length === 1 ? scoped[0] : null;
  const asList = view === "list" || (view === "auto" && narrow);
  const onOpen = (id: string) => setOpen({ id, edit: false });
  const chooseView = (next: View_) => {
    display.view = next;
    setView(next);
  };
  const search = (value: string) => setFilters({ ...filters, search: value });
  const shownPage = props.pages.find((p) => p.label === page);
  const margin = narrow ? 12 : 20;
  const drawerWidth = Math.min(drawer, Math.max(DRAWER.min, width - DRAWER.rest));
  // The bar stays on one line by dropping words from its controls when the drawer takes room.
  const tight = narrow || (!!open && width - drawerWidth < ROOMY);
  // Too narrow even so: the controls take a line of their own, above the tabs.
  const stacked = narrow || (!!open && width - drawerWidth < STACKED);
  const [resizing, setResizing] = useState(false);

  const searchBox = searching ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexGrow: 1, maxWidth: narrow ? undefined : 260, paddingLeft: 8, paddingRight: 1, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <TextInput
        accessibilityLabel="Search"
        onKeyPress={(e) => {
          if (e.nativeEvent.key !== "Escape") return;
          setSearching(false);
          search("");
        }}
        autoFocus
        placeholder="Search"
        placeholderTextColor={theme.colors.foregroundMuted}
        defaultValue={filters.search}
        onChangeText={search}
        // The box has the border; a focus ring round the input alone would leave the X outside it.
        style={[text, { flex: 1, minWidth: 0, paddingVertical: 4 }, { outlineStyle: "none" } as object]}
      />
      <IconButton
        theme={theme}
        icon="X"
        label="Close search"
        onPress={() => {
          setSearching(false);
          search("");
        }}
      />
    </View>
  ) : null;

  const tabs = (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: tight ? 14 : 20 }}>
      {TABS.map((t) => {
        const selected = tab === t.id && !shownPage;
        const color = selected ? theme.colors.foreground : theme.colors.foregroundMuted;
        return (
          <Pressable
            key={t.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              setTab(t.id);
              setPage(null);
            }}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10, marginBottom: -1, borderBottomWidth: 2, borderColor: selected ? theme.colors.foreground : "transparent" }}
          >
            {tight && !narrow ? null : <Icon name={t.icon} size={14} color={color} />}
            {/* The counts are part of the label's text, so they share its baseline. */}
            <Text style={[text, { color, fontWeight: selected ? "600" : "400" }]}>
              {t.label}
              {t.id === "inbox" && waiting ? (
                <Text style={[muted, { color: goldText(theme), fontWeight: "700" }]}>{`  ${waiting}`}</Text>
              ) : null}
              {t.id === "inbox" && proposals ? <Text style={muted}>{`  ${proposals}`}</Text> : null}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const projectChoice =
    projects.length > 1 ? (
      <Dropdown
        theme={theme}
        label="Project"
        value={scoped === projects ? "all" : filterProject}
        options={[
          { value: "all", label: "All projects" },
          ...projects.map((p) => ({ value: p.id, label: p.name })),
        ]}
        onChange={setFilterProject}
      />
    ) : null;

  const actions = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: tight ? 4 : 8, paddingVertical: 4 }}>
      {projects.length ? <Automation theme={theme} projects={scoped} statuses={statuses} compact={tight} act={act} /> : null}
      <FilterMenu theme={theme} tasks={tasks} filters={filters} compact={tight} onChange={setFilters} />
      <Dropdown
        theme={theme}
        label="Sort"
        textStyle={{ color: theme.colors.foregroundMuted }}
        caption={tight ? "" : "Sort"}
        value={filters.sort}
        options={SORTS.map((o) => (tight ? { ...o, icon: o.value === filters.sort ? "ArrowUpDown" : undefined } : o))}
        onChange={(sort) => setFilters({ ...filters, sort })}
      />
      <IconButton
        theme={theme}
        icon="Search"
        label="Search"
        active={searching}
        onPress={() => {
          if (searching) search("");
          setSearching(!searching);
        }}
      />
      <Popover theme={theme} label="More" triggerStyle={{ padding: 6 }} trigger={<Icon name="Ellipsis" size={16} color={theme.colors.foregroundMuted} />}>
        {(close) => (
          <>
            {(
              [
                ["auto", "Automatic layout", "MonitorSmartphone"],
                ["columns", "Columns", "SquareKanban"],
                ["list", "List", "List"],
              ] as const
            ).map(([value, label, icon]) => (
              <MenuItem
                key={value}
                theme={theme}
                label={label}
                icon={icon}
                checked={view === value}
                onPress={() => {
                  chooseView(value);
                  close();
                }}
              />
            ))}
            <MenuItem
              theme={theme}
              label="Show cancelled"
              icon="CircleX"
              checked={cancelled}
              onPress={() => {
                display.cancelled = !cancelled;
                setCancelled(!cancelled);
                close();
              }}
            />
            {single && statuses[0]?.working.length ? (
              <MenuItem
                theme={theme}
                label="Stop now"
                hint="Pause and cancel the running agents"
                icon="Square"
                color={theme.colors.statusDanger}
                onPress={() => {
                  void act("engine.stop", { project: single.id });
                  close();
                }}
              />
            ) : null}
            <View style={{ height: 1, backgroundColor: theme.colors.border, marginVertical: 4 }} />
            {props.pages.map((p) => (
              <MenuItem
                key={p.label}
                theme={theme}
                label={p.label}
                icon={p.icon}
                onPress={() => {
                  p.onOpen?.();
                  setPage(p.label);
                  close();
                }}
              />
            ))}
          </>
        )}
      </Popover>
      {projects.length ? <Button theme={theme} selected label={tight ? "New" : "New task"} onPress={() => setCreating("backlog")} /> : null}
    </View>
  );

  const bar = (
    <View style={{ zIndex: 10, paddingHorizontal: tight ? 12 : margin, borderBottomWidth: 1, borderColor: theme.colors.border }}>
      {stacked ? (
        <>
          {/* Above the tabs, which the automation panel hangs over. */}
          <View style={{ zIndex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
            {projectChoice ?? <View />}
            {actions}
          </View>
          {searchBox}
          {tabs}
        </>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: tight ? 10 : 20 }}>
          {projectChoice}
          {tabs}
          <View style={{ flexGrow: 1 }} />
          {searchBox}
          {actions}
        </View>
      )}
    </View>
  );

  const above = (
    <>
      {creating ? (
        <NewTask
          theme={theme}
          act={act}
          projects={scoped}
          status={creating}
          onDone={(id) => {
            setCreating(null);
            if (id) setOpen({ id, edit: true });
          }}
        />
      ) : null}
      <FilterChips theme={theme} filters={filters} onChange={setFilters} />
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      {loading ? <Text style={muted}>Loading…</Text> : null}
    </>
  );

  const main = (
    <View style={{ flex: 1, minWidth: 0 }}>
      {bar}
      {shownPage ? (
        <ScrollView key={shownPage.label} style={{ flex: 1 }} contentContainerStyle={{ padding: margin, gap: 16 }}>
          {shownPage.content(() => setPage(null))}
        </ScrollView>
      ) : tab === "board" && !asList ? (
        // Columns fill the height and scroll on their own.
        <View style={{ flex: 1, minHeight: 0, padding: margin, gap: 12 }}>
          {above}
          <Board theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: margin, gap: 12 }}>
          {above}
          {tab === "board" ? (
            <TaskList theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
          ) : tab === "backlog" ? (
            <Backlog theme={theme} tasks={visible} filters={filters} act={act} onOpen={onOpen} />
          ) : (
            <Inbox theme={theme} tasks={visible} act={act} navigation={props.navigation} onOpen={onOpen} />
          )}
        </ScrollView>
      )}
    </View>
  );

  const detail = open && (
    <Detail
      key={open.id}
      theme={theme}
      id={open.id}
      editing={open.edit}
      projects={projects}
      act={act}
      navigation={props.navigation}
      onOpen={onOpen}
      onClose={() => setOpen(null)}
      margin={margin}
    />
  );

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      // Dragging the drawer's edge must not select the text it passes over.
      style={[{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }, resizing ? ({ userSelect: "none" } as object) : null]}
    >
      {narrow && detail ? null : main}
      {!detail ? null : narrow ? (
        detail
      ) : (
        <View style={{ width: drawerWidth, flexDirection: "row" }}>
          <Resizer
            theme={theme}
            width={drawerWidth}
            onDragging={setResizing}
            onResize={(next) => {
              display.drawer = Math.max(DRAWER.min, Math.min(next, width - DRAWER.rest));
              setDrawer(display.drawer);
            }}
          />
          {detail}
        </View>
      )}
    </View>
  );
}

/** The drawer's left edge, which drags to change its width. */
function Resizer(props: {
  theme: PluginTheme;
  width: number;
  onDragging(dragging: boolean): void;
  onResize(width: number): void;
}) {
  const latest = useRef(props);
  latest.current = props;
  const from = useRef(0);
  const [active, setActive] = useState(false);
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        from.current = latest.current.width;
        setActive(true);
        latest.current.onDragging(true);
      },
      onPanResponderMove: (_, g) => latest.current.onResize(from.current - g.dx),
      onPanResponderRelease: () => {
        setActive(false);
        latest.current.onDragging(false);
      },
      onPanResponderTerminate: () => {
        setActive(false);
        latest.current.onDragging(false);
      },
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;
  return (
    <View
      {...responder.panHandlers}
      accessibilityLabel="Drag to resize the task panel"
      // `cursor` exists on web only; native ignores it.
      style={[{ width: 8, alignItems: "center" }, { cursor: "col-resize" } as object]}
    >
      <View style={{ width: active ? 3 : 1, flex: 1, backgroundColor: active ? props.theme.colors.accent : props.theme.colors.border }} />
    </View>
  );
}

function NewTask(props: {
  theme: PluginTheme;
  act: Act;
  projects: ProjectRecord[];
  status: "backlog" | "todo";
  onDone(openId: string | null): void;
}) {
  const { theme, act, projects } = props;
  const { row } = styles(theme);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [status, setStatus] = useState(props.status);
  const [project, setProject] = useState(projects.length === 1 ? projects[0].id : "");

  async function create(thenEdit: boolean) {
    const made = (await act("task.create", { project, title, priority, status })) as { id: string } | undefined;
    if (made) props.onDone(thenEdit ? made.id : null);
  }
  const ready = !!title.trim() && !!project;

  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <Field theme={theme} label="What needs doing?" onChange={setTitle} onSubmit={() => ready && create(false)} />
      <View style={[row, { gap: 16 }]}>
        {projects.length > 1 ? (
          <Dropdown theme={theme} label="Choose a project" value={project} options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={setProject} />
        ) : null}
        <Dropdown<Priority> theme={theme} label="Priority" value={priority} options={PRIORITIES.map((p) => ({ value: p, label: p, icon: "Signal", color: priorityColor(theme, p) }))} onChange={setPriority} />
        <Dropdown<"backlog" | "todo"> theme={theme} label="Status" value={status} options={[{ value: "backlog", label: "Backlog" }, { value: "todo", label: "To Do" }]} onChange={setStatus} />
        <View style={{ flexGrow: 1 }} />
        <Button theme={theme} label="Cancel" onPress={() => props.onDone(null)} />
        <Button theme={theme} label="Create and edit" disabled={!ready} onPress={() => create(true)} />
        <Button theme={theme} selected label="Create" disabled={!ready} onPress={() => create(false)} />
      </View>
    </View>
  );
}
