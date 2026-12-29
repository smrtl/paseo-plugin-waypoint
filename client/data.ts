// Everything the views read and change. All of it refetches when the daemon reports a change.
import { usePaseo, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectRecord } from "../shared/core/ports";
import { changes, RPC } from "../shared/rpc";
import type { TaskSummary } from "../shared/views";

export type PaseoProject = { id: string; name: string; path: string };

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
  const paseo = useQuery({
    queryKey: ["waypoint", "paseo"],
    queryFn: () => listPaseo({}) as Promise<PaseoProject[]>,
  });
  return { projects, paseo };
}

/** The tasks of each given project. */
export function useTasks(projects: ProjectRecord[]) {
  const listTasks = useRpc(RPC["task.list"]);
  return useQueries({
    queries: projects.map((p) => ({
      queryKey: ["waypoint", "tasks", p.id],
      queryFn: () => listTasks({ project: p.id, all: true }) as Promise<TaskSummary[]>,
    })),
  });
}

export function useAddProject(onAdded?: () => void) {
  const paseo = usePaseo();
  const createProject = useRpc(RPC["project.create"]);
  const refresh = useRefresh();
  return useMutation({
    /** Takes a project Paseo knows, or a folder, which is added to Paseo first. */
    mutationFn: async (input: { project: PaseoProject } | { folder: string; prefix: string }) => {
      if ("project" in input) {
        const { id, name } = input.project;
        return createProject({ paseoProjectId: id, name, prefix: suggestPrefix(name) });
      }
      const added = await paseo.projects.add(input.folder.trim());
      const name = added.projectCustomName ?? added.projectDisplayName;
      return createProject({
        paseoProjectId: added.projectId,
        name,
        prefix: input.prefix.trim() || suggestPrefix(name),
      });
    },
    onSuccess: () => {
      void refresh();
      onAdded?.();
    },
  });
}

/** Initials for a name of several words, otherwise its first letters. */
export function suggestPrefix(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter((w) => /^[A-Za-z]/.test(w));
  const prefix = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "PRJ").slice(0, 3);
  return prefix.slice(0, 5).toUpperCase();
}
