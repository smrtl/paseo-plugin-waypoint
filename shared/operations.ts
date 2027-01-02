// Every operation, once: the app, CLI, MCP server and agent tools are generated from this table.
import { z } from "zod";

export type SurfaceName = "ui" | "cli" | "mcp";

export interface Operation {
  surfaces: readonly SurfaceName[];
  /** Whether it changes data. Sets the permission an app user needs. */
  writes: boolean;
  description: string;
  input: z.ZodObject;
}

const ALL = ["ui", "cli", "mcp"] as const;
const APP = ["ui"] as const;

const priority = z.enum(["highest", "high", "medium", "low", "lowest"]);
const status = z.enum(["proposed", "backlog", "todo", "in_progress", "in_review", "done", "cancelled"]);
const key = z.string().describe("Task key such as PRJ-3");
const project = z
  .string()
  .optional()
  .describe("Project prefix or id. Needed only when it cannot be told from where you are");

const title = z.string().describe("Short imperative summary");
const description = z
  .string()
  .optional()
  .describe("Markdown: scope, what is out of scope, files likely touched, tests expected");
const acceptance = z
  .string()
  .optional()
  .describe("Markdown: a testable definition of done. Always include it; reviewers judge against it");

const was = z
  .strictObject({ title: z.string().optional(), description: z.string().optional(), acceptance: z.string().optional() })
  .optional()
  .describe("The text the edit started from. It is refused if that has changed since");

const fields = {
  title,
  description,
  acceptance,
  priority: priority.optional(),
  labels: z.array(z.string()).optional(),
};
const presets = {
  developerPreset: z.string().nullable().optional(),
  reviewerPreset: z.string().nullable().optional(),
};

const subtask = z.strictObject({ ...fields, ref: z.string().optional(), dependsOn: z.array(z.string()).optional() });
const batchItem = z.strictObject({
  ...subtask.shape,
  ref: z.string().optional().describe("A name other items can list in dependsOn"),
  dependsOn: z.array(z.string()).optional().describe("Refs from this batch, or keys of existing tasks"),
  subtasks: z.array(subtask).optional().describe("Steps inside this task's single pull request"),
});

const preset = {
  description: z.string().optional(),
  provider: z.string().optional().describe("provider/model"),
  prompt: z.string().optional(),
  mode: z.string().nullable().optional(),
  thinking: z.string().nullable().optional(),
};

const read = <S extends z.ZodRawShape>(surfaces: readonly SurfaceName[], description: string, shape: S) => ({
  surfaces,
  writes: false,
  description,
  input: z.strictObject(shape),
});
const write = <S extends z.ZodRawShape>(surfaces: readonly SurfaceName[], description: string, shape: S) => ({
  surfaces,
  writes: true,
  description,
  input: z.strictObject(shape),
});

export const OPERATIONS = {
  "project.list": read(ALL, "List the projects Waypoint tracks", {
    archived: z.boolean().optional().describe("List the archived projects instead"),
  }),
  "project.get": read(ALL, "Show a project and its settings", { project }),
  "project.paseo": read(APP, "List the Paseo projects on this host", {}),
  "project.create": write(APP, "Start tracking a Paseo project", {
    paseoProjectId: z.string(),
    name: z.string(),
    prefix: z.string().optional(),
  }),
  "project.update": write(APP, "Change project settings", {
    project: z.string(),
    name: z.string().optional(),
    prefix: z.string().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  }),
  "project.archive": write(APP, "Hide a project, keeping its data", { project: z.string() }),
  "project.unarchive": write(APP, "Bring an archived project back", { project: z.string().describe("Id") }),
  "project.delete": write(APP, "Permanently delete an archived project and its tasks", {
    project: z.string().describe("Id"),
  }),
  "settings.get": read(ALL, "Show the settings that apply to all projects", {}),
  "settings.update": write(APP, "Change the settings that apply to all projects", {
    maxAgents: z.number().optional().describe("Agents working at once, over all projects"),
  }),
  "preset.list": read(ALL, "List agent presets", {}),
  "preset.get": read(ALL, "Show one agent preset", { name: z.string() }),
  "preset.create": write(APP, "Create an agent preset", { name: z.string(), ...preset }),
  "preset.update": write(APP, "Change an agent preset", {
    name: z.string(),
    newName: z.string().optional(),
    ...preset,
  }),
  "preset.delete": write(APP, "Delete an unused preset", { name: z.string() }),
  "preset.release": write(APP, "Use a preset again before its usage limit resets", { name: z.string() }),
  "preset.set-default": write(APP, "Choose the default preset for a role", {
    project: z.string(),
    name: z.string(),
    role: z.enum(["developer", "reviewer"]),
  }),

  "task.create": write(
    ALL,
    "Create one task, in the backlog unless told otherwise. A task is one pull request. State its scope, the files likely touched, the tests expected and testable acceptance criteria",
    {
      project,
      ...fields,
      ...presets,
      status: z.enum(["backlog", "todo"]).optional(),
      parent: z.string().optional().describe("Parent task key, to create a sub-task"),
      dependsOn: z.array(z.string()).optional().describe("Keys of tasks that must be done first"),
    },
  ),
  "task.create-batch": write(
    ALL,
    "Plan several tasks at once, all or nothing. One top-level task per pull request, with sub-tasks as steps, each with testable acceptance criteria. Leave them in the backlog for a person to promote",
    { project, tasks: z.array(batchItem).min(1), status: z.enum(["backlog", "todo"]).optional() },
  ),
  "task.get": read(ALL, "Show a task with its sub-tasks and comments", { key }),
  "task.list": read(ALL, "List tasks. Proposals and cancelled tasks appear only when asked for by status", {
    project,
    status: status.optional(),
    label: z.string().optional(),
    all: z.boolean().optional().describe("Include proposals and cancelled tasks"),
  }),
  "task.search": read(APP, "Find a project's tasks by the words in them, comments and questions included", {
    project: z.string(),
    query: z.string(),
  }),
  "task.of_session": read(APP, "Find the task an agent session works or worked on", { session: z.string() }),
  "task.next": read(ALL, "Show the next ready task", { project }),
  "task.update": write(ALL, "Edit a task. Content is frozen while an agent works on it", {
    key,
    rank: z.number().optional().describe("Position in the backlog; lower comes first"),
    ...fields,
    title: title.optional(),
    ...presets,
    was,
  }),
  "task.set_status": write(ALL, "Move a task to another status", {
    key,
    status,
    from: status.optional(),
    untouched: z.boolean().optional().describe("Refuse if an agent is on the task or it needs input"),
    closePr: z.boolean().optional().describe("App only, when cancelling: close the pull request too"),
  }),
  "task.cancel": write(ALL, "Cancel a task and its open sub-tasks", { key }),
  "task.depends.add": write(ALL, "Make a task wait for others", { key, on: z.array(z.string()).min(1) }),
  "task.depends.remove": write(ALL, "Stop a task waiting for others", { key, on: z.array(z.string()).min(1) }),
  "task.comment.add": write(ALL, "Comment on a task", { key, text: z.string() }),
  "task.comment.list": read(ALL, "List a task's comments", { key }),
  "task.propose": write(
    ALL,
    "Suggest follow-up work for a person to triage, instead of widening your own task",
    {
      project,
      title,
      description: z.string(),
      rationale: z.string().describe("Why this is needed"),
      suggestedPriority: priority.optional(),
      sourceTask: z.string().optional().describe("Key of the task you were working on"),
      dependsOnSource: z.boolean().optional(),
    },
  ),
  "task.accept": write(ALL, "Accept a proposal, optionally editing it first", {
    key,
    to: z.enum(["backlog", "todo"]),
    title: title.optional(),
    description,
    acceptance,
    priority: priority.optional(),
    was,
  }),
  "task.dismiss": write(ALL, "Dismiss a proposal", { key, reason: z.string().optional() }),
  "task.detach": write(ALL, "Release the agent attached to a task", { key }),
  "task.attention.flag": write(ALL, "Mark a started task as needing input", { key, message: z.string() }),
  "task.attention.answer": write(ALL, "Answer a task that needs input, so work resumes. An approved task goes back to the developer", {
    key,
    text: z.string(),
  }),
  "task.attention.resolve": write(ALL, "Resolve a task that needs input", {
    key,
    action: z.enum(["retry", "rework", "todo", "cancel"]),
    comment: z.string().optional(),
  }),
  "task.permission": write(APP, "Allow or deny what a task's agent asks permission for", {
    key,
    requestId: z.string(),
    allow: z.boolean(),
    answers: z.record(z.string(), z.string()).optional().describe("For questions: the answers, by question key"),
  }),
  "task.release": write(APP, "Try a task's agent again before the usage limit it waits for resets", { key }),
  "task.run": write(APP, "Start a task's next agent while automation is paused, or past the agent limit", { key }),
  "task.merge": write(APP, "Merge the approved pull request now", { key }),
  "task.execution.set_pr": write(ALL, "Record a task's pull request", {
    key,
    pr: z.string().describe("The pull request's https URL"),
  }),
  "engine.status": read(ALL, "Show what the engine is doing on a project", { project }),
  "engine.start": write(APP, "Start automation", { project: z.string() }),
  "engine.pause": write(APP, "Stop starting new work", { project: z.string() }),
  "engine.stop": write(APP, "Pause and cancel the running agents", { project: z.string() }),
  "task.force-done": write(APP, "Mark a task done without a merged pull request", {
    key,
    closePr: z.boolean().optional(),
  }),
} satisfies Record<string, Operation>;

export type OperationName = keyof typeof OPERATIONS;
export type Input<N extends OperationName> = z.output<(typeof OPERATIONS)[N]["input"]>;

/** MCP and agent tool names mirror the CLI commands: `task_create`. */
export const toolName = (name: string) => name.replace(/[.-]/g, "_");
