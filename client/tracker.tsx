// The task manager for one or several projects, used by the screen and the workspace tab.
import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { Backlog } from "./backlog";
import { Board, TaskList } from "./board";
import { useAct, useTasks, type Act } from "./data";
import { Detail, type Navigation } from "./detail";
import { EnginePanel } from "./engine";
import { applyFilters, FilterBar, useFilters } from "./filters";
import { Proposals } from "./proposals";
import { Button, Field, styles } from "./ui";

type Tab = "board" | "backlog" | "proposals" | "extra";

export function Tracker(props: {
  theme: PluginTheme;
  compact: boolean;
  scope: string;
  projects: ProjectRecord[];
  navigation?: Navigation;
  /** A last tab owned by the caller: project management, or settings. */
  extra: { label: string; content: React.ReactNode };
}) {
  const { theme, compact, projects } = props;
  const { muted, error, row } = styles(theme);
  const act = useAct();
  const [tab, setTab] = useState<Tab>("board");
  const [filters, setFilters] = useFilters(props.scope);
  const [list, setList] = useState<boolean | null>(null);
  const [filterProject, setFilterProject] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string; edit: boolean } | null>(null);
  const [creating, setCreating] = useState<"backlog" | "todo" | null>(null);

  const scoped = projects.some((p) => p.id === filterProject)
    ? projects.filter((p) => p.id === filterProject)
    : projects;
  const { tasks, loading, error: failed } = useTasks(scoped);
  const visible = applyFilters(tasks, filters);
  const proposals = tasks.filter((t) => t.status === "proposed").length;
  const asList = list ?? compact;
  const onOpen = (id: string) => setOpen({ id, edit: false });

  const labels: Record<Tab, string> = {
    board: "Board",
    backlog: "Backlog",
    proposals: proposals ? `Proposals (${proposals})` : "Proposals",
    extra: props.extra.label,
  };
  const page = { padding: compact ? 16 : 24, gap: 16 };

  const main = (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={page}>
      <View style={row}>
        {(Object.keys(labels) as Tab[]).map((t) => (
          <Button key={t} theme={theme} label={labels[t]} selected={tab === t} onPress={() => setTab(t)} />
        ))}
        <View style={{ flexGrow: 1 }} />
        {projects.length ? <Button theme={theme} label="New task" onPress={() => setCreating("backlog")} /> : null}
      </View>
      {tab === "extra" ? (
        props.extra.content
      ) : (
        <>
          {projects.length > 1 ? (
            <View style={row}>
              <Button theme={theme} label="All projects" selected={scoped === projects} onPress={() => setFilterProject(null)} />
              {projects.map((p) => (
                <Button key={p.id} theme={theme} label={`${p.prefix} · ${p.name}`} selected={filterProject === p.id} onPress={() => setFilterProject(p.id)} />
              ))}
            </View>
          ) : null}
          {scoped.map((p) => (
            <EnginePanel key={p.id} theme={theme} project={p} act={act} />
          ))}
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
          <FilterBar theme={theme} tasks={tasks} filters={filters} onChange={setFilters} />
          {failed ? <Text style={error}>{failed.message}</Text> : null}
          {loading ? <Text style={muted}>Loading…</Text> : null}
          {tab === "board" ? (
            <>
              <View style={row}>
                <Button theme={theme} label="Columns" selected={!asList} onPress={() => setList(false)} />
                <Button theme={theme} label="List" selected={asList} onPress={() => setList(true)} />
              </View>
              {asList ? (
                <TaskList theme={theme} tasks={visible} filters={filters} compact={compact} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
              ) : (
                <Board theme={theme} tasks={visible} filters={filters} compact={compact} selected={open?.id ?? null} act={act} onOpen={onOpen} onNewTodo={() => setCreating("todo")} />
              )}
            </>
          ) : tab === "backlog" ? (
            <Backlog theme={theme} tasks={visible} filters={filters} act={act} onOpen={onOpen} />
          ) : (
            <Proposals theme={theme} tasks={visible} act={act} onOpen={onOpen} />
          )}
        </>
      )}
    </ScrollView>
  );

  const detail = open && (
    <ScrollView
      style={
        compact
          ? { flex: 1 }
          : { flexGrow: 0, flexBasis: 420, borderLeftWidth: 1, borderColor: theme.colors.border }
      }
      contentContainerStyle={page}
    >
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
      />
    </ScrollView>
  );

  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
      {compact && detail ? null : main}
      {detail}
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
    <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}>
      <Field theme={theme} label="What needs doing?" onChange={setTitle} onSubmit={() => ready && create(false)} />
      {projects.length > 1 ? (
        <View style={row}>
          {projects.map((p) => (
            <Button key={p.id} theme={theme} label={p.name} selected={project === p.id} onPress={() => setProject(p.id)} />
          ))}
        </View>
      ) : null}
      <View style={row}>
        {PRIORITIES.map((p) => (
          <Button key={p} theme={theme} label={p} selected={p === priority} onPress={() => setPriority(p)} />
        ))}
      </View>
      <View style={row}>
        <Button theme={theme} label="Backlog" selected={status === "backlog"} onPress={() => setStatus("backlog")} />
        <Button theme={theme} label="To Do" selected={status === "todo"} onPress={() => setStatus("todo")} />
      </View>
      <View style={row}>
        <Button theme={theme} selected label="Create" disabled={!ready} onPress={() => create(false)} />
        <Button theme={theme} label="Create and edit" disabled={!ready} onPress={() => create(true)} />
        <Button theme={theme} label="Cancel" onPress={() => props.onDone(null)} />
      </View>
    </View>
  );
}
