// The `waypoint` command and MCP server. A thin client: the daemon does the work and owns the
// operation list. Written to disk as plain JavaScript because it runs outside Paseo.
export const CLI_SCRIPT = String.raw`
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const agentId = process.env.PASEO_AGENT_ID || undefined;
const toolName = (name) => name.replace(/[.-]/g, "_");

async function request(path, body) {
  let bridge;
  try {
    bridge = JSON.parse(readFileSync(new URL("../bridge.json", import.meta.url), "utf8"));
  } catch {
    throw new Error("Waypoint is not running. Check the plugin in Paseo.");
  }
  const response = await fetch(bridge.url + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + bridge.token },
    body: body && JSON.stringify(body),
  });
  const value = await response.json();
  if (value.error) throw new Error(value.error);
  return value;
}

const call = async (op, input, surface) => (await request("/call", { op, input, surface, agentId })).result;

const camel = (flag) => flag.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const kebab = (name) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

function convert(schema, raw) {
  const type = schema.type || (schema.anyOf || []).map((s) => s.type).find((t) => t !== "null");
  if (raw === "null" && schema.anyOf) return null;
  if (type === "number" || type === "integer") return Number(raw);
  if (type === "object" || (type === "array" && raw.startsWith("["))) return JSON.parse(raw);
  if (type === "array") return raw.split(",");
  return raw;
}

function parse(operation, args) {
  const properties = operation.inputSchema.properties || {};
  let input = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      if (!("key" in properties) || "key" in input) throw new Error("Unexpected argument " + arg);
      input.key = arg;
      continue;
    }
    const name = camel(arg.slice(2));
    if (arg === "--input") {
      const source = args[++i];
      Object.assign(input, JSON.parse(source === "-" ? readFileSync(0, "utf8") : source));
      continue;
    }
    const schema = properties[name];
    if (!schema) throw new Error("Unknown option " + arg);
    if (schema.type === "boolean") {
      input[name] = true;
      continue;
    }
    if (i + 1 >= args.length) throw new Error(arg + " needs a value");
    const value = convert(schema, args[++i]);
    input[name] = Array.isArray(value) && Array.isArray(input[name]) ? input[name].concat(value) : value;
  }
  return input;
}

function help(operations, only) {
  const lines = (only || operations).map((op) => {
    const words = op.name.split(".").join(" ");
    if (!only) return "  " + words.padEnd(24) + op.description.split(". ")[0];
    const flags = Object.keys(op.inputSchema.properties || {}).map((name) =>
      (op.inputSchema.required || []).includes(name) ? "--" + kebab(name) : "[--" + kebab(name) + "]",
    );
    return "waypoint " + words + " " + flags.join(" ") + "\n\n" + op.description;
  });
  return (only ? "" : "Usage: waypoint <command> [options] [--json]\n       waypoint mcp\n\n") + lines.join("\n");
}

function format(result) {
  if (Array.isArray(result) && !result.length) return "Nothing found";
  if (Array.isArray(result) && result.every((t) => t && t.key && t.status)) {
    return result.map((t) => [t.key.padEnd(9), t.status.padEnd(11), t.priority.padEnd(7), t.title].join(" ")).join("\n");
  }
  return JSON.stringify(result, null, 2);
}

async function cli(argv) {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const operations = await request("/operations");
  if (!args.length || args[0] === "help" || args[0] === "--help") return console.log(help(operations));
  // The longest command that matches the leading words.
  let found, used;
  for (let n = 3; n > 0 && !found; n--) {
    found = operations.find((op) => op.name === args.slice(0, n).join("."));
    used = n;
  }
  if (!found) throw new Error("Unknown command. Run: waypoint help");
  const rest = args.slice(used);
  if (rest.includes("--help")) return console.log(help(operations, [found]));
  const result = await call(found.name, parse(found, rest), "cli");
  console.log(json ? JSON.stringify(result) : format(result));
}

const INSTRUCTIONS =
  "Waypoint is the task tracker for this machine. Plan work into the backlog, one task per pull request, " +
  "with testable acceptance criteria. Never promote tasks to todo; a person does that.";

async function mcp() {
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, method, params } = message;
    if (id === undefined) continue;
    try {
      if (method === "initialize") {
        send({ id, result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "waypoint", version: "0.0.0" },
          instructions: INSTRUCTIONS,
        } });
      } else if (method === "ping") {
        send({ id, result: {} });
      } else if (method === "tools/list") {
        const operations = await request("/operations");
        send({ id, result: { tools: operations.map((op) => ({
          name: toolName(op.name), description: op.description, inputSchema: op.inputSchema,
        })) } });
      } else if (method === "tools/call") {
        const operations = await request("/operations");
        const operation = operations.find((op) => toolName(op.name) === params.name);
        let result;
        try {
          if (!operation) throw new Error("Unknown tool " + params.name);
          const value = await call(operation.name, params.arguments || {}, "mcp");
          result = { content: [{ type: "text", text: JSON.stringify(value) }] };
        } catch (error) {
          result = { isError: true, content: [{ type: "text", text: error.message }] };
        }
        send({ id, result });
      } else {
        send({ id, error: { code: -32601, message: "Unknown method " + method } });
      }
    } catch (error) {
      send({ id, error: { code: -32603, message: error.message } });
    }
  }
}

const argv = process.argv.slice(2);
(argv[0] === "mcp" ? mcp() : cli(argv)).catch((error) => {
  console.error("waypoint: " + error.message);
  process.exitCode = 1;
});
`;
