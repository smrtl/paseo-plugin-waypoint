import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { delimiter, join } from "node:path";
import { paseoHost } from "./server/adapters/paseo-host";
import { openSqlite } from "./server/adapters/sqlite";
import { agentTools } from "./server/surfaces/agent-tools";
import { startBridge } from "./server/surfaces/bridge";
import { createDispatcher } from "./server/surfaces/handlers";
import { Service } from "./shared/core/service";
import { OPERATIONS, type OperationName } from "./shared/operations";
import { changes, RPC } from "./shared/rpc";

export default async function contribute(server: PluginServerContext) {
  const storage = openSqlite(join(server.dataDir, "waypoint.db"));
  const service = new Service(storage, () => new Date().toISOString(), randomUUID);
  const call = createDispatcher(service);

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

  const bridge = await startBridge(server.dataDir, call, paseoHost(server.paseo));

  const tools = agentTools(call);
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || !request.capabilities.tools) return;
    const path = request.env.PATH ?? process.env.PATH ?? "";
    return {
      ...request,
      tools: [...request.tools, ...tools],
      env: { ...request.env, PATH: [bridge.binDir, path].join(delimiter) },
    };
  });

  console.log(`Waypoint ready, ${service.listProjects().length} projects, data in ${server.dataDir}`);
  return async () => {
    await bridge.close();
    storage.close();
  };
}
