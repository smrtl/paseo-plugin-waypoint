import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openSqlite } from "./server/adapters/sqlite";
import { Service } from "./shared/core/service";
import { statusRpc } from "./shared/status";

export default function contribute(server: PluginServerContext) {
  const storage = openSqlite(join(server.dataDir, "waypoint.db"));
  const service = new Service(storage, () => new Date().toISOString(), randomUUID);
  server.handle(statusRpc, () => ({ dataDir: server.dataDir }));
  console.log(`Waypoint loaded ${service.listProjects().length} projects from ${server.dataDir}`);
  return () => storage.close();
}
