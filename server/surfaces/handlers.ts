import { DomainError, fail } from "../../shared/core/change";
import { blocks, waitingOn } from "../../shared/core/dependencies";
import { handRun, type HandRun } from "../../shared/core/engine";
import { answer, detach, flag, forceDone, moveBlocker, retry, sendBackToRework, setStatus } from "../../shared/core/manual";
import { STATUSES, type Actor, type Settings, type Task } from "../../shared/core/model";
import { nextReady } from "../../shared/core/ordering";
import { phase } from "../../shared/core/phase";
import type { ProjectRecord } from "../../shared/core/ports";
import { accept, dismiss, propose, similarTasks } from "../../shared/core/proposals";
import { match, wordsOf } from "../../shared/core/search";
import type { Command, Service } from "../../shared/core/service";
import type { Engine } from "../engine/engine";
import { addComment, createBatch, createTask, updateTask, type BatchItem } from "../../shared/core/tasks";
import { OPERATIONS, type Input, type OperationName, type SurfaceName } from "../../shared/operations";
import type { SessionTask, TaskDetail, TaskHold, TaskSummary } from "../../shared/views";
import type { Host } from "./host";

export interface Caller {
  surface: SurfaceName;
  actor: Actor;
  host: Host;
}

type Handlers = { [N in OperationName]: (input: Input<N>, caller: Caller) => unknown };

/** What the surfaces need from the engine. */
export type EngineControl = Pick<Engine, "start" | "pause" | "stop" | "status" | "activeRole" | "setPullRequest" | "live" | "answerPermission" | "mergeNow" | "heldByMerge" | "refuseOnceSent" | "runNow" | "limits" | "queued" | "release" | "direct" | "awaitingCheck" | "awaitingApproval" | "pullRequestStatus">;

export function createDispatcher(service: Service, engine: EngineControl) {
  /** By prefix or id; otherwise the caller's own project, or the only one there is. */
  async function findProject(ref: string | undefined, caller: Caller): Promise<ProjectRecord> {
    const projects = service.listProjects();
    if (ref) {
      return (
        projects.find((p) => p.id === ref || p.prefix === ref.toUpperCase()) ??
        fail("not_found", `No project ${ref}`)
      );
    }
    if (caller.actor.kind === "agent") {
      const paseoId = await caller.host.projectOfAgent(caller.actor.session).catch(() => null);
      const own = projects.find((p) => p.paseoProjectId === paseoId);
      if (own) return own;
    }
    if (projects.length === 1) return projects[0];
    if (!projects.length) fail("not_found", "Waypoint tracks no project yet. Add one in the app");
    return fail("invalid", `Say which project: ${projects.map((p) => p.prefix).join(", ")}`);
  }

  const idOf = (ref: string) => service.resolve(ref).id;

  /** Summarizes tasks of a project. What is about all of them is worked out once. */
  function summaries(projectId: string, tasks: Task[], all = service.listTasks(projectId)): TaskSummary[] {
    const project = service.getProject(projectId);
    const byId = new Map(all.map((t) => [t.id, t]));
    const holds = engine.limits(projectId, all);
    const next = nextReady(byId, (t) => !holds.has(t.id))?.id ?? null;
    const queued = engine.queued(projectId, all);
    return tasks.map((task) => summary(project, task, all, byId, holds, queued, next));
  }

  function summary(
    project: ProjectRecord,
    task: Task,
    tasks: Task[],
    byId: ReadonlyMap<string, Task>,
    holds: ReadonlyMap<string, TaskHold>,
    queued: ReadonlyMap<string, HandRun>,
    next: string | null,
  ): TaskSummary {
    const keyOf = (id: string) => byId.get(id)?.key ?? id;
    const children = tasks.filter((t) => t.parentId === task.id && t.status !== "cancelled");
    const unmet = waitingOn(task, (id) => byId.get(id)).map((t) => t.key);
    const blocked: TaskSummary["blocked"] = {};
    const merging = engine.heldByMerge(project, task);
    for (const to of STATUSES) {
      const why = merging ?? moveBlocker(task, to, { automation: project.automation, surface: "ui", waitingOn: unmet });
      if (why && to !== task.status) blocked[to] = why;
    }
    const live = engine.live(task);
    const activeRole = engine.activeRole(task);
    return {
      rank: task.rank,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      acceptance: task.acceptance,
      developerPreset: task.developerPreset,
      reviewerPreset: task.reviewerPreset,
      subtaskCount: { done: children.filter((t) => t.status === "done").length, total: children.length },
      agent: task.execution?.attachment?.role ?? null,
      prUrl: task.execution?.prUrl ?? null,
      pr: engine.pullRequestStatus(project, task),
      branch: task.execution?.branch ?? null,
      session:
        task.execution?.attachment && task.execution.attachment.provisioned !== false
          ? task.execution.attachment.session
          : null,
      ...live,
      run:
        queued.get(task.id) ??
        handRun({ project, task, waitingOn: unmet, working: activeRole !== null, direct: engine.direct(project, task) }),
      approval:
        task.attention?.reason === "awaiting_merge"
          ? ([...service.comments(task.id)].reverse().find((c) => c.review)?.text ?? null)
          : null,
      next: next === task.id,
      hold: holds.get(task.id) ?? null,
      blocked,
      proposal:
        task.status === "proposed" && task.proposal
          ? {
              rationale: task.proposal.rationale,
              sourceTask: task.proposal.sourceTask && keyOf(task.proposal.sourceTask),
              similar: similarTasks(task.title, tasks.filter((t) => t.id !== task.id)).map((t) => t.key),
            }
          : null,
      id: task.id,
      key: task.key,
      title: task.title,
      status: task.status,
      priority: task.priority,
      labels: task.labels,
      parent: task.parentId && keyOf(task.parentId),
      dependsOn: task.dependsOn.map(keyOf),
      waitingOn: unmet,
      attention: task.attention,
      phase: phase(
        task,
        {
          activeRole,
          needsReview: engine.awaitingApproval(project, task),
          mergeBlocked:
            engine.awaitingCheck(project, task) || (!!live.merge && (live.merge.blocked || live.merge.checks === "pending")),
        },
        project.settings,
      ),
    };
  }

  function detail(ref: string): TaskDetail {
    const { projectId, id } = service.resolve(ref);
    const tasks = service.listTasks(projectId);
    const task = tasks.find((t) => t.id === id)!;
    const [own, ...subtasks] = summaries(projectId, [task, ...tasks.filter((t) => t.parentId === id)], tasks);
    return {
      ...own,
      description: task.description,
      execution: task.execution,
      version: task.version,
      blocks: blocks(task, tasks).map((t) => t.key),
      subtasks,
      comments: service.comments(id),
      activity: service.activity(projectId, id),
    };
  }

  /** The task a session is attached to, or else the one it worked on last. Archived projects are left out. */
  function taskOfSession(session: string): SessionTask | null {
    let last: { task: Task; startedAt: string } | null = null;
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        if (task.execution?.attachment?.session === session) return { id: task.id, key: task.key, title: task.title };
        for (const record of task.execution?.sessions ?? []) {
          if (record.session === session && (!last || record.startedAt > last.startedAt)) {
            last = { task, startedAt: record.startedAt };
          }
        }
      }
    }
    return last && { id: last.task.id, key: last.task.key, title: last.task.title };
  }

  /** Runs a command on the project that owns the task, and returns the task as it is now. */
  function onTask(ref: string, caller: Caller, command: (id: string) => Command<object>): TaskDetail {
    const { projectId, id } = service.resolve(ref);
    service.execute(projectId, caller.actor, command(id));
    return detail(id);
  }

  function changeDependencies(input: Input<"task.depends.add">, caller: Caller, add: boolean) {
    const on = input.on.map(idOf);
    return onTask(input.key, caller, (id) => (state, ctx) => {
      const current = state.tasks.get(id)!.dependsOn;
      const dependsOn = add ? [...current, ...on] : current.filter((d) => !on.includes(d));
      return updateTask(state, ctx, id, { dependsOn });
    });
  }

  /** As `onTask`, for what moves a task: not while its merge is under way. */
  function moving(ref: string, caller: Caller, command: (id: string) => Command<object>): TaskDetail {
    engine.refuseOnceSent(ref);
    return onTask(ref, caller, command);
  }

  async function control(action: "start" | "pause" | "stop", ref: string, caller: Caller) {
    const { id } = await findProject(ref, caller);
    engine[action](id);
    return engine.status(id);
  }

  const handlers: Handlers = {
    "project.list": (input) => (input.archived ? service.listArchived() : service.listProjects()),
    "project.get": (input, caller) => findProject(input.project, caller),
    "project.paseo": (_, caller) => caller.host.projects(),
    "project.create": (input, caller) => service.createProject(caller.actor, input),
    "project.update": async ({ project, settings, ...patch }, caller) => {
      const { id } = await findProject(project, caller);
      return service.updateProject(caller.actor, id, { ...patch, settings: settings as Partial<Settings> });
    },

    "project.archive": async (input, caller) => {
      service.archiveProject(caller.actor, (await findProject(input.project, caller)).id);
      return {};
    },
    "project.unarchive": (input, caller) => service.unarchiveProject(caller.actor, input.project),
    "project.delete": (input) => {
      service.deleteProject(input.project);
      return {};
    },

    "settings.get": () => service.globalSettings(),
    "settings.update": (input, caller) => service.updateGlobalSettings(caller.actor, input),

    "preset.list": async () => service.listPresets(),
    "preset.get": async (input) =>
      service.listPresets().find((p) => p.name === input.name) ?? fail("not_found", `No preset ${input.name}`),
    "preset.create": async (preset, caller) => {
      if (preset.provider) await caller.host.checkProvider(preset.provider);
      return service.createPreset(caller.actor, preset);
    },
    "preset.update": async ({ name, newName, ...patch }, caller) => {
      // One that is kept is not checked, so that the rest can be changed while the host lacks it.
      const current = service.listPresets().find((p) => p.name === name)?.provider;
      if (patch.provider && patch.provider !== current) await caller.host.checkProvider(patch.provider);
      return service.updatePreset(caller.actor, name, newName ? { ...patch, name: newName } : patch);
    },
    "preset.delete": async (input, caller) => {
      service.deletePreset(caller.actor, input.name);
      return {};
    },
    "preset.release": async (input, caller) => service.releasePreset(caller.actor, input.name),
    "preset.set-default": async (input, caller) => {
      const { id } = await findProject(input.project, caller);
      const field = input.role === "developer" ? "defaultDeveloperPreset" : "defaultReviewerPreset";
      return service.updateProject(caller.actor, id, { [field]: input.name });
    },

    "task.create": async ({ project, parent, dependsOn, ...task }, caller) => {
      const projectId = parent
        ? service.resolve(parent).projectId
        : (await findProject(project, caller)).id;
      const { id } = service.execute(projectId, caller.actor, (state, ctx) =>
        createTask(state, ctx, { ...task, parentId: parent ? idOf(parent) : null, dependsOn: dependsOn?.map(idOf) }),
      );
      return detail(id);
    },
    "task.create-batch": async (input, caller) => {
      const { id: projectId } = await findProject(input.project, caller);
      const items = input.tasks as BatchItem[];
      // Keys of existing tasks become ids; anything else is left as a ref within the batch.
      const local = new Set(items.flatMap((i) => [i, ...(i.subtasks ?? [])]).map((i) => i.ref));
      const translate = (item: BatchItem): BatchItem => ({
        ...item,
        dependsOn: item.dependsOn?.map((d) => (local.has(d) ? d : idOf(d))),
        subtasks: item.subtasks?.map(translate),
      });
      const { ids } = service.execute(projectId, caller.actor, (state, ctx) =>
        createBatch(state, ctx, items.map(translate), input.status),
      );
      const tasks = service.listTasks(projectId);
      return summaries(projectId, ids.map((id) => tasks.find((t) => t.id === id)!), tasks);
    },
    "task.get": (input) => detail(input.key),
    "task.list": async (input, caller) => {
      const { id } = await findProject(input.project, caller);
      const tasks = service.listTasks(id);
      const wanted = tasks
        .filter((t) =>
          input.status
            ? t.status === input.status
            : input.all || (t.status !== "proposed" && t.status !== "cancelled"),
        )
        .filter((t) => !input.label || t.labels.includes(input.label))
        .sort((a, b) => a.rank - b.rank);
      return summaries(id, wanted, tasks);
    },
    "task.search": async (input, caller) => {
      const { id } = await findProject(input.project, caller);
      const words = wordsOf(input.query);
      return service.listTasks(id).flatMap((task) => {
        const hit = match(task, service.comments(task.id), words, engine.live(task).permission?.detail);
        return hit ? [{ id: task.id, ...hit }] : [];
      });
    },
    "task.of_session": (input) => taskOfSession(input.session),
    "task.next": async (input, caller) => {
      const { id } = await findProject(input.project, caller);
      const tasks = service.listTasks(id);
      const holds = engine.limits(id, tasks);
      const task = nextReady(new Map(tasks.map((t) => [t.id, t])), (t) => !holds.has(t.id));
      return task ? detail(task.id) : null;
    },
    "task.update": ({ key, ...edit }, caller) => onTask(key, caller, (id) => (s, c) => updateTask(s, c, id, edit)),
    "task.set_status": (input, caller) =>
      moving(input.key, caller, (id) => (s, c) =>
        setStatus(s, c, {
          id,
          to: input.status,
          expectedFrom: input.from,
          untouched: input.untouched,
          surface: caller.surface,
          closePr: input.closePr,
        }),
      ),
    "task.cancel": (input, caller) =>
      moving(input.key, caller, (id) => (s, c) => setStatus(s, c, { id, to: "cancelled", surface: caller.surface })),
    "task.depends.add": (input, caller) => changeDependencies(input, caller, true),
    "task.depends.remove": (input, caller) => changeDependencies(input, caller, false),
    "task.comment.add": (input, caller) =>
      onTask(input.key, caller, (id) => (s, c) => addComment(s, c, id, input.text)),
    "task.comment.list": (input) => service.comments(idOf(input.key)),
    "task.propose": async ({ project, sourceTask, ...proposal }, caller) => {
      const projectId = sourceTask
        ? service.resolve(sourceTask).projectId
        : (await findProject(project, caller)).id;
      const { id, similar } = service.execute(projectId, caller.actor, (s, c) =>
        propose(s, c, { ...proposal, sourceTask: sourceTask ? idOf(sourceTask) : undefined }),
      );
      return { task: detail(id), similar: similar.map((other) => service.getTask(other).key) };
    },
    "task.accept": ({ key, to, ...edit }, caller) =>
      onTask(key, caller, (id) => (s, c) => accept(s, c, { id, to, edit })),
    "task.dismiss": (input, caller) => onTask(input.key, caller, (id) => (s, c) => dismiss(s, c, id, input.reason)),
    "task.detach": (input, caller) => onTask(input.key, caller, (id) => (s, c) => detach(s, c, id)),
    "task.attention.flag": (input, caller) =>
      onTask(input.key, caller, (id) => (s, c) => flag(s, c, id, input.message)),
    "task.attention.answer": (input, caller) =>
      moving(input.key, caller, (id) => (s, c) => answer(s, c, id, input.text)),
    "task.attention.resolve": (input, caller) => {
      if (input.action === "retry") return onTask(input.key, caller, (id) => (s, c) => retry(s, c, id, input.comment));
      return moving(input.key, caller, (id) => (s, c) => {
        if (input.action === "rework") return sendBackToRework(s, c, id, input.comment ?? "");
        const to = input.action === "todo" ? "todo" : "cancelled";
        return setStatus(s, c, { id, to, surface: caller.surface, comment: input.comment });
      });
    },
    "task.permission": async (input, caller) => {
      await engine.answerPermission(input.key, input.requestId, input.allow, input.answers, caller.actor);
      return detail(input.key);
    },
    "task.release": (input, caller) => {
      engine.release(input.key, caller.actor);
      return detail(input.key);
    },
    "task.run": async (input) => {
      await engine.runNow(input.key);
      return detail(input.key);
    },
    "task.merge": async (input, caller) => {
      await engine.mergeNow(input.key);
      return detail(input.key);
    },
    "task.execution.set_pr": async (input, caller) => {
      await engine.setPullRequest(input.key, input.pr, caller.actor);
      return detail(input.key);
    },
    "engine.status": async (input, caller) => engine.status((await findProject(input.project, caller)).id),
    "engine.start": async (input, caller) => control("start", input.project, caller),
    "engine.pause": async (input, caller) => control("pause", input.project, caller),
    "engine.stop": async (input, caller) => control("stop", input.project, caller),
    "task.force-done": (input, caller) =>
      moving(input.key, caller, (id) => (s, c) =>
        forceDone(s, c, { id, surface: caller.surface, closePr: input.closePr ?? false }),
      ),
  };

  /** The one entry point: checks the surface, validates the input and runs the operation. */
  return async function call(name: string, input: unknown, caller: Caller): Promise<unknown> {
    const operation = OPERATIONS[name as OperationName];
    if (!operation) throw new DomainError("not_found", `No operation ${name}`);
    if (!(operation.surfaces as readonly string[]).includes(caller.surface)) {
      throw new DomainError("not_allowed", `${name} is only available in the app`);
    }
    const parsed = operation.input.safeParse(input ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
      throw new DomainError("invalid", issues.join("; "));
    }
    return handlers[name as OperationName](parsed.data as never, caller);
  };
}

export type Dispatch = ReturnType<typeof createDispatcher>;
