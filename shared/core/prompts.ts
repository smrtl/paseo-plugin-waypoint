// The base prompt protects the protocol; the preset adds how to work (spec 3.2).
import { findingLine } from "./agents";
import type { Comment, Role, Route, Task } from "./model";

const who = (c: Comment) => {
  if (c.review) return `Review ${c.review.round} (${c.review.verdict.replace("_", " ")})`;
  if (c.reviewRequest) return `The developer, asking for review ${c.reviewRequest.round}`;
  return c.author.kind === "person" ? "A person" : c.author.kind === "agent" ? "An agent" : "Waypoint";
};

function entry(c: Comment): string {
  const responses = (c.reviewRequest?.responses ?? [])
    .map((r) => `\n  - ${r.findingId}: ${r.outcome}${r.reason ? `, ${r.reason}` : ""}`)
    .join("");
  return `- ${who(c)}: ${c.text.replace(/\n/g, "\n  ")}${responses}`;
}

const SETUP_NOTICE = `\n\nThe setup script of this worktree may still be running. If dependencies, local configuration or generated files are missing, wait a few minutes and try again. Do not install or create them yourself, and do not change code to work around it. If they are still missing, call \`request_input\`.`;

function history(comments: Comment[]): string {
  if (!comments.length) return "";
  return `\n\n## Comments so far\n\n${comments.map(entry).join("\n")}`;
}

/** A step with all that was specified for it, as agents are not shown it anywhere else up front. */
function step(s: Task): string {
  const details = [s.description, s.acceptance && `Acceptance criteria:\n${s.acceptance}`].filter(Boolean);
  return [`- ${s.key} [${s.status}] ${s.title}`, ...details].join("\n").replace(/\n/g, "\n  ");
}

function stepList(subtasks: Task[]): string {
  if (!subtasks.length) return "";
  return `\n\n## Steps (sub-tasks of this one pull request)\n\n${subtasks.map(step).join("\n")}`;
}

/** What the last review asked for, so the developer can answer each point. */
function openFindings(comments: Comment[]): string {
  // Ones that were answered already are not asked for again when something else sends the work back.
  const review = [...comments].reverse().find((c) => c.review || c.reviewRequest)?.review;
  if (review?.verdict !== "changes_requested" && !review?.sentBack) return "";
  return `\n\n## Review findings to answer\n\n${review.findings.map(findingLine).join("\n")}\n\nFix each, or say why you disagree. Pass one entry per finding in \`responses\` of \`request_review\`, as addressed or disputed with a reason.`;
}

const protocol = (route: Route) => `## How to report (Waypoint tools)

- \`request_review\` when the work is complete${route === "github" ? ", committed, pushed and the pull request is recorded" : " and committed"}. End your turn after it.
- \`request_input\` when you need a person to decide or unblock something. Say exactly what you need, then end your turn. Where there are choices, offer them in its \`questions\`.
- \`task_propose\` for follow-up work you notice. Do not widen this task.
- Never merge a pull request and never mark the task done; a person does that.`;

export function developerPrompt(input: {
  task: Task;
  subtasks: Task[];
  comments: Comment[];
  base: string;
  branch: string;
  instructions: string;
  setupNotice?: boolean;
  route?: Route;
}): string {
  const { task, subtasks, comments, base, branch, route = "github" } = input;
  const steps = subtasks.length
    ? `${stepList(subtasks)}\n\nMove each to done with \`task_set_status\` as you finish it.`
    : "";
  const pr = task.execution?.prUrl
    ? `A pull request exists already: ${task.execution.prUrl}. Push to it.`
    : `Open a pull request with \`gh pr create --base ${base} --head ${branch}\`, then record it with \`task_execution_set_pr\` (key ${task.key}, pr <url>).`;
  return `You are the developer for task ${task.key}: ${task.title}

## Description

${task.description || "(none)"}

## Acceptance criteria

${task.acceptance || "(none given; go by the description)"}${steps}${history(comments)}

## Workspace

This is a git worktree on branch \`${branch}\`, based on \`${base}\`. Work only here, on this branch. Some work may already be on it; check before starting over.${input.setupNotice ? SETUP_NOTICE : ""}

1. Implement the task, with tests where the project has them.
${
  route === "github"
    ? `2. Commit, then \`git push -u origin ${branch}\`.
3. ${pr}
4. Call`
    : `2. Commit everything. Do not push and do not open a pull request: the branch is reviewed and merged from here.
3. Call`
} \`request_review\` with a short summary of what you changed and how you checked it.

${protocol(route)}${input.instructions ? `\n\n## Project instructions\n\n${input.instructions}` : ""}`;
}

/** How a reviewer gets the commit under review into its workspace, and sees what it changes. */
function commitToReview(commit: string, compare: string, route: Route): string {
  const fetch = route === "github" ? "run \`git fetch origin\`, then" : "run";
  return `Review commit \`${commit}\`. If \`git rev-parse HEAD\` shows another commit, ${fetch} \`git merge --ff-only ${commit}\`. If that fails, call \`request_input\` and say why.

See the changes with \`git diff ${compare}...${commit}\`. Start with \`--stat\`, and skip generated files.`;
}

export function reviewerPrompt(input: {
  task: Task;
  subtasks: Task[];
  comments: Comment[];
  base: string;
  branch: string;
  /** The commit under review. */
  commit: string;
  instructions: string;
  setupNotice?: boolean;
  route?: Route;
  /** The ref of the base to compare with. */
  compare?: string;
}): string {
  const { task, subtasks, base, branch, commit, route = "github" } = input;
  const compare = input.compare ?? `origin/${base}`;
  const review = `This is review ${(task.execution?.reviewRounds ?? 0) + 1}.`;
  const steps = stepList(subtasks);
  return `You are the reviewer for task ${task.key}: ${task.title}

## Description

${task.description || "(none)"}

## Acceptance criteria

${task.acceptance || "(none given; go by the description)"}${steps}${history(input.comments)}

${
  route === "github"
    ? `## Pull request

${task.execution?.prUrl ?? "(none)"}, from branch \`${branch}\` into \`${base}\`. ${review}`
    : `## Branch

\`${branch}\`, to be merged into \`${base}\`. There is no pull request. ${review}`
}

${commitToReview(commit, compare, route)}

## How to review

The workspace has the branch checked out. Read the code around the changes and run the tests. To compare, use \`${compare}\`${compare === base ? "" : `: the local \`${base}\` may be out of date`}. Do not edit, commit or push, apart from updating to that commit as above: the developer makes the changes.${input.setupNotice ? SETUP_NOTICE : ""}

Judge the work against the description and the acceptance criteria, including those of each step. A finding is \`blocking\` when the task is not done or something is broken without it; anything else is \`non_blocking\`. Where an earlier finding was disputed, weigh the reason and drop it if it holds.

## How to report (Waypoint tools)

- \`submit_review\` with your verdict, \`approved\` or \`changes_requested\`, and your findings, each with its own id (F1, F2), severity, location and text. You cannot approve with a blocking finding. End your turn after it.
- Findings can be sent to the developer to fix even when you approve. List only what is worth changing: no praise, and no remarks that call for no change.
- If a person asks you for more changes after you approved, call \`submit_review\` again with \`changes_requested\`; do not move the task yourself.
- \`request_input\` when you cannot judge without a person. Say exactly what you need, then end your turn. Where there are choices, offer them in its \`questions\`.
- \`task_propose\` for follow-up work worth doing that should not hold this one.
- Never merge the ${route === "github" ? "pull request" : "branch"}.${input.instructions ? `\n\n## Project instructions\n\n${input.instructions}` : ""}`;
}

export function resumePrompt(
  task: Task,
  comments: Comment[],
  role: Role = "developer",
  /** Needed to tell a reviewer how to see the changes of the commit under review. */
  base?: string,
  route: Route = "github",
  compare = `origin/${base}`,
): string {
  const head = `Continue ${role === "reviewer" ? "reviewing" : "task"} ${task.key}: ${task.title}. It may have changed since you last saw it, so read it again with \`task_get\`.${history(comments.slice(-6))}`;
  if (role === "reviewer") {
    const commit = task.execution?.currentReview?.head;
    const changes = commit && base ? `\n\n${commitToReview(commit, compare, route)}` : "";
    return `${head}${changes}\n\nFinish with \`submit_review\`, or \`request_input\` if you need a person.`;
  }
  return `${head}${openFindings(comments)}

Finish with \`request_review\`, or \`request_input\` if you need a person.`;
}

export function nudgePrompt(task: Task, again: boolean, role: Role = "developer", route: Route = "github"): string {
  const report = role === "reviewer" ? "submit_review" : "request_review";
  const when = role === "reviewer" ? "your verdict is ready" : route === "github" ? "the work is pushed and the pull request recorded" : "the work is committed";
  return again
    ? `Task ${task.key} is still waiting for your report, and you must call a tool now: \`${report}\` if ${when}, or \`request_input\` with what is blocking you.`
    : `You stopped without reporting on ${task.key}. If ${when}, call \`${report}\`. If you need a person, call \`request_input\`. Otherwise carry on.`;
}

/** What an agent of this role is told before its preset's instructions, with the task's parts named. */
export function builtInPrompt(role: Role): string {
  const task = {
    key: "<key>",
    title: "<title>",
    description: "<the task's description>",
    acceptance: "<its acceptance criteria>",
    execution: null,
  } as Task;
  const brief = {
    task,
    subtasks: [],
    comments: [],
    base: "<base branch>",
    branch: "<task branch>",
    instructions: "<the preset's instructions>",
  };
  return role === "reviewer" ? reviewerPrompt({ ...brief, commit: "<commit>" }) : developerPrompt(brief);
}
