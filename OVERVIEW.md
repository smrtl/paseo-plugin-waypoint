**You write the spec. Waypoint ships it.**

Waypoint is a task manager for Paseo with an autopilot. Plan your work on a real board, with a backlog, priorities, dependencies and sub-tasks. Spec a feature with your agent, then press **Start**: Paseo agents develop and review it, one pull request per task, and you step in when you are needed.

## One conversation to plan, Waypoint to build

Talk to one agent about what you need, ideally on your strongest model. Work out the spec together: what it should do, what is out of scope, how you will know it works. It turns that into tasks in Waypoint, with acceptance criteria and dependencies, one pull request each.

You look over the plan and move what is ready to **To Do**, or tell the agent to. From there Waypoint implements and reviews each task, in dependency and priority order, and asks when it needs you.

Keep talking while it runs. Spec the next feature, add tasks, change priorities. You plan ahead while the queue builds.

## A tracker you will want to use

- **Board, backlog and inbox** across all your projects, with priorities, labels, dependencies and sub-tasks.
- **Follow-ups from your agents.** An agent can propose work it noticed, which you accept or dismiss.
- **Useful without automation.** Projects start paused. Run one step of one task by hand whenever you like.

## What Waypoint does differently

**Code runs the show, not a chatbot.** The orchestrator is a deterministic state machine. It picks the next ready task, starts a developer, starts a separate reviewer, handles the review rounds and gets the pull request merged. Agents do the work and report through validated tools; no model decides what happens next.

**A worktree for every task.** Each task has its own branch in its own Git worktree, so agents work apart from each other and from your checkout. A task that waits for you keeps its work where it is, while others carry on within your limits.

**Done means merged.** A task with a pull request is done when the pull request is merged. Without GitHub, Waypoint merges the branch itself. An agent cannot mark its own work finished.

**A second pair of eyes, every round.** Each review is a fresh agent session that judges the work against your acceptance criteria and returns a structured verdict. After too many rounds, it comes to you. Changes your team requests on the pull request go to the developer too.

**The queue dispatches itself.** The next task is chosen by dependencies and priority, within the limits you set on agents and open work.

**A full usage window is a pause, not a failure.** When an agent hits a Claude or Codex usage limit, for the session or the week, Waypoint reads when the window resets, holds that agent until then, and resumes its tasks by itself. This is per agent: if your Claude developer is out of usage, your Codex reviewer goes on, and the other way round. The board shows who waits and until when, and **Try now** ends the wait early.

**Built for things going wrong.** State is recomputed on every pass, so a restart picks up where it left off. Failures are retried on a fixed schedule, idle agents are reminded, a lost session is replaced, and stalled work is escalated.

**One inbox for everything that needs you.** Questions, permission requests, approvals and failures, with a notification for questions, approvals and failures. Answer, and work resumes.

## How it works

1. **Spec.** Plan with your agent, or write tasks yourself. Move the ready ones to **To Do**.
2. **Start.** Each task gets its own worktree and branch. A developer agent does the work and opens a pull request.
3. **Review.** A reviewer agent approves it or sends it back with findings. By default, minor findings from the first review are fixed too.
4. **Merge.** You merge with one click, or let Waypoint merge approved pull requests once checks pass.

## Setup

- Paseo 0.23.0 or later, with plugins enabled.
- `git` 2.40 or later on the daemon machine.
- For pull requests, the `gh` CLI signed in there, with access to your repositories. GitHub is the only forge supported; other repositories, with a remote or without, are merged by Waypoint itself.
- An agent provider set up in Paseo. Choose a model for the Developer and the Reviewer preset before starting.
- macOS or Linux. Windows is untested, and the `waypoint` command needs a POSIX shell.

## What you can set

For each project: how many agents work at once, how many review rounds run before you are asked, when non-blocking findings are fixed (never, in the first review, or while rounds are left), manual or automatic merging and the merge method, the base branch and branch names, whether finished workspaces are archived, whether agents are warned that worktree setup may still be running, and how long done tasks stay in view. Agent presets (model, mode, thinking level and instructions) are shared by all projects, and are in the global settings.

## Data, permissions and limits

Tasks, comments and activity are stored in a SQLite database in the plugin's data directory on the daemon machine.

Task text, comments and review findings, including reviews on GitHub by people with access to the repository and by bots, are sent in prompts to the agent provider you choose, and so is the code the agents read. Waypoint reaches GitHub through your own `gh` and `git` login: it reads pull requests and their reviews, asks people who requested changes to review again, and can merge pull requests, close them when you ask, and delete branches it merged. The agents push the code. For repositories without GitHub, Waypoint pushes only the base branch, to the remote you configured, and runs the check command you set.

Agents run with your user's permissions, in the mode their preset sets. Plugins are not sandboxed. The `waypoint` command and its MCP server talk to the plugin over a loopback port protected by a token.

Usage limits are recognized for Claude and Codex, when used with a subscription. With other providers, or when an account is out of credits, a turn that fails on a limit is retried like any other failure, then comes to you.

At most four agents run at once on a host, unless you change that in the global settings.
