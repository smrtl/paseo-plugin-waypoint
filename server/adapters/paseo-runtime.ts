// Agents and workspaces through the Paseo SDK.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AgentRuntime, Workspaces } from "../../shared/core/engine-ports";
import { hitLimit, usageLimit, type TurnOutcome } from "./usage-limits";

type Paseo = PluginHandlerContext["paseo"];

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** The command or arguments being asked about, as far as the request says. */
function describe(request: { description?: string; input?: unknown }): string {
  const input = request.input as Record<string, unknown> | undefined;
  const command = typeof input?.command === "string" ? input.command : input && JSON.stringify(input);
  return shorten(command || request.description || "", 2000);
}

export interface PaseoRuntime extends AgentRuntime {
  /** To be told how each turn ended: the agent itself keeps only the text of an error. */
  turnEnded(session: string, outcome: TurnOutcome): void;
}

export function paseoRuntime(paseo: Paseo, tools: string[]): PaseoRuntime {
  /** Sessions whose last turn failed on a limit. After a restart, the next try finds out again. */
  const limited = new Set<string>();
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

    turnEnded(session, outcome) {
      if (hitLimit(outcome)) limited.add(session);
      else limited.delete(session);
    },

    async limit(session) {
      if (!limited.has(session)) return null;
      const agent = await find(session);
      const { reports } = await paseo.usage.list({ agentId: session, forceRefresh: true });
      return usageLimit(reports, agent?.runtimeInfo?.model ?? agent?.model ?? null, Date.now());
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
