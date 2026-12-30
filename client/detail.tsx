// Everything about one task (spec 11.5). A side panel when wide, a full page when narrow.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ExternalLink, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, STATUSES, SUBTASK_STATUSES, type Actor, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { TaskDetail } from "../shared/views";
import { usePresets, type Act } from "./data";
import { Button, Check, Field, Section, STATUS, styles } from "./ui";

/** Absent on apps that cannot navigate from a plugin. */
export type Navigation = PluginScreenProps["navigation"];

const who = (actor: Actor) => (actor.kind === "person" ? actor.name : actor.kind);
const when = (iso: string) => new Date(iso).toLocaleString();

export function Detail(props: {
  theme: PluginTheme;
  id: string;
  projects: ProjectRecord[];
  act: Act;
  editing: boolean;
  navigation?: Navigation;
  onOpen(id: string): void;
  onClose(): void;
}) {
  const { theme, id, act } = props;
  const getTask = useRpc(RPC["task.get"]);
  const query = useQuery({
    queryKey: ["waypoint", "task", id],
    queryFn: () => getTask({ key: id }) as Promise<TaskDetail>,
  });
  const { muted, error } = styles(theme);
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={muted}>{query.data?.key}</Text>
        <Button theme={theme} label="Close" onPress={props.onClose} />
      </View>
      {query.error ? <Text style={error}>{query.error.message}</Text> : null}
      {query.data ? (
        <Body key={query.data.id} {...props} task={query.data} act={act} />
      ) : query.isPending ? (
        <Text style={muted}>Loading…</Text>
      ) : null}
    </View>
  );
}

function Body(props: {
  theme: PluginTheme;
  task: TaskDetail;
  projects: ProjectRecord[];
  act: Act;
  editing: boolean;
  navigation?: Navigation;
  onOpen(id: string): void;
}) {
  const { theme, task, act, navigation } = props;
  const { text, muted, heading, row } = styles(theme);
  const [editing, setEditing] = useState(props.editing);
  const [draft, setDraft] = useState({
    title: task.title,
    description: task.description,
    acceptance: task.acceptance,
    labels: task.labels.join(", "),
  });
  // Bumped to empty the one-line inputs after they are used.
  const [sent, setSent] = useState(0);
  const [comment, setComment] = useState("");
  const [dependency, setDependency] = useState("");
  const [subtask, setSubtask] = useState("");
  const [reply, setReply] = useState("");
  const key = task.id;
  const project = props.projects.find((p) => task.key.startsWith(`${p.prefix}-`));
  const presets = usePresets(project?.id ?? "");
  const sub = !!task.parent;

  async function save() {
    const { labels, ...rest } = draft;
    const changed = {
      ...(rest.title !== task.title && { title: rest.title }),
      ...(rest.description !== task.description && { description: rest.description }),
      ...(rest.acceptance !== task.acceptance && { acceptance: rest.acceptance }),
      ...(!sub && labels !== task.labels.join(", ") && {
        labels: labels.split(",").map((l) => l.trim()).filter(Boolean),
      }),
    };
    if (!Object.keys(changed).length || (await act("task.update", { key, ...changed }))) setEditing(false);
  }

  const used = async (result: Promise<unknown>) => {
    if (await result) setSent((n) => n + 1);
  };

  const statuses = (sub ? SUBTASK_STATUSES : STATUSES).filter((s) => s !== "proposed");
  const attention = task.attention;
  const retryable = attention && !["question", "permission", "max_rounds", "awaiting_merge", "other"].includes(attention.reason);
  const resolve = (action: "retry" | "rework" | "todo" | "cancel") =>
    act("task.attention.resolve", { key, action, comment: reply || undefined });

  return (
    <View style={{ gap: 16 }}>
      {editing ? (
        <View style={{ gap: 8 }}>
          <Field theme={theme} label="Title" initial={draft.title} onChange={(title) => setDraft((d) => ({ ...d, title }))} />
          <Field theme={theme} label="Description (Markdown)" initial={draft.description} multiline onChange={(description) => setDraft((d) => ({ ...d, description }))} />
          <Field theme={theme} label="Acceptance criteria (Markdown)" initial={draft.acceptance} multiline onChange={(acceptance) => setDraft((d) => ({ ...d, acceptance }))} />
          {sub ? null : (
            <Field theme={theme} label="Labels, separated by commas" initial={draft.labels} onChange={(labels) => setDraft((d) => ({ ...d, labels }))} />
          )}
          <View style={row}>
            <Button theme={theme} selected label="Save" onPress={save} />
            <Button theme={theme} label="Discard" onPress={() => setEditing(false)} />
          </View>
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Text style={heading}>{task.title}</Text>
          {task.labels.length ? <Text style={muted}>{task.labels.join(" · ")}</Text> : null}
          <View style={row}>
            <Button theme={theme} label="Edit" onPress={() => setEditing(true)} />
          </View>
        </View>
      )}

      {attention ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 2, borderColor: theme.colors.statusWarning }}>
          <Text style={text}>⚠ {attention.message}</Text>
          <Field key={sent} theme={theme} label="Reply or instructions" onChange={setReply} />
          <View style={row}>
            {attention.reason !== "awaiting_merge" && attention.reason !== "permission" ? (
              <Button theme={theme} selected label="Answer and resume" onPress={() => used(act("task.attention.answer", { key, text: reply }))} />
            ) : null}
            {retryable ? <Button theme={theme} label="Retry" onPress={() => resolve("retry")} /> : null}
            {attention.reason === "awaiting_merge" ? (
              <Button theme={theme} label="Send back to rework" onPress={() => used(resolve("rework"))} />
            ) : null}
            <Button theme={theme} label="Send back to To Do" onPress={() => resolve("todo")} />
            <Button theme={theme} danger label="Cancel task" onPress={() => resolve("cancel")} />
          </View>
        </View>
      ) : null}

      {task.status === "in_review" && !attention && task.execution?.attachment?.role !== "reviewer" ? (
        <Section theme={theme} title="Review">
          <Text style={muted}>
            Review the pull request yourself. Merge it to finish the task, or say what to change.
          </Text>
          <Field key={sent} theme={theme} label="What should change?" multiline onChange={setReply} />
          <View style={row}>
            <Button theme={theme} label="Send back to rework" onPress={() => used(resolve("rework"))} />
          </View>
        </Section>
      ) : null}

      {task.status === "proposed" ? (
        <Section theme={theme} title="Proposal">
          <Text style={text}>{task.proposal?.rationale}</Text>
          <Text style={muted}>Accept or dismiss it under Proposals.</Text>
        </Section>
      ) : (
        <Section theme={theme} title="Status">
          <View style={row}>
            {statuses.map((status) => (
              <Button
                key={status}
                theme={theme}
                label={STATUS[status].label}
                selected={task.status === status}
                disabled={!!task.blocked[status]}
                onPress={() => act("task.set_status", { key, status })}
              />
            ))}
          </View>
          {[...new Set(Object.values(task.blocked))]
            .filter((why) => why.startsWith("The engine") || why.startsWith("A task with a PR"))
            .map((why) => (
              <Text key={why} style={muted}>{why}</Text>
            ))}
        </Section>
      )}

      <Section theme={theme} title="Priority">
        <View style={row}>
          {PRIORITIES.map((priority: Priority) => (
            <Button key={priority} theme={theme} label={priority} selected={task.priority === priority} onPress={() => act("task.update", { key, priority })} />
          ))}
        </View>
      </Section>

      {editing ? null : (
        <>
          <Section theme={theme} title="Description">
            {task.description ? <Markdown>{task.description}</Markdown> : <Text style={muted}>None</Text>}
          </Section>
          <Section theme={theme} title="Acceptance criteria">
            {task.acceptance ? <Markdown>{task.acceptance}</Markdown> : <Text style={muted}>None. A reviewer would rely on the description alone.</Text>}
          </Section>
        </>
      )}

      <Section theme={theme} title="Depends on">
        {task.dependsOn.map((other) => (
          <View key={other} style={row}>
            <Pressable accessibilityRole="link" onPress={() => props.onOpen(other)}>
              <Text style={text}>
                {other}
                {task.waitingOn.includes(other) ? " (open)" : " (done)"}
              </Text>
            </Pressable>
            <Button theme={theme} label="Remove" onPress={() => act("task.depends.remove", { key, on: [other] })} />
          </View>
        ))}
        <Field key={sent} theme={theme} label="Add a task key, then press Enter" onChange={setDependency}
          onSubmit={() => used(act("task.depends.add", { key, on: [dependency.trim()] }))} />
        {task.blocks.length ? <Text style={muted}>Blocks {task.blocks.join(", ")}</Text> : null}
      </Section>

      {sub ? (
        <Button theme={theme} label={`Part of ${task.parent}`} onPress={() => props.onOpen(task.parent!)} />
      ) : (
        <Section theme={theme} title="Sub-tasks">
          {task.subtasks.map((item) => (
            <View key={item.id} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Check theme={theme} label={`${item.key} done`} checked={item.status === "done"}
                onPress={() => act("task.set_status", { key: item.id, status: item.status === "done" ? "todo" : "done" })} />
              <Pressable accessibilityRole="link" style={{ flex: 1 }} onPress={() => props.onOpen(item.id)}>
                <Text style={[text, item.status === "cancelled" ? { textDecorationLine: "line-through" } : null]}>
                  <Text style={muted}>{item.key} </Text>
                  {item.title}
                </Text>
              </Pressable>
            </View>
          ))}
          {task.status === "done" || task.status === "cancelled" ? null : (
            <Field key={sent} theme={theme} label="Add a sub-task, then press Enter" onChange={setSubtask}
              onSubmit={() => used(act("task.create", { title: subtask, parent: key }))} />
          )}
        </Section>
      )}

      {sub ? null : (
        <Section theme={theme} title="Agent presets">
          {(["developerPreset", "reviewerPreset"] as const).map((field) => (
            <View key={field} style={row}>
              <Text style={[muted, { width: 70 }]}>{field === "developerPreset" ? "Developer" : "Reviewer"}</Text>
              <Button theme={theme} label="Default" selected={!task[field]} onPress={() => act("task.update", { key, [field]: null })} />
              {presets.data?.map((p) => (
                <Button key={p.id} theme={theme} label={p.name} selected={task[field] === p.name} onPress={() => act("task.update", { key, [field]: p.name })} />
              ))}
            </View>
          ))}
        </Section>
      )}

      {sub ? null : (
        <Section theme={theme} title="Agent">
          <Text style={muted}>
            {task.execution?.attachment
              ? `${task.execution.attachment.role} attached${task.execution.attachment.adopted ? ", adopted" : ""}`
              : "No agent attached"}
          </Text>
          {task.execution?.attachment && task.execution.attachment.provisioned !== false && navigation ? (
            <Button theme={theme} label="Open agent" onPress={() => navigation.openAgent({ agentId: task.execution!.attachment!.session })} />
          ) : null}
          {task.execution?.attachment ? <Button theme={theme} label="Detach" onPress={() => act("task.detach", { key })} /> : null}
          {task.execution?.branch ? <Text style={muted}>Branch {task.execution.branch}</Text> : null}
          {task.prUrl ? <ExternalLink href={task.prUrl}>Pull request</ExternalLink> : null}
        </Section>
      )}

      <Section theme={theme} title="Comments">
        {task.comments.map((c) => (
          <View key={c.id} style={{ gap: 2 }}>
            <Text style={muted}>{who(c.author)} · {when(c.createdAt)}</Text>
            <Text style={text}>{c.text}</Text>
          </View>
        ))}
        <Field key={sent} theme={theme} label="Write a comment" multiline onChange={setComment} />
        <View style={row}>
          <Button theme={theme} label="Comment" onPress={() => used(act("task.comment.add", { key, text: comment }))} />
        </View>
      </Section>

      <Section theme={theme} title="Activity">
        {task.activity.map((entry, i) => (
          <Text key={i} style={muted}>
            {when(entry.at)} · {who(entry.actor)} {entry.kind.replace(/_/g, " ")} {entry.detail}
          </Text>
        ))}
      </Section>
    </View>
  );
}
