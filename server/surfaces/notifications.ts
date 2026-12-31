// Tells the person through Paseo when a task starts waiting on them.
import type { PluginNotifications, PluginNotificationSendInput } from "@getpaseo/plugin/server";
import type { Task } from "../../shared/core/model";
import type { Service } from "../../shared/core/service";

function notification(task: Task): PluginNotificationSendInput {
  const { reason, message, since } = task.attention!;
  return {
    title: `${task.key} needs ${reason === "awaiting_merge" ? "approval" : "input"}`,
    body: `${task.title}\n${message}`,
    key: `${task.id}:${since}`,
    open: { type: "screen", screenId: "main" },
  };
}

/**
 * Sends one notification each time attention is raised. What already waits at startup stays quiet,
 * as does what a person raised themselves. Permission requests belong to the agent's conversation,
 * and so to Paseo.
 */
export function announceAttention(service: Service, notifications: PluginNotifications): () => void {
  const identity = (task: Task) => task.attention && `${task.attention.reason} ${task.attention.since}`;
  const known = new Map<string, string>();
  // Archived projects too: unarchiving one must not announce what was already waiting.
  for (const project of [...service.listProjects(), ...service.listArchived()]) {
    for (const task of service.listTasks(project.id)) {
      const waiting = identity(task);
      if (waiting) known.set(task.id, waiting);
    }
  }

  return service.subscribe(({ projectId, taskIds }) => {
    if (!taskIds.length) return;
    for (const task of service.listTasks(projectId)) {
      if (!taskIds.includes(task.id)) continue;
      const waiting = identity(task);
      if (!waiting) known.delete(task.id);
      else if (known.get(task.id) !== waiting) {
        known.set(task.id, waiting);
        const { reason, raisedBy } = task.attention!;
        if (reason === "permission" || raisedBy.kind === "person") continue;
        notifications
          .send(notification(task))
          .catch((error) => console.error(`Waypoint could not notify about ${task.key}`, error));
      }
    }
  });
}
