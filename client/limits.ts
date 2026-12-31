// How a usage limit is put in words (spec 11.1).
import type { AgentStatus } from "../shared/views";

const DAY = 86_400_000;

/** "15:00" today, "Mon 09:00" within the week, and with the date from there. */
export function resetTime(until: string, now = new Date()): string {
  const at = new Date(until);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  // A week ahead is the same weekday as today.
  const near = at.getTime() - now.getTime() < 6 * DAY;
  return `${at.toLocaleDateString([], near ? { weekday: "short" } : { day: "numeric", month: "short" })} ${time}`;
}

/** Null while no agent is on hold. Otherwise what the automation button says. */
export function limitLabel(agents: AgentStatus[], now = new Date()): string | null {
  const holds = agents.flatMap((a) => (a.hold ? [a.hold.until] : []));
  if (!holds.length) return null;
  if (holds.length < agents.length) return "Limited";
  const first = holds.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  return `Until ${resetTime(first, now)}`;
}
