import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { OPERATIONS, toolName, type Operation } from "../../shared/operations";
import { paseoHost } from "../adapters/paseo-host";
import type { Engine } from "../engine/engine";
import type { Dispatch } from "./handlers";

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

const REPORTS = ["request_review", "submit_review", "request_input"];

const mcpOperations = () =>
  (Object.entries(OPERATIONS) as [string, Operation][]).filter(([, op]) => op.surfaces.includes("mcp"));

/** Every tool name, so an agent Waypoint starts can use them without asking. */
export const toolNames = () => [...mcpOperations().map(([name]) => toolName(name)), ...REPORTS];

/** Reports from the agent attached to a task. Only native tools know who is calling. */
export function reportingTools(engine: Pick<Engine, "requestReview" | "submitReview" | "requestInput">) {
  const answer = async (run: () => string | Promise<string>) => {
    try {
      return { text: await run() };
    } catch (error) {
      return { isError: true, text: text(error) };
    }
  };
  return [
    defineAgentTool({
      name: "request_review",
      description:
        "Report that your task is complete and hand it to review. Its work is committed, and pushed with a recorded pull request where you were told to open one",
      input: z.strictObject({
        summary: z.string().describe("What changed and how you checked it"),
        responses: z
          .array(
            z.strictObject({
              findingId: z.string(),
              outcome: z.enum(["addressed", "disputed"]),
              reason: z.string().optional(),
            }),
          )
          .optional()
          .describe("One per earlier review finding"),
      }),
      execute: (input, context) =>
        answer(() => engine.requestReview(context.agent.id, input.summary, input.responses)),
    }),
    defineAgentTool({
      name: "submit_review",
      description: "Give your verdict on the work you were asked to review",
      input: z.strictObject({
        verdict: z.enum(["approved", "changes_requested"]),
        findings: z
          .array(
            z.strictObject({
              id: z.string().describe("Short and unique, such as F1"),
              severity: z.enum(["blocking", "non_blocking"]),
              location: z.string().describe("File and line, or the part concerned"),
              text: z.string().describe("What is wrong and what would fix it"),
            }),
          )
          .describe("Empty when there is nothing to say"),
      }),
      execute: (input, context) =>
        answer(() => engine.submitReview(context.agent.id, input.verdict, input.findings)),
    }),
    defineAgentTool({
      name: "request_input",
      description: "Ask a person to decide or unblock something on your task, then end your turn",
      input: z.strictObject({
        message: z.string().describe("Exactly what you need, in plain words"),
        questions: z
          .array(
            z.object({
              header: z.string().optional().describe("A few words naming the question"),
              question: z.string(),
              options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional(),
              multiSelect: z.boolean().optional(),
            }),
          )
          .optional()
          .describe("Choices to offer, shown as a form. A person may also answer in their own words"),
      }),
      execute: (input, context) =>
        answer(() => engine.requestInput(context.agent.id, input.message, input.questions)),
    }),
  ];
}

/** The same operations as native Paseo tools, with the calling agent known to Waypoint. */
export function agentTools(call: Dispatch) {
  return mcpOperations()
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
            return { isError: true, text: text(error) };
          }
        },
      }),
    );
}
