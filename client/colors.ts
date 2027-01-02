// Every color that means something, named by what it means. The rest of the client takes plain
// surfaces, text, borders and the accent straight from the Paseo theme, and writes no color values.
import type { PluginTheme } from "@getpaseo/plugin";
import type { Attention, Priority, Status } from "../shared/core/model";
import type { PhaseName } from "../shared/core/phase";

/** Behind a dialog. */
export const BACKDROP = "#00000080";
export const SHADOW = "#000";

export function statusColor(theme: PluginTheme, status: Status): string {
  const { foregroundMuted } = theme.colors;
  // Blues are agents at work, apart from the yellow and green that ask for a person.
  if (status === "in_progress") return theme.appearance === "light" ? "#2563eb" : "#60a5fa";
  // Indigo, to tell review from work in progress.
  if (status === "in_review") return theme.appearance === "light" ? "#4f46e5" : "#818cf8";
  // Slate lets finished work step back, and leaves green to mean "approved".
  if (status === "done") return theme.appearance === "light" ? "#5b6b95" : "#8b9cc7";
  return foregroundMuted;
}

/** For the icon of a phase: the color of what it is about. */
export function phaseColor(theme: PluginTheme, phase: PhaseName): string {
  if (phase === "working") return statusColor(theme, "in_progress");
  if (phase === "reviewing") return statusColor(theme, "in_review");
  if (phase === "needs input") return needsInput(theme).mark;
  if (phase === "approved" || phase === "merging") return readyToMerge(theme).mark;
  return theme.colors.foregroundMuted;
}

// The highlights have a `mark` for icons, borders and washes, and a `text` for words and the icon beside
// them. On dark themes they are one color. On light ones words have to be much darker to be read.
// Themes have only muted warning and success colors.

/** What waits on a person. */
export function needsInput(theme: PluginTheme): { mark: string; text: string } {
  const light = theme.appearance === "light";
  return { mark: light ? "#eab308" : "#ffd21f", text: light ? "#806102" : "#ffd21f" };
}

/** An approved pull request that waits for a person to merge it. */
export function readyToMerge(theme: PluginTheme): { mark: string; text: string } {
  const light = theme.appearance === "light";
  return { mark: light ? "#16a34a" : "#4ade80", text: light ? "#016a2b" : "#4ade80" };
}

/** A mark for the checks or the review of a pull request. */
export function markColor(theme: PluginTheme, tone: "good" | "bad" | "muted"): string {
  if (tone === "good") return theme.colors.statusSuccess;
  return tone === "bad" ? theme.colors.statusDanger : theme.colors.foregroundMuted;
}

/** The highlight of a task that waits on a person. */
export function attentionColors(theme: PluginTheme, attention: Attention): { mark: string; text: string } {
  return attention.reason === "awaiting_merge" ? readyToMerge(theme) : needsInput(theme);
}

/** The highlight for several tasks together: needs input comes before ready to merge. Null if none waits. */
export function mostUrgentColors(theme: PluginTheme, tasks: { attention: Attention | null }[]) {
  const waiting = tasks.flatMap((t) => (t.attention ? [t.attention] : []));
  const first = waiting.find((a) => a.reason !== "awaiting_merge") ?? waiting[0];
  return first ? attentionColors(theme, first) : null;
}

/** The task the engine takes up next. */
export function nextColor(theme: PluginTheme): string {
  return theme.colors.accent;
}

export function priorityColor(theme: PluginTheme, priority: Priority): string {
  if (priority === "highest" || priority === "high") return theme.colors.statusDanger;
  return priority === "medium" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
}

export function automationColor(theme: PluginTheme, state: "running" | "limited" | "paused" | "troubled"): string {
  // Runs, with agents waiting for a usage limit. Nothing is broken, so apart from the warning color.
  if (state === "limited") return theme.appearance === "light" ? "#c2570c" : "#fb923c";
  if (state === "troubled") return theme.colors.statusWarning;
  return state === "running" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
}

/**
 * Behind a row of a list: a little lighter than a plain surface on dark themes, and darker on light
 * ones. Solid, as a row that is dragged passes over others.
 */
export function rowColor(theme: PluginTheme): string {
  const { surface1, foreground } = theme.colors;
  const hex = /^#[0-9a-f]{6}$/i;
  if (!hex.test(surface1) || !hex.test(foreground)) return surface1;
  const channel = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16);
  const mixed = [1, 3, 5].map((at) => Math.round(channel(surface1, at) * (1 - ROW) + channel(foreground, at) * ROW));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}
/** How much of the text color is in a row. */
const ROW = 0.03;

/** A faint wash of a color. Falls back to nothing for a color that is not `#rrggbb`. */
function tint(color: string, alpha: string): string | undefined {
  return /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : undefined;
}

/**
 * Background and border for something that belongs to a status or a warning. Dark themes need
 * more color than light ones for the same separation. `alert` is for a card that waits on a
 * person. Its bright outline makes it stand out, so the fill only has to hint at the color. `quiet` is for
 * every other card, which must stay darker than those on dark themes, or they look sunken.
 */
export function shade(theme: PluginTheme, color: string, strength: "faint" | "quiet" | "card" | "strong" | "alert") {
  const dark = theme.appearance !== "light";
  const [fill, edge] = {
    faint: dark ? ["17", "24"] : ["0f", "1f"],
    quiet: dark ? ["26", "70"] : ["26", "59"],
    card: dark ? ["3d", "70"] : ["26", "59"],
    strong: dark ? ["57", "99"] : ["38", "80"],
    alert: dark ? ["29", "99"] : ["1f", "80"],
  }[strength];
  return { backgroundColor: tint(color, fill), borderColor: tint(color, edge) ?? theme.colors.border };
}
