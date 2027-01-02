import { patternProblem } from "./branch";
import { fail } from "./change";
import { DEFAULT_GLOBAL_SETTINGS, DEFAULT_SETTINGS, type GlobalSettings, type Settings } from "./model";

const CHOICES: Partial<Record<keyof Settings, readonly string[]>> = {
  fixFindings: ["never", "first_review", "while_rounds_left"],
  mergeMode: ["manual", "auto"],
  mergeMethod: ["merge", "squash", "rebase"],
  forge: ["auto", "github", "remote", "local"],
};
/** Settings for which zero is a sensible value. */
const MAY_BE_ZERO: readonly (keyof Settings)[] = ["maxNudges", "maxProposalsPerSession", "idleNudgeAfterMs"];

export function mergeSettings(current: Settings, patch: Partial<Settings>): Settings {
  for (const [name, value] of Object.entries(patch)) {
    const key = name as keyof Settings;
    if (!(key in DEFAULT_SETTINGS)) fail("invalid", `Unknown setting ${name}`);
    const choices = CHOICES[key];
    let valid: boolean;
    if (choices) valid = choices.includes(value as string);
    // Fractions are hours.
    else if (key === "doneDays") valid = typeof value === "number" && Number.isFinite(value) && value > 0;
    else if (typeof DEFAULT_SETTINGS[key] === "number") {
      valid = Number.isInteger(value) && (value as number) >= (MAY_BE_ZERO.includes(key) ? 0 : 1);
    } else if (key === "branchPattern") {
      // One saved before these rules stays as it is.
      const problem = value === current.branchPattern ? null : patternProblem(value);
      if (problem) fail("invalid", problem);
      valid = true;
    } else valid = typeof value === typeof DEFAULT_SETTINGS[key];
    if (!valid) fail("invalid", `${name} cannot be ${JSON.stringify(value)}`);
  }
  return { ...current, ...patch };
}

export function mergeGlobalSettings(current: GlobalSettings, patch: Partial<GlobalSettings>): GlobalSettings {
  for (const [name, value] of Object.entries(patch)) {
    if (!(name in DEFAULT_GLOBAL_SETTINGS)) fail("invalid", `Unknown setting ${name}`);
    if (!Number.isInteger(value) || value < 1) fail("invalid", `${name} cannot be ${JSON.stringify(value)}`);
  }
  return { ...current, ...patch };
}
