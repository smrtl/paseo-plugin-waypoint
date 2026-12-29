import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const statusRpc = defineRpc({
  name: "status.get",
  input: z.object({}),
  output: z.object({ dataDir: z.string() }),
});
