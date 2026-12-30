Waypoint is a task board for Paseo that agents and people share, with an engine that takes each task from To Do to a merged pull request.

## How it works

Plan tasks on the board, or ask an agent to plan them. While automation runs, each task gets its own worktree and branch. A developer agent does the work, opens a pull request and reports. A reviewer agent then approves it or sends it back with findings. By default, minor findings from the first review are fixed too, even if the reviewer approved. You merge, or Waypoint does once checks pass.

It asks for you when an agent has a question or wants permission, when a review has gone round too often, when something keeps failing, and when a pull request is ready to merge. Everything waiting on you is in the Inbox.

While automation is paused, nothing starts or merges by itself. You can take one task through step by step with **Run** in its panel, which starts its developer or reviewer.

## Setup

- Paseo 0.23.0 or later, with plugins enabled.
- `git`, and the `gh` CLI signed in on the daemon machine, with access to pull requests of your repositories. GitHub is the only forge supported.
- An agent provider set up in Paseo. Choose a model for the Developer and the Reviewer preset before starting.
- macOS or Linux. Windows is untested, and the `waypoint` command needs a POSIX shell.

## What you can set

For each project: how many agents work at once, how many review rounds run before you are asked, when non-blocking findings are fixed (never, in the first review, or while rounds are left), manual or automatic merging and the merge method, the base branch and branch names, and whether finished workspaces are archived. Agent presets (model, mode, thinking level and instructions) are shared by all projects. Automation starts paused.

## Data, permissions and limits

Tasks, comments and activity are stored in a SQLite database in the plugin's data directory on the daemon machine.

Task text, comments, review findings and pull request diffs are sent in prompts to the agent provider you choose. Waypoint reaches GitHub through your own `gh` and `git` login: it reads pull requests, and can merge them, close them when you ask, and delete branches it merged. The agents push the code.

Agents run with your user's permissions, in the mode their preset sets. Plugins are not sandboxed. The `waypoint` command and its MCP server talk to the plugin over a loopback port protected by a token.

At most four agents run at once on a host.
