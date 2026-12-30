// The base prompt protects the protocol; the preset adds how to work (spec 3.2).
import type { Comment, Task } from "./model";

const who = (c: Comment) => (c.author.kind === "person" ? "A person" : c.author.kind === "agent" ? "An agent" : "Waypoint");

function history(comments: Comment[]): string {
  if (!comments.length) return "";
  return `\n\n## Comments so far\n\n${comments.map((c) => `- ${who(c)}: ${c.text}`).join("\n")}`;
}

const PROTOCOL = `## How to report (Waypoint tools)

- \`request_review\` when the work is complete, committed, pushed and the pull request is recorded. End your turn after it.
- \`request_input\` when you need a person to decide or unblock something. Say exactly what you need, then end your turn.
- \`task_propose\` for follow-up work you notice. Do not widen this task.
- Never merge a pull request and never mark the task done; a person does that.`;

export function developerPrompt(input: {
  task: Task;
  subtasks: Task[];
  comments: Comment[];
  base: string;
  branch: string;
  instructions: string;
}): string {
  const { task, subtasks, comments, base, branch } = input;
  const steps = subtasks.length
    ? `\n\n## Steps (sub-tasks of this one pull request)\n\n${subtasks
        .map((s) => `- ${s.key} [${s.status}] ${s.title}`)
        .join("\n")}\n\nMove each to done with \`task_set_status\` as you finish it.`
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

This is a git worktree on branch \`${branch}\`, based on \`${base}\`. Work only here, on this branch. Some work may already be on it; check before starting over.

1. Implement the task, with tests where the project has them.
2. Commit, then \`git push -u origin ${branch}\`.
3. ${pr}
4. Call \`request_review\` with a short summary of what you changed and how you checked it.

${PROTOCOL}${input.instructions ? `\n\n## Project instructions\n\n${input.instructions}` : ""}`;
}

export function resumePrompt(task: Task, comments: Comment[]): string {
  return `Continue task ${task.key}: ${task.title}. It may have changed since you last saw it, so read it again with \`task_get\`.${history(comments.slice(-6))}

Finish with \`request_review\`, or \`request_input\` if you need a person.`;
}

export function nudgePrompt(task: Task, again: boolean): string {
  return again
    ? `Task ${task.key} is still waiting for your report, and you must call a tool now: \`request_review\` if the work is pushed and the pull request recorded, or \`request_input\` with what is blocking you.`
    : `You stopped without reporting on ${task.key}. If the work is complete and the pull request is ready, call \`request_review\`. If you need a person, call \`request_input\`. Otherwise carry on.`;
}
