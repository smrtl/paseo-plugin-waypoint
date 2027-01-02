import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { OPERATIONS, type OperationName } from "./operations";

const contract = (name: OperationName) =>
  defineRpc({
    name,
    // Settings and presets need the default, daemon.manage.
    permissions: !OPERATIONS[name].writes
      ? "workspace.read"
      : name.startsWith("task.")
        ? "workspace.write"
        : "daemon.manage",
    input: OPERATIONS[name].input,
    output: z.unknown(),
  });

export const RPC = Object.fromEntries(
  (Object.keys(OPERATIONS) as OperationName[]).map((name) => [name, contract(name)]),
) as Record<OperationName, ReturnType<typeof contract>>;

export const changes = defineSubscription({
  name: "changes",
  permissions: "workspace.read",
  input: z.object({}),
  event: z.object({ projectId: z.string(), taskIds: z.array(z.string()), tasksOnly: z.boolean().optional() }),
});
