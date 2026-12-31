import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const client = join(dirname(fileURLToPath(import.meta.url)), "..", "client");

describe("colors", () => {
  it("are written as values in client/colors.ts only", () => {
    const literal = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgb|hsl)a?\(/i;
    const found = readdirSync(client)
      .filter((file) => file !== "colors.ts")
      .flatMap((file) =>
        readFileSync(join(client, file), "utf8")
          .split("\n")
          .flatMap((line, i) => (literal.test(line) ? [`${file}:${i + 1}`] : [])),
      );
    expect(found).toEqual([]);
  });
});
