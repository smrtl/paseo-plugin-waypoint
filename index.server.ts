import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomBytes, randomUUID } from "node:crypto";
import { delimiter, join } from "node:path";
import { githubForge } from "./server/adapters/github";
import { paseoHost } from "./server/adapters/paseo-host";
import { paseoRuntime, paseoWorkspaces } from "./server/adapters/paseo-runtime";
import { openSqlite } from "./server/adapters/sqlite";
import { Engine } from "./server/engine/engine";
import { agentTools, reportingTools, toolNames } from "./server/surfaces/agent-tools";
import { startBridge } from "./server/surfaces/bridge";
import { createDispatcher } from "./server/surfaces/handlers";
import { announceAttention } from "./server/surfaces/notifications";
import { Service } from "./shared/core/service";
import { OPERATIONS, type OperationName } from "./shared/operations";
import { changes, RPC } from "./shared/rpc";

export default async function contribute(server: PluginServerContext) {
  const storage = openSqlite(join(server.dataDir, "waypoint.db"));
  const service = new Service(storage, () => new Date().toISOString(), randomUUID);
  const host = paseoHost(server.paseo);
  const runtime = paseoRuntime(server.paseo, toolNames());
  const engine = new Engine({
    service,
    runtime,
    workspaces: paseoWorkspaces(server.paseo),
    forge: githubForge(),
    repository: async (id) => (await host.projects()).find((p) => p.id === id)?.path ?? null,
    now: Date.now,
    newSessionId: randomUUID,
    newWorkspaceId: () => `wks_${randomBytes(8).toString("hex")}`,
  });
  const call = createDispatcher(service, engine);

  for (const name of Object.keys(OPERATIONS) as OperationName[]) {
    server.handle(RPC[name], (input, context) =>
      call(name, input, {
        surface: "ui",
        actor: { kind: "person", name: "you" },
        host: paseoHost(context.paseo),
      }),
    );
  }
  server.handle(changes, (_, { push, signal }) => {
    const stop = service.subscribe((event) => void push(event).catch(() => undefined));
    signal.addEventListener("abort", stop);
    return stop;
  });

  const bridge = await startBridge(server.dataDir, call, host);

  // One timer, woken early by changes and by agents finishing or asking for permission.
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const loop = (delay: number) => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => {
      engine
        .tick()
        .catch((error) => console.error("Waypoint engine pass failed", error))
        .finally(() => loop(5000));
    }, delay);
  };
  const wake = () => loop(250);
  const unwake = service.subscribe(wake);
  const unannounce = announceAttention(service, server.notifications);
  server.addHook("agent.turn.before", async ({ agent }) => runtime.turnStarted(agent.id));
  server.addHook("agent.turn.after", async ({ agent, outcome }) => {
    runtime.turnEnded(agent.id, outcome);
    wake();
  });
  server.addHook("agent.permission.before", async () => {
    wake();
    return undefined;
  });
  loop(1000);

  const tools = [...agentTools(call), ...reportingTools(engine)];
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    if (!request.capabilities.tools) return void engine.toolsUnavailable(request.agentId);
    const path = request.env.PATH ?? process.env.PATH ?? "";
    return {
      ...request,
      tools: [...request.tools, ...tools],
      env: { ...request.env, PATH: [bridge.binDir, path].join(delimiter) },
    };
  });

  console.log(`Waypoint ready, ${service.listProjects().length} projects, data in ${server.dataDir}`);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    unwake();
    unannounce();
    await engine.idle();
    await bridge.close();
    storage.close();
  };
}
