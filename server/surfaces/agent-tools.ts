import { defineAgentTool } from "@getpaseo/plugin/server";
import { OPERATIONS, toolName, type Operation } from "../../shared/operations";
import { paseoHost } from "../adapters/paseo-host";
import type { Dispatch } from "./handlers";

/** The same operations as native Paseo tools, with the calling agent known to Waypoint. */
export function agentTools(call: Dispatch) {
  return (Object.entries(OPERATIONS) as [string, Operation][])
    .filter(([, op]) => op.surfaces.includes("mcp"))
    .map(([name, op]) =>
      defineAgentTool({
        name: toolName(name),
        description: op.description,
        input: op.input,
        async execute(input, context) {
          try {
            const result = await call(name, input, {
              surface: "mcp",
              actor: { kind: "agent", session: context.agent.id },
              host: paseoHost(context.paseo),
            });
            return { text: JSON.stringify(result) };
          } catch (error) {
            return { isError: true, text: error instanceof Error ? error.message : String(error) };
          }
        },
      }),
    );
}
