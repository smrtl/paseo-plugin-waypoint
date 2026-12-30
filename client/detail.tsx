// Everything about one task (spec 11.5). A side panel when wide, a full page when narrow.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ExternalLink, Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, STATUSES, SUBTASK_STATUSES, type Actor, type Priority } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import { RPC } from "../shared/rpc";
import type { TaskDetail } from "../shared/views";
import { usePresets, useTasks, type Act } from "./data";
import { Editable } from "./editable";
import { Button, Check, Dropdown, Field, IconButton, priorityColor, Section, STATUS, statusColor, styles } from "./ui";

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
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={muted}>{query.data?.key}</Text>
        <IconButton theme={theme} icon="X" label="Close task" onPress={props.onClose} />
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
  const [tab, setTab] = useState<"comments" | "activity">("comments");
  // Bumped to empty the one-line inputs after they are used.
  const [sent, setSent] = useState(0);
  const [comment, setComment] = useState("");
  const [subtask, setSubtask] = useState("");
  const [reply, setReply] = useState("");
  const key = task.id;
  const project = props.projects.find((p) => task.key.startsWith(`${p.prefix}-`));
  const presets = usePresets(project?.id ?? "");
  const siblings = useTasks(project ? [project] : []).tasks;
  const sub = !!task.parent;

  const save = async (patch: { title?: string; description?: string; acceptance?: string; labels?: string[] }) =>
    !!(await act("task.update", { key, ...patch }));
  const used = async (result: Promise<unknown>) => {
    if (await result) setSent((n) => n + 1);
  };

  const statuses = (sub ? SUBTASK_STATUSES : STATUSES).filter((s) => s !== "proposed");
  const attention = task.attention;
  const retryable = attention && !["question", "permission", "max_rounds", "awaiting_merge", "other"].includes(attention.reason);
  const resolve = (action: "retry" | "rework" | "todo" | "cancel") =>
    act("task.attention.resolve", { key, action, comment: reply || undefined });
  // A task waits only for tasks at its own level.
  const candidates = siblings.filter(
    (t) =>
      t.id !== task.id &&
      t.parent === task.parent &&
      t.status !== "cancelled" &&
      t.status !== "proposed" &&
      !task.dependsOn.includes(t.key),
  );

  return (
    <View style={{ gap: 14 }}>
      <Editable theme={theme} label="Title" value={task.title} textStyle={heading} onSave={(title) => save({ title })}>
        <Text style={heading}>{task.title}</Text>
      </Editable>

      <View style={[row, { gap: 16 }]}>
        {task.status === "proposed" ? (
          <Text style={muted}>Proposed</Text>
        ) : (
          <Dropdown
            theme={theme}
            label="Status"
            value={task.status}
            options={statuses.map((status) => ({
              value: status,
              label: STATUS[status].label,
              icon: STATUS[status].icon,
              color: statusColor(theme, status),
              blocked: status === task.status ? undefined : task.blocked[status],
            }))}
            onChange={(status) => act("task.set_status", { key, status })}
          />
        )}
        <Dropdown<Priority>
          theme={theme}
          label="Priority"
          value={task.priority}
          options={PRIORITIES.map((p) => ({ value: p, label: p, icon: "Signal", color: priorityColor(theme, p) }))}
          onChange={(priority) => act("task.update", { key, priority })}
        />
        {task.phase && !attention ? <Text style={muted}>{task.phase.name.replace(/_/g, " ")}</Text> : null}
      </View>

      {sub ? null : (
        <Editable
          theme={theme}
          label="Labels, separated by commas"
          value={task.labels.join(", ")}
          textStyle={text}
          onSave={(value) => save({ labels: value.split(",").map((l) => l.trim()).filter(Boolean) })}
        >
          <View style={row}>
            {task.labels.map((label) => (
              <Text key={label} style={[muted, { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 4, paddingHorizontal: 6 }]}>
                {label}
              </Text>
            ))}
            {task.labels.length ? null : <Text style={muted}>No labels</Text>}
          </View>
        </Editable>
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
      ) : null}

      <Section theme={theme} title="Description">
        <Editable theme={theme} label="Description (Markdown)" value={task.description} multiline textStyle={text} startEditing={props.editing} onSave={(description) => save({ description })}>
          {task.description ? <Markdown>{task.description}</Markdown> : <Text style={muted}>None. Press twice to add one.</Text>}
        </Editable>
      </Section>
      <Section theme={theme} title="Acceptance criteria">
        <Editable theme={theme} label="Acceptance criteria (Markdown)" value={task.acceptance} multiline textStyle={text} onSave={(acceptance) => save({ acceptance })}>
          {task.acceptance ? <Markdown>{task.acceptance}</Markdown> : <Text style={muted}>None. A reviewer would rely on the description alone.</Text>}
        </Editable>
      </Section>

      <Section theme={theme} title="Depends on">
        {task.dependsOn.map((other) => (
          <View key={other} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Icon
              name={task.waitingOn.includes(other) ? "Circle" : "CircleCheck"}
              size={14}
              color={task.waitingOn.includes(other) ? theme.colors.foregroundMuted : theme.colors.statusSuccess}
            />
            <Pressable accessibilityRole="link" style={{ flex: 1 }} onPress={() => props.onOpen(other)}>
              <Text style={text} numberOfLines={1}>
                <Text style={muted}>{other} </Text>
                {siblings.find((t) => t.key === other)?.title}
              </Text>
            </Pressable>
            <IconButton theme={theme} icon="X" label={`Stop waiting for ${other}`} onPress={() => act("task.depends.remove", { key, on: [other] })} />
          </View>
        ))}
        <TaskPicker theme={theme} tasks={candidates} onPick={(other) => act("task.depends.add", { key, on: [other] })} />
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
        <Section theme={theme} title="Agent">
          <View style={[row, { gap: 16 }]}>
            {(["developerPreset", "reviewerPreset"] as const).map((field) => {
              const role = field === "developerPreset" ? "Developer" : "Reviewer";
              const fallback = field === "developerPreset" ? project?.defaultDeveloperPreset : project?.defaultReviewerPreset;
              return (
                <View key={field} style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
                  <Text style={muted}>{role}</Text>
                  <Dropdown<string>
                    theme={theme}
                    label={`${role} preset`}
                    muted
                    value={task[field] ?? ""}
                    options={[
                      { value: "", label: `Default (${fallback})` },
                      ...(presets.data ?? []).map((p) => ({ value: p.name, label: p.name })),
                    ]}
                    onChange={(name) => act("task.update", { key, [field]: name || null })}
                  />
                </View>
              );
            })}
          </View>
          <Text style={muted}>
            {task.execution?.attachment
              ? `${task.execution.attachment.role} attached${task.execution.attachment.adopted ? ", adopted" : ""}`
              : "No agent attached"}
            {task.execution?.branch ? ` · ${task.execution.branch}` : ""}
          </Text>
          <View style={row}>
            {task.execution?.attachment && task.execution.attachment.provisioned !== false && navigation ? (
              <Button theme={theme} label="Open agent" onPress={() => navigation.openAgent({ agentId: task.execution!.attachment!.session })} />
            ) : null}
            {task.execution?.attachment ? <Button theme={theme} label="Detach" onPress={() => act("task.detach", { key })} /> : null}
            {task.prUrl ? <ExternalLink href={task.prUrl}>Pull request</ExternalLink> : null}
          </View>
        </Section>
      )}

      <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 20, borderBottomWidth: 1, borderColor: theme.colors.border }}>
        {(["comments", "activity"] as const).map((t) => (
          <Pressable
            key={t}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === t }}
            onPress={() => setTab(t)}
            style={{ paddingVertical: 8, marginBottom: -1, borderBottomWidth: 2, borderColor: tab === t ? theme.colors.foreground : "transparent" }}
          >
            <Text style={[text, { color: tab === t ? theme.colors.foreground : theme.colors.foregroundMuted, fontWeight: tab === t ? "600" : "400" }]}>
              {t === "comments" ? `Comments${task.comments.length ? ` (${task.comments.length})` : ""}` : "Activity"}
            </Text>
          </Pressable>
        ))}
      </View>
      {tab === "comments" ? (
        <View style={{ gap: 12 }}>
          <Field key={sent} theme={theme} label="Write a comment" multiline onChange={setComment} />
          {comment.trim() ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button
                theme={theme}
                selected
                label="Comment"
                onPress={async () => {
                  if (await act("task.comment.add", { key, text: comment })) {
                    setComment("");
                    setSent((n) => n + 1);
                  }
                }}
              />
            </View>
          ) : null}
          {[...task.comments].reverse().map((c) => (
            <View key={c.id} style={{ gap: 2 }}>
              <Text style={muted}>{who(c.author)} · {when(c.createdAt)}</Text>
              <Text style={text}>{c.text}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={{ gap: 6 }}>
          {[...task.activity].reverse().map((entry, i) => (
            <Text key={i} style={muted}>
              {when(entry.at)} · {who(entry.actor)} {entry.kind.replace(/_/g, " ")} {entry.detail}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

/** Finds a task by key or words of its title. Enter takes the first match. */
function TaskPicker(props: {
  theme: PluginTheme;
  tasks: { id: string; key: string; title: string }[];
  onPick(key: string): void;
}) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const matches = wanted
    ? props.tasks.filter((t) => `${t.key} ${t.title}`.toLowerCase().includes(wanted)).slice(0, 6)
    : [];
  const pick = (key: string) => {
    setQuery("");
    props.onPick(key);
  };
  return (
    <View style={{ gap: 2 }}>
      <TextInput
        accessibilityLabel="Add a task this one waits for"
        placeholder="Add a task: type its key or title"
        placeholderTextColor={theme.colors.foregroundMuted}
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => matches[0] && pick(matches[0].key)}
        style={[text, { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 6, padding: 8 }]}
      />
      {wanted ? (
        <View style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, padding: 4, backgroundColor: theme.colors.surface1 }}>
          {matches.map((t) => (
            <Pressable key={t.id} accessibilityRole="button" onPress={() => pick(t.key)} style={{ padding: 6 }}>
              <Text style={text} numberOfLines={1}>
                <Text style={muted}>{t.key} </Text>
                {t.title}
              </Text>
            </Pressable>
          ))}
          {matches.length ? null : <Text style={[muted, { padding: 6 }]}>No task matches</Text>}
        </View>
      ) : null}
    </View>
  );
}
