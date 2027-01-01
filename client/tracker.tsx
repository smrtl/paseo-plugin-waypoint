// The task manager for one or several projects, used by the screen and the workspace tab.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { PanResponder, Pressable, Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { Automation, useEngineStatuses } from "./automation";
import { Backlog } from "./backlog";
import { Board, TaskList } from "./board";
import { useAct, useTasks, type Act } from "./data";
import type { Navigation } from "./attention";
import { Detail } from "./detail";
import { recentlyDone } from "./done";
import { activeOf, applyFilters, FilterChips, FilterMenu, SORTS, useFilters } from "./filters";
import { GlobalSettings, ManageProjects } from "./global-settings";
import { Inbox } from "./inbox";
import { FormScroll, useKeyboardOverlap } from "./keyboard";
import { mostUrgentColors, priorityColor } from "./colors";
import { ProjectSettings } from "./settings";
import { Button, Dropdown, Field, IconButton, MenuItem, Popover, PRIORITY_ICON, styles } from "./ui";
import { onEscape } from "./web";

type Tab = "board" | "backlog" | "inbox";
type View_ = "auto" | "columns" | "list";
/** How the rows of the Backlog and the Inbox show their task: unfolded in place, or in the task panel. */
type Rows = "auto" | "list" | "drawer";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "board", label: "Board", icon: "SquareKanban" },
  { id: "backlog", label: "Backlog", icon: "CircleDashed" },
  { id: "inbox", label: "Inbox", icon: "Inbox" },
];

/** Below this the four columns are too narrow to read, so the list is shown. */
const NARROW = 720;
/**
 * Below these the top bar takes two lines, well before the columns give way: tabs and controls need
 * more room than four columns, and the project drop-down and an open search box more still.
 */
const BAR = { base: 820, project: 110, search: 220 };
/**
 * The task panel takes half of the view, and no less than `start` where there is room, until it is
 * dragged to another width. `rest` is what it leaves of the view at least.
 */
const DRAWER = { min: 340, start: 540, rest: 320 };

/** Display choices, remembered while the app is open. */
const display: { view: View_; backlog: Rows; inbox: Rows; cancelled: boolean; /** Null until it is dragged. */ drawer: number | null; project: string } = {
  view: "auto",
  backlog: "auto",
  inbox: "auto",
  cancelled: false,
  drawer: null,
  project: "all",
};

/** A page opened from the menu, in place of the tasks. */
type Page = "project" | "projects" | "global";

export function Tracker(props: {
  theme: PluginTheme;
  compact: boolean;
  scope: string;
  projects: ProjectRecord[];
  navigation?: Navigation;
  /** A task to show, asked for from outside. A new `at` asks again. */
  request?: { id: string; at?: string };
}) {
  const { theme, projects } = props;
  const { muted, error, text } = styles(theme);
  const act = useAct();
  const [tab, setTab] = useState<Tab>("board");
  const [page, setPage] = useState<Page | null>(null);
  // Counts the choices from the menu, so that a page chosen again starts at its beginning.
  const [visit, setVisit] = useState(0);
  const [filters, setFilters] = useFilters(props.scope);
  const [view, setView] = useState(display.view);
  const [rows, setRows] = useState({ backlog: display.backlog, inbox: display.inbox });
  const [cancelled, setCancelled] = useState(display.cancelled);
  const [searching, setSearching] = useState(!!filters.search);
  const [filterProject, setFilterProject] = useState(display.project);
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
  const asList = view === "list" || (view === "auto" && narrow);
  // What the current tab has to filter, for the figures in the filter menu.
  // The list also shows the backlog and sub-tasks, which the columns do not.
  const filterable = tasks.filter((t) => {
    if (tab === "backlog") return t.status === "backlog";
    if (!asList && (t.parent || t.status === "backlog")) return false;
    if (t.status === "done") return recentlyDone(t);
    return t.status !== "proposed" && (t.status !== "cancelled" || cancelled);
  });
  const proposals = tasks.filter((t) => t.status === "proposed").length;
  const waiting = tasks.filter((t) => t.attention).length;
  const urgent = mostUrgentColors(theme, tasks);
  const statuses = useEngineStatuses(scoped);
  const onOpen = (id: string) => setOpen({ id, edit: false });
  const chooseView = (next: View_) => {
    display.view = next;
    setView(next);
  };
  const chooseRows = (list: "backlog" | "inbox", next: Rows) => {
    display[list] = next;
    setRows((all) => ({ ...all, [list]: next }));
    // So that the choice shows: with the panel open, rows never unfold.
    if (next === "list") setOpen(null);
  };
  // While the panel is open, a press on a row shows that task in it.
  const unfolds = (list: "backlog" | "inbox") => !open && (rows[list] === "list" || (rows[list] === "auto" && narrow));
  const search = (value: string) => setFilters({ ...filters, search: value });
  const selected = scoped.length === 1 ? scoped[0] : null;
  const shownPage = page === "project" && !selected ? null : page;
  const openPage = (next: Page) => {
    setOpen(null);
    setPage(next);
    setVisit((n) => n + 1);
  };
  const margin = narrow ? 12 : 20;
  const drawerWidth = Math.min(drawer ?? Math.max(DRAWER.start, Math.round(width / 2)), Math.max(DRAWER.min, width - DRAWER.rest));
  const [resizing, setResizing] = useState(false);
  const root = useRef<View>(null);
  const keyboard = useKeyboardOverlap(root);
  const requested = props.request?.id;
  const requestedAt = props.request?.at;
  useEffect(() => {
    if (!requested) return;
    setTab("board");
    setPage(null);
    setOpen({ id: requested, edit: false });
  }, [requested, requestedAt]);
  const opened = !!open;
  useEffect(() => (opened ? onEscape(() => root.current, () => setOpen(null)) : undefined), [opened]);

  const stacked =
    narrow || (width > 0 && width < BAR.base + (projects.length > 1 ? BAR.project : 0) + (searching ? BAR.search : 0));

  const searchBox = searching ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexGrow: 1, maxWidth: stacked ? undefined : 260, paddingLeft: 8, paddingRight: 1, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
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
    <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: narrow ? 14 : 20 }}>
      {TABS.map((t) => {
        const selected = tab === t.id && !shownPage;
        const color = selected ? theme.colors.foreground : theme.colors.foregroundMuted;
        return (
          <Pressable
            key={t.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              // A task opened from one list does not follow to another.
              if (t.id !== tab || shownPage) setOpen(null);
              setTab(t.id);
              setPage(null);
            }}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10, marginBottom: -1, borderBottomWidth: 2, borderColor: selected ? theme.colors.foreground : "transparent" }}
          >
            <Icon name={t.icon} size={14} color={color} />
            {/* The counts are part of the label's text, so they share its baseline. */}
            <Text style={[text, { color, fontWeight: selected ? "600" : "400" }]}>
              {t.label}
              {t.id === "inbox" && waiting + proposals ? (
                // One number for all that is in there, highlighted while something in it holds up work.
                <Text style={[muted, urgent ? { color: urgent.text, fontWeight: "700" } : null]}>{`  ${waiting + proposals}`}</Text>
              ) : null}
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
          // The key alone stands in the bar; the list says which project it is.
          ...projects.map((p) => ({ value: p.id, label: p.prefix, hint: p.name })),
        ]}
        onChange={(id) => {
          display.project = id;
          setFilterProject(id);
          // There is no one project whose settings could be shown.
          if (id === "all" && page === "project") setPage(null);
        }}
      />
    ) : null;

  const actions = (
    // At the right end of its line, also when it has wrapped onto one of its own.
    <View style={{ flexDirection: "row", alignItems: "center", gap: narrow ? 4 : 8, paddingVertical: 4, marginLeft: "auto" }}>
      {projects.length ? <Automation theme={theme} projects={scoped} statuses={statuses} compact={narrow} act={act} /> : null}
      <FilterMenu theme={theme} tasks={tasks} counted={filterable} filters={filters} compact={narrow} onChange={setFilters} />
      <Dropdown
        theme={theme}
        label="Sort"
        textStyle={{ color: theme.colors.foregroundMuted }}
        caption={narrow ? "" : "Sort"}
        value={filters.sort}
        options={SORTS.map((o) => (narrow ? { ...o, icon: o.value === filters.sort ? "ArrowUpDown" : undefined } : o))}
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
            {/* First what is about the tab being looked at, which a settings page is not. */}
            {shownPage ? null : (
              <>
                {tab === "board" ? (
                  <Choices
                    theme={theme}
                    value={view}
                    options={[
                      ["auto", "Automatic layout", "MonitorSmartphone"],
                      ["columns", "Columns", "SquareKanban"],
                      ["list", "List", "List"],
                    ]}
                    onChoose={(next) => {
                      chooseView(next);
                      close();
                    }}
                  />
                ) : (
                  <Choices
                    theme={theme}
                    value={rows[tab]}
                    options={[
                      ["auto", "Automatic layout", "MonitorSmartphone"],
                      ["drawer", "Open in drawer", "PanelRight"],
                      ["list", "Unfold in list", "List"],
                    ]}
                    onChoose={(next) => {
                      chooseRows(tab, next);
                      close();
                    }}
                  />
                )}
                {tab === "board" ? (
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
                ) : null}
                <View style={{ height: 1, backgroundColor: theme.colors.border, marginVertical: 4 }} />
              </>
            )}
            {/* With several projects shown there is no one whose settings to open. */}
            <MenuItem
              theme={theme}
              label={selected ? "Project settings" : "Manage projects"}
              icon="Settings"
              onPress={() => {
                openPage(selected ? "project" : "projects");
                close();
              }}
            />
            <MenuItem
              theme={theme}
              label="Global settings"
              icon="SlidersHorizontal"
              onPress={() => {
                openPage("global");
                close();
              }}
            />
          </>
        )}
      </Popover>
      {projects.length ? <Button theme={theme} selected label={narrow ? "New" : "New task"} onPress={() => setCreating("backlog")} /> : null}
    </View>
  );

  const bar = (
    <View style={{ zIndex: 10, paddingHorizontal: margin, borderBottomWidth: 1, borderColor: theme.colors.border }}>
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
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 20 }}>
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

  // The task panel floats over what is under the bar. The board keeps its width and scrolls
  // beneath it; lists and forms make room, having no other way to be read.
  const floating = !narrow && !!open;
  const onBoard = !shownPage && tab === "board" && !asList;
  // Left out when empty, so that it takes no room.
  const hasAbove = !!(creating || failed || loading || activeOf(filters).length);
  const content = (
    <View
      style={{ flex: 1, minHeight: 0, paddingRight: floating && !onBoard ? drawerWidth : 0 }}
      // On the board and the backlog, a press on the background closes the task panel. Whatever
      // can be pressed there keeps its press.
      onStartShouldSetResponder={() => floating && !shownPage && tab !== "inbox"}
      onResponderRelease={() => setOpen(null)}
    >
      {shownPage ? (
        <FormScroll key={`${shownPage}-${visit}`} contentContainerStyle={{ padding: margin, gap: 16 }}>
          {shownPage === "project" && selected ? (
            <ProjectSettings
              key={selected.id}
              theme={theme}
              project={selected}
              onBack={() => setPage(null)}
              onArchived={() => setPage(null)}
            />
          ) : shownPage === "projects" ? (
            <ManageProjects theme={theme} backLabel="Back to tasks" onBack={() => setPage(null)} />
          ) : (
            <GlobalSettings theme={theme} onClose={() => setPage(null)} />
          )}
        </FormScroll>
      ) : tab === "board" && !asList ? (
        // Columns fill the height and scroll on their own.
        <View style={{ flex: 1, minHeight: 0, padding: margin, gap: 12 }}>
          {/* Its own presses end here: a text box would otherwise count as background. */}
          {hasAbove ? (
            <View onStartShouldSetResponder={() => true} style={{ gap: 12, paddingRight: floating ? drawerWidth - margin : 0 }}>
              {above}
            </View>
          ) : null}
          <Board covered={floating ? drawerWidth - margin : 0} theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
        </View>
      ) : (
        <FormScroll contentContainerStyle={{ padding: margin, gap: 12 }}>
          {above}
          {tab === "board" ? (
            <TaskList theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
          ) : tab === "backlog" ? (
            <Backlog theme={theme} tasks={visible} all={tasks} filters={filters} act={act} selected={open?.id ?? null} unfolds={unfolds("backlog")} compact={narrow} onOpen={onOpen} />
          ) : (
            <Inbox theme={theme} tasks={tasks} act={act} navigation={props.navigation} selected={open?.id ?? null} unfolds={unfolds("inbox")} compact={narrow} onOpen={onOpen} />
          )}
        </FormScroll>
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
      ref={root}
      collapsable={false}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      // Dragging the drawer's edge must not select the text it passes over.
      style={[{ flex: 1, backgroundColor: theme.colors.surface0, paddingBottom: keyboard }, resizing ? ({ userSelect: "none" } as object) : null]}
    >
      {narrow && detail ? (
        detail
      ) : (
        <>
          {bar}
          <View style={{ flex: 1, minHeight: 0 }}>
            {content}
            {detail ? (
              <View style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: drawerWidth, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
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
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

/** Menu items of which one is chosen. */
function Choices<V extends string>(props: { theme: PluginTheme; value: V; options: [value: V, label: string, icon: string][]; onChoose(value: V): void }) {
  return props.options.map(([value, label, icon]) => (
    <MenuItem key={value} theme={props.theme} label={label} icon={icon} checked={props.value === value} onPress={() => props.onChoose(value)} />
  ));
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
        <Dropdown<Priority> theme={theme} label="Priority" value={priority} options={PRIORITIES.map((p) => ({ value: p, label: p, icon: PRIORITY_ICON[p], color: priorityColor(theme, p) }))} onChange={setPriority} />
        <Dropdown<"backlog" | "todo"> theme={theme} label="Status" value={status} options={[{ value: "backlog", label: "Backlog" }, { value: "todo", label: "To Do" }]} onChange={setStatus} />
        <View style={{ flexGrow: 1 }} />
        <Button theme={theme} label="Cancel" onPress={() => props.onDone(null)} />
        <Button theme={theme} label="Create and edit" disabled={!ready} onPress={() => create(true)} />
        <Button theme={theme} selected label="Create" disabled={!ready} onPress={() => create(false)} />
      </View>
    </View>
  );
}
