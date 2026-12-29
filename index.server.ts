import type { PluginServerContext } from "@getpaseo/plugin/server";
import { statusRpc } from "./shared/status";

export default function contribute(server: PluginServerContext) {
  server.handle(statusRpc, () => ({ dataDir: server.dataDir }));
  console.log(`Waypoint loaded, data in ${server.dataDir}`);
  return () => {};
}
