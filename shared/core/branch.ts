import type { Task } from "./model";

/** The branch of a task. A title without Latin letters or digits leaves the slug empty, so what it joined goes too. */
export function branchName(pattern: string, task: Pick<Task, "key" | "title">): string {
  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return pattern
    .replaceAll("{key}", task.key.toLowerCase())
    .replaceAll("{slug}", slug)
    .split("/")
    .map((part) => part.replace(/^[-.]+|[-.]+$/g, "").replace(/\.lock$/, "-lock"))
    .filter(Boolean)
    .join("/");
}

/** The rules of `git check-ref-format --branch`. */
const isBranchName = (name: string): boolean =>
  !!name &&
  name !== "@" &&
  !name.startsWith("-") &&
  !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/.test(name) &&
  name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"));

/** What is wrong with a branch pattern, or null. */
export function patternProblem(pattern: unknown): string | null {
  if (typeof pattern !== "string" || !pattern.includes("{key}")) return "The branch pattern needs {key}";
  for (const title of ["Title", ""]) {
    const name = branchName(pattern, { key: "KEY-1", title });
    const unknown = name.match(/\{[^}]*\}?/);
    if (unknown) return `The branch pattern can have {key} and {slug}, not ${unknown[0]}`;
    if (!isBranchName(name)) return `The branch pattern gives ${JSON.stringify(name)}, which git does not accept as a branch name`;
  }
  return null;
}
