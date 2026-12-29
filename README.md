# Waypoint

A [Paseo](https://paseo.sh) plugin for task management and automated execution: a small Linear-like tracker that humans and agents share, plus an engine that runs developer and reviewer agents and takes each task to a merged pull request.

**Status:** design stage. There is no code yet, so the development commands below do not work until the plugin skeleton (milestone M0) is in place.

## Documentation

- [Specification](docs/specs.md): what Waypoint does
- [Implementation plan](docs/plan.md): milestones, technical choices and open decisions

## Development

Requires Paseo 0.23.0 or later, Node 22.16 or later (24 recommended), the Paseo CLI and, for the engine, the `gh` CLI signed in to GitHub.

### Tests without Paseo

The core and the engine do not import Paseo, so most behaviour is tested with fake ports:

```bash
npm install
npm run typecheck
npm test
```

### Trying the plugin in Paseo

Use a separate Paseo home for development, so that a broken build or a runaway engine cannot touch your everyday agents and data.

One-time setup, from the repository root:

```bash
npm install -g @getpaseo/cli
export WP_HOME="$HOME/.paseo-waypoint-dev"
paseo daemon config set daemon.listen 127.0.0.1:6790 --home "$WP_HOME"
paseo daemon config set features.webUi.enabled true --home "$WP_HOME"
paseo daemon config set pluginsEnabled true --home "$WP_HOME"
paseo daemon start --home "$WP_HOME"
paseo plugin install "$PWD" --home "$WP_HOME"
```

Then open the app at `http://127.0.0.1:6790`, or add that address as a host in the Paseo desktop app.

After each change:

```bash
npm run typecheck
paseo plugin reload waypoint --home "$WP_HOME"
paseo plugin logs waypoint --home "$WP_HOME"   # server output and load errors
```

Client-side errors appear in the app (browser developer tools for the web UI), not in the plugin logs. Plugins run unsandboxed with your user's permissions.

To test the engine, point a Paseo project at a throwaway GitHub repository. It creates branches, pull requests and, in `auto` mode, merges.

To stop the development daemon: `paseo daemon stop --home "$WP_HOME"`.
