// A loopback endpoint through which the CLI and MCP server reach the daemon, the only writer.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { OPERATIONS } from "../../shared/operations";
import { CLI_SCRIPT } from "./cli-script";
import type { Dispatch } from "./handlers";
import type { Host } from "./host";

const MAX_BODY = 1_000_000;

async function readJson(request: IncomingMessage): Promise<any> {
  // Decoded once: a character can be split across two chunks.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Request too large");
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** What the CLI and MCP server may see of the operation table. */
export function publicOperations() {
  return Object.entries(OPERATIONS)
    .filter(([, op]) => (op.surfaces as readonly string[]).includes("cli"))
    .map(([name, op]) => ({ name, description: op.description, inputSchema: z.toJSONSchema(op.input, { io: "input" }) }));
}

export async function startBridge(dataDir: string, call: Dispatch, host: Host) {
  const token = randomBytes(24).toString("hex");

  const server = createServer(async (request, response) => {
    const reply = (code: number, value: unknown) => {
      response.writeHead(code, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    try {
      if (request.headers.authorization !== `Bearer ${token}`) return reply(401, { error: "unauthorized" });
      if (request.method === "GET" && request.url === "/operations") return reply(200, publicOperations());
      if (request.method !== "POST" || request.url !== "/call") return reply(404, { error: "not found" });
      const { op, input, surface, agentId } = await readJson(request);
      // The bridge never grants what only the app may do.
      if (surface !== "cli" && surface !== "mcp") return reply(400, { error: "bad surface" });
      const actor = agentId
        ? ({ kind: "agent", session: String(agentId) } as const)
        : ({ kind: "person", name: surface } as const);
      return reply(200, { result: await call(String(op), input, { surface, actor, host }) });
    } catch (error) {
      return reply(200, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not open the Waypoint bridge");

  const binDir = join(dataDir, "bin");
  const bridgeFile = join(dataDir, "bridge.json");
  await mkdir(binDir, { recursive: true });
  // Recreated so that the owner-only mode always applies.
  await rm(bridgeFile, { force: true });
  await writeFile(bridgeFile, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token }), { mode: 0o600 });
  const script = join(binDir, "waypoint.mjs");
  await writeFile(script, CLI_SCRIPT);
  const command = join(binDir, "waypoint");
  // ELECTRON_RUN_AS_NODE lets the desktop app's binary run the script; node ignores it.
  await writeFile(command, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "$@"\n`);
  await chmod(command, 0o755);

  return {
    binDir,
    async close() {
      await rm(bridgeFile, { force: true });
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
