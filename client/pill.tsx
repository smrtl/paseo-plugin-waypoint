// Above the chat box of a session that belongs to a task: a way to that task.
import { useRpc, useSubscription, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { changes, RPC } from "../shared/rpc";
import type { SessionTask } from "../shared/views";

export function TaskPill({ agentId, openScreen }: PluginComposerPillItemProps) {
  const findTask = useRpc(RPC["task.of_session"]);
  // Outside the "waypoint" keys: every visible pill hears each change, and may refetch only its own.
  const queryKey = ["waypoint-session", agentId];
  const queryClient = useQueryClient();
  useSubscription(changes, {}, () => queryClient.invalidateQueries({ queryKey }));
  const { data: task } = useQuery({
    queryKey,
    queryFn: () => findTask({ session: agentId }) as Promise<SessionTask | null>,
  });
  if (!task) return null;
  return (
    <ComposerPill
      icon="Milestone"
      label={task.key}
      title={`Open task ${task.key}: ${task.title}`}
      // The time makes each press a new request, also for the task that was opened last.
      onPress={() => openScreen({ screenId: "main", params: { task: task.id, at: String(Date.now()) } })}
    />
  );
}
