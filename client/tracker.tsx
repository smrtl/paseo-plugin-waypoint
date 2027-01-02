// The task manager for one or several projects, used by the screen and the workspace tab.
import type { PluginTheme } from "@getpaseo/plugin";
import { useActionHandler, useActionScope } from "@getpaseo/plugin/client";
import { Icon, Shortcut } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { PanResponder, Pressable, Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { wordsOf } from "../shared/core/search";
import { Automation, useEngineStatuses } from "./automation";
import { Backlog } from "./backlog";
import { Board, BOARD_WIDTH, TaskList } from "./board";
import { useAct, useSearch, useTasks, type Act, type Item } from "./data";
import type { Navigation } from "./attention";
import { NONE } from "./choices";
import { useDisplay } from "./display";
import { Detail } from "./detail";
import { recentlyDone } from "./done";
import { activeOf, applyFilters, BACKLOG_SORTS, FilterChips, FilterMenu, filtersFor, SORTS, type Filters } from "./filters";
import { GlobalSettings, ManageProjects } from "./global-settings";
import { Inbox } from "./inbox";
import { FormScroll, useKeyboardOverlap } from "./keyboard";
import { mostUrgentColors, priorityColor } from "./colors";
import { SEARCH_ACTION, SEARCH_SCOPE, SearchBox, SearchWords, useQuery } from "./search";
import { ProjectSettings } from "./settings";
import { Replaced, UndoBar, useUndo } from "./undo";
import { Button, Dropdown, Field, MenuItem, Popover, PRIORITY_ICON, styles, TextButton } from "./ui";
import { onEscape } from "./web";

type Tab = "board" | "backlog" | "inbox";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "board", label: "Board", icon: "SquareKanban" },
  { id: "backlog", label: "Backlog", icon: "CircleDashed" },
  { id: "inbox", label: "Inbox", icon: "Inbox" },
];

/** Below this the view is laid out for a small screen. */
const NARROW = 720;
/**
 * Below these the top bar takes two lines: tabs and controls need more room than a small screen
 * has, and the project drop-down more still. The search box stands in the bar
 * where there is room for it too; elsewhere a button brings it up on a line of its own.
 */
const BAR = { base: 820, project: 110, search: 200 };
/**
 * The task panel takes half of the view, and no less than `start` where there is room, until it is
 * dragged to another width. `rest` is what it leaves of the view at least.
 */
const DRAWER = { min: 340, start: 540, rest: 320 };

/** Remembered while the app is open. */
const session: { /** Null until it is dragged. */ drawer: number | null } = { drawer: null };

/** A page opened from the menu, in place of the tasks. */
type Page = "project" | "projects" | "global";

export function Tracker(props: Omit<Parameters<typeof Tasks>[0], "kept">) {
  const kept = useDisplay();
  // Nothing rather than the defaults, which what is kept would then change under the eyes.
  if (kept.loading) return <View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }} />;
  return <Tasks {...props} kept={kept} />;
}

function Tasks(props: {
  kept: ReturnType<typeof useDisplay>;
  theme: PluginTheme;
  compact: boolean;
  scope: string;
  projects: ProjectRecord[];
  navigation?: Navigation;
  /** A task to show, asked for from outside. A new `at` asks again. */
  request?: { id: string; at?: string };
}) {
  const { theme, projects } = props;
  const { muted, error, text, row } = styles(theme);
  const act = useAct();
  const [tab, setTab] = useState<Tab>("board");
  const [page, setPage] = useState<Page | null>(null);
  // Counts the choices from the menu, so that a page chosen again starts at its beginning.
  const [visit, setVisit] = useState(0);
  const { display, choose } = props.kept;
  const filters = display.views[props.scope] ?? NONE;
  const setFilters = (next: Filters) => choose({ views: { [props.scope]: next } });
  const { board: view, cancelled, project: filterProject } = display;
  const [query, setQuery] = useQuery(props.scope, tab);
  /** The box was brought up with the button or the shortcut, where it does not stand in the bar. */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchAsked, setSearchAsked] = useState(false);
  const [open, setOpen] = useState<{ id: string; edit: boolean } | null>(null);
  /** The new task form, with the project already decided where a lane asked for it. */
  const [creating, setCreating] = useState<{ status: "backlog" | "todo"; project?: string } | null>(null);
  const [width, setWidth] = useState(0);
  const [drawer, setDrawer] = useState(session.drawer);

  const narrow = props.compact || (width > 0 && width < NARROW);
  const scoped = projects.some((p) => p.id === filterProject)
    ? projects.filter((p) => p.id === filterProject)
    : projects;
  const { tasks, loading, error: failed } = useTasks(scoped);
  const undo = useUndo(act, tasks, projects);
  const search = useSearch(scoped, query, tab);
  const words = wordsOf(query);
  const searching = words.length > 0;
  /** Those that match, with where they did. All of them until a search is answered. */
  const matching = (list: Item[]) =>
    search.hits ? list.flatMap((t) => (search.hits!.has(t.id) ? [{ ...t, found: search.hits!.get(t.id) }] : [])) : list;
  const margin = narrow ? 12 : 20;
  // The list takes over as soon as the columns would not fit, as a card cannot be dragged to one out of sight.
  const asList = view === "list" || (view === "auto" && (narrow || (width > 0 && width - 2 * margin < BOARD_WIDTH)));
  // What the current tab has to filter, for the figures in the filter menu.
  // The list also shows the backlog and sub-tasks, which the columns do not.
  const filterable = tasks.filter((t) => {
    if (tab === "backlog") return t.status === "backlog";
    if (!asList && (t.parent || t.status === "backlog")) return false;
    if (t.status === "done") return recentlyDone(t);
    return t.status !== "proposed" && (t.status !== "cancelled" || cancelled);
  });
  /** What a tab is given: those its filters and the search leave, and the same with parents for the columns. */
  const shownIn = (of: Tab) => {
    const filtered = applyFilters(tasks, filtersFor(filters, of));
    const matched = matching(filtered);
    // The columns have no cards for sub-tasks, so a parent stands for one that matches.
    const parents = new Map(
      (searching ? matched : []).flatMap((t) => (t.parent ? [[t.parent, { field: t.key, text: t.found?.text ?? t.title }] as const] : [])),
    );
    const own = new Map(matched.map((t) => [t.id, t]));
    const carded = parents.size
      ? filtered.flatMap((t) => own.get(t.id) ?? (parents.has(t.key) ? [{ ...t, found: parents.get(t.key) }] : []))
      : matched;
    return { matched, carded };
  };
  const shown = shownIn(tab);
  // One lane would say nothing.
  const grouped = display.lanes && scoped.length > 1;
  const visible = tab === "board" && !asList ? shown.carded : shown.matched;
  /** What a tab has to show of the tasks that match, done ones however old. */
  const countIn = (of: Tab) => {
    if (of === "inbox") return matching(tasks).filter((t) => t.attention || t.status === "proposed").length;
    const { matched, carded } = shownIn(of);
    if (of === "backlog") return matched.filter((t) => t.status === "backlog").length;
    return (asList ? matched : carded).filter((t) => t.status !== "proposed" && (t.status !== "cancelled" || cancelled) && (asList || (!t.parent && t.status !== "backlog"))).length;
  };
  const found = search.hits ? countIn(tab) : null;
  const proposals = tasks.filter((t) => t.status === "proposed").length;
  const waiting = tasks.filter((t) => t.attention).length;
  const urgent = mostUrgentColors(theme, tasks);
  const statuses = useEngineStatuses(scoped);
  const onOpen = (id: string) => setOpen({ id, edit: false });
  // A link to another task opens it by its key.
  const shownTask = open && (tasks.find((t) => t.id === open.id || t.key === open.id)?.id ?? open.id);
  // While the panel is open, a press on a row shows that task in it.
  const unfolds = (list: "backlog" | "inbox") => !open && (display[list] === "list" || (display[list] === "auto" && narrow));
  const selected = scoped.length === 1 ? scoped[0] : null;
  const shownPage = page === "project" && !selected ? null : page;
  const openPage = (next: Page) => {
    setOpen(null);
    setPage(next);
    setVisit((n) => n + 1);
  };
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

  // The shortcut works while this view is in front.
  const scope = useActionScope(SEARCH_SCOPE);
  const openSearch = () => {
    setPage(null);
    // A task that fills the view would hide the box.
    if (narrow) setOpen(null);
    setSearchOpen(true);
    setSearchAsked(true);
  };
  useActionHandler(
    SEARCH_ACTION,
    () => {
      // Leaving a settings page, or a task that fills the view, would lose what is typed there.
      if (shownPage || (narrow && open)) return { handled: false };
      openSearch();
    },
    { scope },
  );

  const needed = BAR.base + (projects.length > 1 ? BAR.project : 0);
  const stacked = narrow || (width > 0 && width < needed);
  const inBar = !narrow && (width === 0 || width >= needed + BAR.search);

  const searchBox = shownPage ? (
      // Its room in the bar is kept, so that the controls before it stay where they are.
      inBar ? <View style={{ width: BAR.search + 20 }} /> : null
    ) : inBar || searchOpen || searching ? (
      <SearchBox
        // Each tab has its own text, and the box starts from it.
        key={tab}
        theme={theme}
        value={query}
        placeholder={`Search ${tab}`}
        count={found}
        asked={searchAsked}
        onAnswered={() => setSearchAsked(false)}
        width={inBar ? BAR.search + 20 : undefined}
        onChange={(value) => {
          setQuery(value);
          // Emptying the box must not take it away from under the typing.
          setSearchOpen(true);
        }}
        onClose={() => {
          setQuery("");
          setSearchOpen(false);
        }}
      />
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
        // A name stays on one line, also beside the checkmark.
        fit
        value={scoped === projects ? "all" : filterProject}
        options={[
          { value: "all", label: "All projects" },
          // The key alone stands in the bar; the list says which project it is.
          ...projects.map((p) => ({ value: p.id, label: p.prefix, hint: p.name })),
        ]}
        onChange={(id) => {
          choose({ project: id });
          // There is no one project whose settings could be shown.
          if (id === "all" && page === "project") setPage(null);
        }}
      />
    ) : null;

  // The Inbox has an order of its own and takes no filters. A settings page keeps what its tab has.
  const takesFilters = tab !== "inbox";
  // The hidden ones stay as the last tab had them, so that they take the same room.
  const lastList = useRef<Tab>("board");
  if (takesFilters) lastList.current = tab;
  const list = lastList.current;
  const sorts = list === "backlog" ? BACKLOG_SORTS : SORTS;
  const sort = list === "backlog" && filters.sort === "default" ? "priority" : filters.sort;
  const automation = projects.length ? <Automation theme={theme} projects={scoped} statuses={statuses} compact={narrow} act={act} /> : null;
  const searchButton = inBar ? null : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Search"
      accessibilityState={{ expanded: !!searchBox }}
      onPress={() => {
        if (!searchBox) return openSearch();
        setQuery("");
        setSearchOpen(false);
      }}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 6 }}
    >
      <Icon name="Search" size={16} color={searchBox ? theme.colors.accent : theme.colors.foregroundMuted} />
      {narrow ? null : <Shortcut action={SEARCH_ACTION} />}
    </Pressable>
  );
  const actions = (
    // At the right end of its line, also when it has wrapped onto one of its own.
    <View style={{ flexDirection: "row", alignItems: "center", gap: narrow ? 4 : 8, paddingVertical: 4, marginLeft: "auto" }}>
      {/* On one line, search and automation stand in the middle of the bar instead. */}
      {stacked ? automation : null}
      {/* The Inbox keeps their room, so that nothing moves when going to it and back. */}
      <View
        accessibilityElementsHidden={!takesFilters}
        importantForAccessibility={takesFilters ? "auto" : "no-hide-descendants"}
        // `visibility` exists on web only, where it also takes them out of the tab order.
        style={[{ flexDirection: "row", alignItems: "center", gap: narrow ? 4 : 8 }, takesFilters ? null : ({ opacity: 0, pointerEvents: "none", visibility: "hidden" } as object)]}
      >
        <FilterMenu theme={theme} tasks={tasks} counted={filterable} filters={filters} tab={list} compact={narrow} onChange={setFilters} />
        <Dropdown
          theme={theme}
          label="Sort"
          textStyle={{ color: theme.colors.foregroundMuted }}
          caption={narrow ? "" : "Sort"}
          value={sort}
          options={sorts.map((o) => (narrow ? { ...o, icon: o.value === sort ? "ArrowUpDown" : undefined } : o))}
          onChange={(next) => {
            if (list !== "backlog") return setFilters({ ...filters, sort: next });
            // The backlog's Priority is either of two on the board, which gets back the one it had.
            const had = filters.sort === "default" || filters.sort === "priority" ? filters.sort : filters.priorityAs;
            setFilters({ ...filters, priorityAs: had, sort: next === "priority" ? (had ?? "default") : next });
          }}
        />
      </View>
      {stacked ? searchButton : null}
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
                      choose({ board: next });
                      close();
                    }}
                  />
                ) : (
                  <Choices
                    theme={theme}
                    value={display[tab]}
                    options={[
                      ["auto", "Automatic layout", "MonitorSmartphone"],
                      ["drawer", "Open in drawer", "PanelRight"],
                      ["list", "Unfold in list", "List"],
                    ]}
                    onChoose={(next) => {
                      choose({ [tab]: next });
                      // So that the choice shows: with the panel open, rows never unfold.
                      if (next === "list") setOpen(null);
                      close();
                    }}
                  />
                )}
                {tab === "board" && scoped.length > 1 ? (
                  <MenuItem
                    theme={theme}
                    label="Group by project"
                    icon="Rows3"
                    checked={display.lanes}
                    onPress={() => {
                      choose({ lanes: !display.lanes });
                      close();
                    }}
                  />
                ) : null}
                {tab === "board" && !asList && grouped ? (
                  <>
                    <MenuItem
                      theme={theme}
                      label="Close all"
                      icon="ChevronsDownUp"
                      onPress={() => {
                        choose({ closedLanes: [...new Set([...display.closedLanes, ...scoped.map((p) => p.id)])] });
                        close();
                      }}
                    />
                    <MenuItem
                      theme={theme}
                      label="Open all"
                      icon="ChevronsUpDown"
                      onPress={() => {
                        choose({ closedLanes: display.closedLanes.filter((id) => !scoped.some((p) => p.id === id)) });
                        close();
                      }}
                    />
                  </>
                ) : null}
                {tab === "board" ? (
                  <MenuItem
                    theme={theme}
                    label="Show cancelled"
                    icon="CircleX"
                    checked={cancelled}
                    onPress={() => {
                      choose({ cancelled: !cancelled });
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
      {projects.length ? <Button theme={theme} selected label={narrow ? "New" : "New task"} onPress={() => setCreating({ status: "backlog" })} /> : null}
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
          {tabs}
        </>
      ) : (
        <View style={{ zIndex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14 }}>
          {projectChoice}
          {tabs}
          {/* Takes the room between the tabs and the controls, and centers what is in it. */}
          <View style={{ zIndex: 1, flexGrow: 1, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 }}>
            {inBar ? searchBox : searchButton}
            {automation}
          </View>
          {actions}
        </View>
      )}
      {!inBar && searchBox ? <View style={{ paddingVertical: 8 }}>{searchBox}</View> : null}
    </View>
  );

  // Where else to look, when this tab has no match.
  const elsewhere = found === 0 ? TABS.filter((t) => t.id !== tab).map((t) => ({ ...t, count: countIn(t.id) })).filter((t) => t.count) : [];
  const above = (
    <>
      {creating ? (
        <NewTask
          theme={theme}
          act={act}
          projects={scoped}
          status={creating.status}
          project={creating.project}
          onDone={(id) => {
            setCreating(null);
            if (id) setOpen({ id, edit: true });
          }}
        />
      ) : null}
      {takesFilters ? <FilterChips theme={theme} filters={filters} tab={tab} onChange={setFilters} /> : null}
      {failed ? <Text style={error}>{failed.message}</Text> : null}
      {search.error ? <Text style={error}>{search.error.message}</Text> : null}
      {found === 0 ? (
        <View style={[row, { columnGap: 16, rowGap: 4 }]}>
          <Text style={muted}>
            No match in {TABS.find((t) => t.id === tab)!.label}
          </Text>
          {elsewhere.map((t) => (
            <TextButton
              key={t.id}
              theme={theme}
              muted
              icon={t.icon}
              label={`${t.count} in ${t.label}`}
              onPress={() => {
                // The search goes along.
                setQuery(query, t.id);
                setOpen(null);
                setTab(t.id);
              }}
            />
          ))}
        </View>
      ) : null}
      {loading ? <Text style={muted}>Loading…</Text> : null}
    </>
  );

  // The task panel floats over what is under the bar. The board keeps its width and scrolls
  // beneath it; lists and forms make room, having no other way to be read.
  const floating = !narrow && !!open;
  const onBoard = !shownPage && tab === "board" && !asList;
  // Left out when empty, so that it takes no room.
  const hasAbove = !!(creating || failed || search.error || found === 0 || loading || (takesFilters && activeOf(filtersFor(filters, tab)).length));
  const lanes = grouped
    ? {
        projects: scoped,
        closed: display.closedLanes,
        loading,
        narrowed: !!search.hits || activeOf(filtersFor(filters, "board")).length > 0,
        onToggle: (id: string) =>
          choose({ closedLanes: display.closedLanes.includes(id) ? display.closedLanes.filter((c) => c !== id) : [...display.closedLanes, id] }),
        onNewTodo: (project: string) => setCreating({ status: "todo", project }),
      }
    : undefined;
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
          <Board covered={floating ? drawerWidth - margin : 0} theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} searching={searching} selected={shownTask} move={undo.move} onOpen={onOpen} onNewTodo={() => setCreating({ status: "todo" })} lanes={lanes} />
        </View>
      ) : (
        <FormScroll contentContainerStyle={{ padding: margin, gap: 12 }}>
          {above}
          {tab === "board" ? (
            <TaskList theme={theme} tasks={visible} filters={filters} compact={narrow} cancelled={cancelled} searching={searching} selected={shownTask} move={undo.move} onOpen={onOpen} onNewTodo={() => setCreating({ status: "todo" })} />
          ) : tab === "backlog" ? (
            <Backlog theme={theme} tasks={visible} searching={searching} all={tasks} filters={filters} act={act} move={undo.move} selected={shownTask} unfolds={unfolds("backlog")} compact={narrow} onOpen={onOpen} />
          ) : (
            <Inbox theme={theme} tasks={matching(tasks)} all={tasks} searching={searching} act={act} navigation={props.navigation} selected={shownTask} unfolds={unfolds("inbox")} compact={narrow} onOpen={onOpen} />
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
      move={undo.move}
      navigation={props.navigation}
      onOpen={onOpen}
      onClose={() => setOpen(null)}
      margin={margin}
    />
  );

  return (
    <SearchWords.Provider value={words}>
      <Replaced.Provider value={undo.dismiss}>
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
                        session.drawer = Math.max(DRAWER.min, Math.min(next, width - DRAWER.rest));
                        setDrawer(session.drawer);
                      }}
                    />
                    {detail}
                  </View>
                ) : null}
              </View>
            </>
          )}
          {/* Over what is beside the task panel; a panel that fills the view has it at its foot. */}
          <UndoBar theme={theme} offer={undo.offer} onUndo={undo.undo} onExpire={undo.dismiss} right={floating ? drawerWidth : 0} bottom={keyboard} />
        </View>
      </Replaced.Provider>
    </SearchWords.Provider>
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
  /** Where it goes, if that is not to be asked. */
  project?: string;
  onDone(openId: string | null): void;
}) {
  const { theme, act, projects } = props;
  const { row } = styles(theme);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [status, setStatus] = useState(props.status);
  const [chosen, setProject] = useState("");
  // Only one that is shown: the drop-down can be changed while the form is open.
  const among = (id: string | undefined) => projects.find((p) => p.id === id);
  const fixed = among(props.project);
  const project = (fixed ?? among(chosen) ?? (projects.length === 1 ? projects[0] : undefined))?.id ?? "";
  // Asked again with the form open, as by a lane's +, for another status or project.
  useEffect(() => setStatus(props.status), [props.status, props.project]);

  async function create(thenEdit: boolean) {
    const made = (await act("task.create", { project, title, priority, status })) as { id: string } | undefined;
    if (made) props.onDone(thenEdit ? made.id : null);
  }
  const ready = !!title.trim() && !!project;

  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <Field theme={theme} label="What needs doing?" onChange={setTitle} onSubmit={() => ready && create(false)} />
      <View style={[row, { gap: 16 }]}>
        {fixed ? (
          <Text style={styles(theme).muted}>{fixed.name}</Text>
        ) : projects.length > 1 ? (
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
