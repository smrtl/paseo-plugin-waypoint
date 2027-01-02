// Everything the views read and change. All of it refetches when the daemon reports a change.
import { usePaseo, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { GlobalSettings } from "../shared/core/model";
import type { Preset, ProjectRecord } from "../shared/core/ports";
import type { Found } from "../shared/core/search";
import type { Input, OperationName } from "../shared/operations";
import { changes, RPC } from "../shared/rpc";
import type { SearchHit, TaskDetail, TaskSummary } from "../shared/views";

export type PaseoProject = { id: string; name: string; path: string };
export type Item = TaskSummary & {
  project: ProjectRecord;
  /** While searching, where it matched, if its key and title do not show that. */
  found?: Found | null;
};

export function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["waypoint"] });
}

export function useProjects() {
  const listProjects = useRpc(RPC["project.list"]);
  const listPaseo = useRpc(RPC["project.paseo"]);
  useSubscription(changes, {}, useRefresh());
  const projects = useQuery({
    queryKey: ["waypoint", "projects"],
    queryFn: () => listProjects({}) as Promise<ProjectRecord[]>,
  });
  const archived = useQuery({
    queryKey: ["waypoint", "archived"],
    queryFn: () => listProjects({ archived: true }) as Promise<ProjectRecord[]>,
  });
  const paseo = useQuery({
    queryKey: ["waypoint", "paseo"],
    queryFn: () => listPaseo({}) as Promise<PaseoProject[]>,
  });
  return { projects, archived, paseo };
}

/** The tasks of all given projects. */
export function useTasks(projects: ProjectRecord[]) {
  const listTasks = useRpc(RPC["task.list"]);
  const queries = useQueries({
    queries: projects.map((p) => ({
      queryKey: ["waypoint", "tasks", p.id],
      queryFn: () => listTasks({ project: p.id, all: true }) as Promise<TaskSummary[]>,
    })),
  });
  return {
    tasks: queries.flatMap((q, i) => (q.data ?? []).map((t): Item => ({ ...t, project: projects[i] }))),
    loading: queries.some((q) => q.isPending),
    error: queries.find((q) => q.error)?.error ?? null,
  };
}

/**
 * The tasks of the given projects that match, by ID, or null when nothing is searched for or no answer
 * has come yet. While the next answer is on its way the last one of the same `view` and projects stands.
 */
export function useSearch(projects: ProjectRecord[], query: string, view: string) {
  const searchTasks = useRpc(RPC["task.search"]);
  const wanted = query.trim();
  const of = [view, ...projects.map((p) => p.id)].join(" ");
  const queries = useQueries({
    queries: (wanted ? projects : []).map((p) => ({
      queryKey: ["waypoint", "search", p.id, wanted],
      queryFn: () => searchTasks({ project: p.id, query: wanted }) as Promise<SearchHit[]>,
    })),
  });
  const last = useRef<{ of: string; hits: Map<string, Found | null> } | null>(null);
  const error = queries.find((q) => q.error)?.error ?? null;
  // After a failure nothing is left out, as what an earlier text matched says nothing about this one.
  if (!wanted || error) last.current = null;
  else if (queries.every((q) => q.data)) {
    last.current = { of, hits: new Map(queries.flatMap((q) => q.data!).map((h) => [h.id, h.found])) };
  }
  return {
    hits: last.current?.of === of ? last.current.hits : null,
    error,
  };
}

export function usePresets() {
  const listPresets = useRpc(RPC["preset.list"]);
  return useQuery({
    queryKey: ["waypoint", "presets"],
    queryFn: () => listPresets({}) as Promise<Preset[]>,
  });
}

export function useGlobalSettings() {
  const getSettings = useRpc(RPC["settings.get"]);
  return useQuery({
    queryKey: ["waypoint", "settings"],
    queryFn: () => getSettings({}) as Promise<GlobalSettings>,
  });
}

/** Runs any operation, refreshes, and shows why it failed. */
export function useAct() {
  const calls = {
    "task.create": useRpc(RPC["task.create"]),
    "task.update": useRpc(RPC["task.update"]),
    "task.set_status": useRpc(RPC["task.set_status"]),
    "task.accept": useRpc(RPC["task.accept"]),
    "task.dismiss": useRpc(RPC["task.dismiss"]),
    "task.detach": useRpc(RPC["task.detach"]),
    "task.permission": useRpc(RPC["task.permission"]),
    "task.release": useRpc(RPC["task.release"]),
    "task.run": useRpc(RPC["task.run"]),
    "task.merge": useRpc(RPC["task.merge"]),
    "task.force-done": useRpc(RPC["task.force-done"]),
    "task.comment.add": useRpc(RPC["task.comment.add"]),
    "task.depends.add": useRpc(RPC["task.depends.add"]),
    "task.depends.remove": useRpc(RPC["task.depends.remove"]),
    "task.attention.answer": useRpc(RPC["task.attention.answer"]),
    "task.attention.resolve": useRpc(RPC["task.attention.resolve"]),
    "engine.start": useRpc(RPC["engine.start"]),
    "engine.pause": useRpc(RPC["engine.pause"]),
    "engine.stop": useRpc(RPC["engine.stop"]),
    "preset.create": useRpc(RPC["preset.create"]),
    "preset.update": useRpc(RPC["preset.update"]),
    "preset.delete": useRpc(RPC["preset.delete"]),
    "preset.release": useRpc(RPC["preset.release"]),
  };
  const refresh = useRefresh();
  const toast = useToast();
  return async <N extends keyof typeof calls & OperationName>(
    name: N,
    input: Input<N>,
  ): Promise<unknown | undefined> => {
    try {
      const result = await (calls[name] as (input: unknown) => Promise<unknown>)(input);
      await refresh();
      return result ?? {};
    } catch (error) {
      toast.show(error instanceof Error ? error.message : String(error), { variant: "error" });
      return undefined;
    }
  };
}
export type Act = ReturnType<typeof useAct>;

export function useAddProject(onAdded?: () => void) {
  const paseo = usePaseo();
  const createProject = useRpc(RPC["project.create"]);
  const refresh = useRefresh();
  return useMutation({
    /** Takes a project Paseo knows, or a folder, which is added to Paseo first. */
    mutationFn: async (input: { project: PaseoProject } | { folder: string; prefix: string }) => {
      // Without a prefix the daemon keeps the one a project had, or picks a free one.
      if ("project" in input) {
        const { id, name } = input.project;
        return createProject({ paseoProjectId: id, name });
      }
      const added = await paseo.projects.add(input.folder.trim());
      const name = added.projectCustomName ?? added.projectDisplayName;
      return createProject({
        paseoProjectId: added.projectId,
        name,
        prefix: input.prefix.trim() || undefined,
      });
    },
    onSuccess: () => {
      void refresh();
      onAdded?.();
    },
  });
}

/** Everything about one task. */
export function useTask(id: string) {
  const getTask = useRpc(RPC["task.get"]);
  return useQuery({
    queryKey: ["waypoint", "task", id],
    queryFn: () => getTask({ key: id }) as Promise<TaskDetail>,
  });
}
