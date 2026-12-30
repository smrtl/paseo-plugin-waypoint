// Agents and workspaces through the Paseo SDK.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AgentRuntime, Workspaces } from "../../shared/core/engine-ports";

type Paseo = PluginHandlerContext["paseo"];

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** The command or arguments being asked about, as far as the request says. */
function describe(request: { description?: string; input?: unknown }): string {
  const input = request.input as Record<string, unknown> | undefined;
  const command = typeof input?.command === "string" ? input.command : input && JSON.stringify(input);
  return shorten(command || request.description || "", 2000);
}

export function paseoRuntime(paseo: Paseo, tools: string[]): AgentRuntime {
  const find = async (session: string) => {
    const agent = (await paseo.agents.ref(session).refresh())?.agent;
    return agent && !agent.archivedAt ? agent : null;
  };

  return {
    async observe(session) {
      const agent = await find(session);
      if (!agent) return { state: "missing", permission: null, error: null, lastActivityAt: null };
      const asked = agent.pendingPermissions[0];
      const working =
        agent.status === "initializing" || agent.status === "running" || (agent.waitingOn ?? 0) > 0;
      let lastActivityAt: number | null = null;
      if (working) {
        const tail = await paseo.agents.ref(session).timeline.refetch({ direction: "tail", limit: 1 });
        const at = tail.entries.at(-1)?.timestamp;
        lastActivityAt = at ? Date.parse(at) : null;
      }
      return {
        state: working ? "working" : agent.status === "error" ? "error" : "idle",
        permission: asked
          ? {
              id: asked.id,
              title: asked.title ?? asked.name,
              detail: describe(asked),
              answerable: asked.kind !== "question",
            }
          : null,
        error: agent.lastError ?? null,
        lastActivityAt,
      };
    },

    async start({ session, workspace, title, preset, prompt, labels }) {
      const handle = paseo.workspaces.ref(workspace);
      await handle.refresh();
      await handle.agents.create({
        agentId: session,
        idempotencyKey: session,
        title,
        prompt,
        labels,
        config: {
          provider: preset.provider,
          ...(preset.mode ? { modeId: preset.mode } : {}),
          ...(preset.thinking ? { thinkingOptionId: preset.thinking } : {}),
          // Without this every report would stop at a permission prompt.
          toolPolicy: { preapproved: tools.map((tool) => ({ kind: "mcp" as const, server: "paseo", tool })) },
        },
      });
    },

    async send(session, text) {
      await paseo.agents.ref(session).send(text, { activeTurnBehavior: "queue" });
    },

    async lastActivity(session) {
      const tail = await paseo.agents.ref(session).timeline.refetch({ direction: "tail", limit: 20 });
      const latest = [...tail.entries].reverse().map((entry) => entry.item);
      // What it said tells more than the last tool it used, which is often the report itself.
      for (const item of latest) if (item.type === "assistant_message") return shorten(item.text, 300);
      const used = latest.find((item) => item.type === "tool_call");
      return used?.type === "tool_call" ? `Ran ${used.name}` : null;
    },

    async answerPermission(session, requestId, allow) {
      await paseo.agents.ref(session).respondToPermission({
        requestId,
        response: allow ? { behavior: "allow" } : { behavior: "deny", message: "Denied in Waypoint" },
        wait: true,
      });
    },

    async cancel(session) {
      if (await find(session)) await paseo.agents.ref(session).cancel();
    },
  };
}

export function paseoWorkspaces(paseo: Paseo): Workspaces {
  const get: Workspaces["get"] = async (id) => {
    const found = await paseo.workspaces.ref(id).refresh();
    return found ? { directory: found.workspaceDirectory ?? null } : null;
  };

  return {
    get,
    async create({ id, projectId, branch, base, existing, title }) {
      await paseo.workspaces.create({
        workspaceId: id,
        idempotencyKey: id,
        title,
        source: existing
          ? { kind: "worktree", projectId, action: "checkout", refName: branch }
          : { kind: "worktree", projectId, action: "branch-off", refName: base, branchName: branch },
      });
    },
    async archive(id) {
      if (!(await get(id))) return null;
      const result = await paseo.workspaces.ref(id).archive();
      return result.archivedAt ? null : (result.error ?? "Paseo refused to archive it");
    },
  };
}
