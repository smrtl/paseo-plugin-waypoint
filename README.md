# Waypoint

![You write the spec. Waypoint ships it. The Waypoint board, with tasks in To Do, In Progress, In Review and Done.](assets/00_hero.png)

A [Paseo](https://paseo.sh) plugin that is a task manager with an autopilot. Plan your work on a board that you and your agents share, with a backlog, priorities, dependencies and sub-tasks. Once a feature is specced, developer and reviewer agents take each task to a merged pull request, and ask when they need you.

**One conversation to plan, Waypoint to build.** Work out the spec with one agent, ideally on your strongest model, and have it create the tasks. Waypoint builds them while you keep planning.

- **Code runs the show.** A deterministic state machine picks the next task, starts the agents and handles the review rounds. No model decides what happens next.
- **A worktree for every task.** Agents work apart from each other and from your checkout, so a task that waits for you need not hold up the rest.
- **Done means merged.** An agent cannot mark its own work finished.
- **A fresh reviewer every round,** judging against your acceptance criteria.
- **Full usage windows resume by themselves.** An agent that hits a Claude or Codex usage limit waits for the reset, then carries on. Agents on other providers keep working.
- **One inbox** for questions, permission requests, approvals and failures.

See [what it does and what it needs](OVERVIEW.md).

## Install

Needs Paseo 0.23.0 or later with plugins enabled, and `git` 2.40 or later on the daemon machine. Projects on GitHub also need a signed in `gh`.

```bash
paseo plugin add smrtl/waypoint
```

Then open **Waypoint** in the sidebar and add a project. Under ⋯ > **Global settings**, in **Agent presets**, choose a model for both the **Developer** and the **Reviewer** preset. Put a small task in **To Do**, open **Paused** in the top bar and press **Start**.

## Using it

- **Board, Backlog and Inbox** show the tasks of all projects; a **Waypoint** tab in a workspace (from the tab bar's **+**) shows that project only. Ask an agent in the project to plan work in Waypoint; the first time, its provider may ask you to allow the tool.
- **Running agents.** Each task gets its own worktree and branch. A developer agent opens a pull request, then a reviewer approves it or sends it back. By default, minor findings from the first review are fixed before merging; change this in the project settings. **Pause** stops new work, **Stop now** also cancels running turns.
- **Usage limits.** When Claude or Codex reaches its session or weekly limit, the preset waits until the limit resets, and then its tasks carry on. Presets on other models keep working. **Try now**, in the automation panel, under **Agent presets** and in a task's panel, ends the wait early. If a preset was given another model since, an agent still on the old one waits by itself, and only its task's panel can end that.
- **By hand.** While paused, **Run** in a task's panel (under **Agent**) starts its developer or reviewer, one step at a time.
- **Jumping the queue.** While running, drag a task from To Do to In Progress to queue it. **Run now** in its panel starts it past the agent limit, for one step. Queuing a task by hand also goes past the limit on open tasks.
- **Merging.** By default you merge, on GitHub or with **Merge now**. In the project settings, `auto` mode merges once the review is approved and checks pass, while automation is running.
- **Reviews on GitHub.** When someone with access to the repository, or a bot, requests changes on the pull request, the review and its open line comments go to the developer. Plain comments do not. If an approval is required, or a person requested changes, the task shows **Waiting for approval** for as long as it takes, and does not count as open work. You are asked to merge after that. Once the changes a person requested are made and approved by the reviewer agent, Waypoint asks that person on GitHub to review again, while automation is running. GitHub does not let you request changes on your own pull request; use **Send back to rework** for those.
- **Review rounds.** The limit stops agents from going back and forth. The count starts again at a task's first approval, and whenever a person requests changes on GitHub. Failed checks, conflicts and bots each use a round. A bot that reviews from a normal user account counts as a person.
- **Blocked merges.** In `auto` mode, if GitHub blocks a merge for half an hour and Waypoint cannot tell why, such as a required check that never reports, you are asked to look.
- **Without GitHub.** Waypoint goes by the remote of the base branch; see [below](#without-github).
- **Your own check.** A **Check before merging** command in the project settings runs in the task's workspace on the approved commit. The task shows **Waiting for checks**, and asks you to merge only once it has passed; if it fails, the task goes back to the developer with its output. If it cannot run at all, you are told why and can merge without it.
- **Inbox.** Questions, permission requests, approvals and failures that need you. Waypoint sends a notification for these, except permission requests and what you raise yourself; mute them under Paseo's **Settings** → **Notifications**.

## Without GitHub

| The repository has | After approval                                     |
| ------------------ | -------------------------------------------------- |
| A GitHub remote    | A pull request, as above                           |
| Another remote     | Waypoint merges into the base branch and pushes it |
| No remote          | Waypoint merges into the local base branch         |

**How work is merged**, in the project settings, overrides this. A GitHub Enterprise server counts as GitHub once `gh` is signed in to it, and `origin` being on GitHub wins over another remote the base branch tracks.

- **The first push to a server is yours.** A server that is not known to be GitHub is not pushed to automatically until you have pressed **Merge now** once, or chosen **How work is merged**.
- **Only Waypoint's work is pushed.** If the base branch has commits of yours that the remote lacks, push them first. The merge is pushed before your local branch moves, so a push that fails changes nothing. If someone else pushed first, Waypoint merges again on top of that, and only a conflict goes back to the developer. The push goes to the branch of the same name, or to a differently named upstream if git's `push.default` is `upstream`. A remote with a push URL of its own must have the same base branch on both. If you push to a backup as well, list the fetch URL as a push URL too, spelled the same: then the backup may lag behind, and the task says when it could not be reached.
- There is no pull request, so task branches are not pushed. Look at the changes in the task's workspace. Merging the branch yourself also finishes the task; after a squash or rebase by hand, use force done.
- A base branch that is checked out is updated there, unless tracked files have changes. Untracked and ignored files are never overwritten, and a base that is being rebased is left alone. Submodules are not updated there; run `git submodule update` after a merge that moves one on.
- This needs git 2.38 or later. Merging by rebase needs 2.40; before that, a branch that is behind goes in as one commit.
- With the `rebase` method, a branch that cannot be replayed exactly goes in as one commit.
- Adding or removing a remote is fine. Reviews waiting without a pull request go back to get one. A pull request whose remote is gone can be merged here with **Merge now**, or waits until you restore the remote.

## Development

Requires Node 22.16 or later (24 recommended). The repository pins Paseo 0.23.0, the oldest version supported, as a development dependency, so no global install is needed. The setup script needs a POSIX shell (macOS or Linux).

```bash
npm install
npm run typecheck
npm test
```

The domain rules in `shared/core/` do not import Paseo, so they are tested without it. The engine is tested the same way, with fake ports, and against random events, restarts and failures (`test/random.test.ts`; set `WAYPOINT_SEEDS` to run more than the default 60).

### Trying the plugin in Paseo

```bash
npm run dev:setup
```

This creates a separate Paseo instance in `.paseo-dev/` (gitignored), starts it on `127.0.0.1:6790` with the web app on, and the relay and voice features off, and installs this directory as a plugin. Open <http://127.0.0.1:6790>, or add that address as a host in a Paseo app.

| Command                                        | Does                                             |
| ---------------------------------------------- | ------------------------------------------------ |
| `npm run dev:reload`                           | Typechecks and reloads the plugin after a change |
| `npm run dev:logs`                             | Shows server output and load errors              |
| `npm run dev:status`                           | Shows the daemon and plugin state                |
| `npm run dev:stop` / `dev:start`               | Stops or starts the daemon                       |
| `npx paseo <command> --home "$PWD/.paseo-dev"` | Any other Paseo command                          |

Client-side errors appear in the app (browser developer tools for the web app), not in the plugin logs. To start over, run `npm run dev:stop` and delete `.paseo-dev/`.

### CLI and MCP

The plugin writes a `waypoint` command into its data directory, and puts it on the `PATH` of Paseo agents. For example, in the development instance:

```bash
.paseo-dev/plugin-data/waypoint/bin/waypoint help
```

For an agent outside Paseo, register the MCP server with its host, for example `claude mcp add waypoint -- "$PWD/.paseo-dev/plugin-data/waypoint/bin/waypoint" mcp`. Both talk to the plugin over a loopback port, so Paseo must be running.

The instance has its own data, but not its own machine: agents use your installed provider CLIs and their logins, and plugins run unsandboxed with your user's permissions. To test the engine, add a throwaway GitHub repository, cloned outside this one, as a project. The engine creates branches and pull requests in it.

## License

[MIT](LICENSE)
