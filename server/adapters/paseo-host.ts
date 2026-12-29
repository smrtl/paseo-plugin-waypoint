import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Host } from "../surfaces/host";

export function paseoHost(paseo: PluginHandlerContext["paseo"]): Host {
  return {
    async projects() {
      const { projects } = await paseo.projects.list();
      return projects.map((p) => ({
        id: p.projectId,
        name: p.projectCustomName ?? p.projectDisplayName,
        path: p.projectRootPath,
      }));
    },
    async projectOfAgent(agentId) {
      const agent = await paseo.agents.ref(agentId).refresh();
      const workspaceId = agent?.agent.workspaceId;
      if (!workspaceId) return null;
      return (await paseo.workspaces.ref(workspaceId).refresh())?.projectId ?? null;
    },
    async checkProvider(value) {
      const slash = value.indexOf("/");
      if (slash < 1) throw new Error("A provider is written provider/model");
      const [provider, model] = [value.slice(0, slash), value.slice(slash + 1)];
      const result = await paseo.providers.listModels(provider);
      if (!result.models?.some((m) => m.id === model)) {
        throw new Error(result.error ?? `This host has no model ${value}`);
      }
    },
  };
}
