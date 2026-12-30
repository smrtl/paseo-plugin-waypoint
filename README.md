# Waypoint

A [Paseo](https://paseo.sh) plugin for task management and automated execution: a small Linear-like tracker that humans and agents share, plus an engine that runs developer and reviewer agents and takes each task to a merged pull request.

**Status:** early. Waypoint works as a task manager: a board, backlog, proposals and task detail in the app, and the same tasks through the CLI, MCP and agent tools. The engine runs a developer agent up to a pull request, then a reviewer agent that sends it back or approves it; you merge it (on GitHub or with **Merge now**), or Waypoint does in `auto` mode once checks pass. Choose a model for both the developer and the reviewer preset before starting.

## Documentation

- [Specification](docs/specs.md): what Waypoint does
- [Implementation plan](docs/plan.md): milestones, technical choices and open decisions

## Development

Requires Node 22.16 or later (24 recommended) and, for the engine, the `gh` CLI signed in to GitHub. Waypoint supports Paseo 0.23.0 and later; the repository pins 0.23.0 as a development dependency, so no global install is needed. The setup script needs a POSIX shell (macOS or Linux).

```bash
npm install
npm run typecheck
npm test
```

The domain rules in `shared/core/` do not import Paseo, so they are tested without it. The engine is tested the same way, with fake ports.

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

Once it runs, open **Waypoint** in the sidebar and add projects (under ⋯ > **Manage projects** once there is one). The board shows the tasks of all of them; a **Waypoint** tab in a workspace (from the tab bar's **+**) shows that project only. Then ask an agent in that project to plan work in Waypoint; the first time, its provider may ask you to allow the tool.

### Running agents

Under ⋯ > **Agent presets**, choose a model for the **Developer** preset and save. Put a small task in **To Do**, then open **Paused** in the top bar and press **Start**. Each task gets its own worktree, branch and agent; the agent opens a pull request and reports, and merging it on GitHub marks the task done. **Pause** stops new work, **Stop now** also cancels running turns. In the provider's default mode an agent asks before editing files or running commands, and the task shows **needs input** until you answer in its conversation.

### CLI and MCP

The plugin writes a `waypoint` command into its data directory, and puts it on the `PATH` of Paseo agents. In the development instance:

```bash
.paseo-dev/plugin-data/waypoint/bin/waypoint help
```

For an agent outside Paseo, register the MCP server with its host, for example `claude mcp add waypoint -- "$PWD/.paseo-dev/plugin-data/waypoint/bin/waypoint" mcp`. Both talk to the plugin over a loopback port, so Paseo must be running.

The instance has its own data, but not its own machine: agents use your installed provider CLIs and their logins, and plugins run unsandboxed with your user's permissions. To test the engine, add a throwaway GitHub repository, cloned outside this one, as a project. The engine creates branches and pull requests in it.
