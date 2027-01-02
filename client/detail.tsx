// Everything about one task (spec 11.5). A side panel when wide, a full page when narrow.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { useContext, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, STATUSES, SUBTASK_STATUSES, type Actor, type Priority, type Status } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import type { Input } from "../shared/operations";
import type { TaskDetail } from "../shared/views";
import { AttentionBox, since, type Navigation } from "./attention";
import { usePresets, useTask, useTasks, type Act } from "./data";
import { Editable } from "./editable";
import { useKept } from "./kept";
import { FormScroll } from "./keyboard";
import { resetTime } from "./limits";
import { PullRequestRow } from "./links";
import { prLines } from "./marks";
import { canForceDone, confirmation, forceDoneConfirmation } from "./moves";
import { ProposalBody } from "./proposals";
import { Replaced, type Move } from "./undo";
import { phaseColor, priorityColor, statusColor } from "./colors";
import { Button, Check, Confirm, Dropdown, Field, IconButton, PHASE, PRIORITY_ICON, Section, STATUS, styles, TextButton } from "./ui";

/** The border and padding of an editable text's box, which does not show until pointed at. */
const EDITABLE = 7;

/** What the taller lines of Markdown add above its first one. */
const MARKDOWN = 3;

/** Room in the agent rows for their buttons to be named. */
const ROOMY = 400;

const who = (actor: Actor) => (actor.kind === "person" ? actor.name : actor.kind);
const when = (iso: string) => new Date(iso).toLocaleString();

export function Detail(props: {
  theme: PluginTheme;
  id: string;
  projects: ProjectRecord[];
  act: Act;
  move: Move;
  editing: boolean;
  navigation?: Navigation;
  onOpen(id: string): void;
  onClose(): void;
  margin: number;
}) {
  const { theme, id, act, margin } = props;
  const query = useTask(id);
  const { muted, error } = styles(theme);
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View
        style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: margin, paddingVertical: 8, borderBottomWidth: 1, borderColor: theme.colors.border }}
      >
        <Text style={muted}>{query.data?.key}</Text>
        <IconButton theme={theme} icon="X" label="Close task" onPress={props.onClose} />
      </View>
      {/* Less above: the title box has room of its own over its text. */}
      <FormScroll contentContainerStyle={{ padding: margin, paddingTop: margin - EDITABLE - 3, gap: 18 }}>
        {query.error ? <Text style={error}>{query.error.message}</Text> : null}
        {query.data ? (
          <Body key={query.data.id} {...props} task={query.data} act={act} />
        ) : query.isPending ? (
          <Text style={muted}>Loading…</Text>
        ) : null}
      </FormScroll>
    </View>
  );
}

/** The text of one input, kept under a name until it is used. `turn` is its key: a new one empties what the input shows. */
function useDraft(name: string) {
  const [value, set] = useKept(name, "");
  const [turn, setTurn] = useState(0);
  const clear = () => {
    set("");
    setTurn((n) => n + 1);
  };
  return { value, set, turn, clear };
}

function Body(props: {
  theme: PluginTheme;
  task: TaskDetail;
  projects: ProjectRecord[];
  act: Act;
  move: Move;
  editing: boolean;
  navigation?: Navigation;
  onOpen(id: string): void;
}) {
  const { theme, task, act, navigation } = props;
  const { text, muted, heading, row } = styles(theme);
  const [tab, setTab] = useState<"comments" | "activity">("comments");
  const [roomy, setRoomy] = useState(false);
  const comment = useDraft(`comment ${task.id}`);
  const subtask = useDraft(`subtask ${task.id}`);
  const reply = useDraft(`rework ${task.id}`);
  const [moving, setMoving] = useState<Status | null>(null);
  const key = task.id;
  const project = props.projects.find((p) => task.key.startsWith(`${p.prefix}-`));
  const presets = usePresets();
  const siblings = useTasks(project ? [project] : []).tasks;
  const sub = !!task.parent;

  const save = async (patch: Omit<Input<"task.update">, "key">) => !!(await act("task.update", { key, ...patch }));
  const used = async (draft: { clear(): void }, result: Promise<unknown>) => {
    if (await result) draft.clear();
  };
  // Without a project it is not known whether automation runs, so the move is taken to be final.
  const moveTask = (moved: TaskDetail["subtasks"][number], status: Status, closePr?: boolean) =>
    props.move([{ ...moved, project: project ?? { id: "", automation: "running" } }], status, closePr);
  const move = (status: Status, closePr?: boolean) => moveTask(task, status, closePr);
  // Gone once the reason is, such as when the agent was detached meanwhile.
  const asked = moving && moving !== task.status && !task.blocked[moving] ? confirmation(task, moving) : null;
  const [forcing, setForcing] = useState(false);
  const replaced = useContext(Replaced);
  // Creating the workspace and the agent takes a while.
  const [starting, setStarting] = useState(false);
  const start = async () => {
    setStarting(true);
    await act("task.run", { key });
    setStarting(false);
  };

  const statuses = (sub ? SUBTASK_STATUSES : STATUSES).filter((s) => s !== "proposed");
  const attention = task.attention;
  const resolve = (action: "rework") => act("task.attention.resolve", { key, action, comment: reply.value || undefined });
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
    <View style={{ gap: 18 }}>
      <Editable theme={theme} label="Title" value={task.title} textStyle={heading} onSave={(title, was) => save({ title, was: { title: was } })}>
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
            onChange={(status) => {
              if (confirmation(task, status)) return setMoving(status);
              setMoving(null);
              void move(status);
            }}
          />
        )}
        <Dropdown<Priority>
          theme={theme}
          label="Priority"
          value={task.priority}
          options={PRIORITIES.map((p) => ({ value: p, label: p, icon: PRIORITY_ICON[p], color: priorityColor(theme, p) }))}
          onChange={(priority) => act("task.update", { key, priority })}
        />
        {task.hold ? (
          <>
            <Text style={muted}>
              Waiting for {task.hold.preset} · {task.hold.reason} until {resetTime(task.hold.until)}
            </Text>
            <TextButton
              theme={theme}
              muted
              icon="Play"
              label="Try now"
              onPress={() => (task.hold!.own ? act("task.release", { key }) : act("preset.release", { name: task.hold!.preset }))}
            />
          </>
        ) : task.phase ? (
          <PhaseLine theme={theme} task={task} navigation={navigation} starting={starting} onRun={start} />
        ) : null}
      </View>

      {asked ? (
        <Confirm
          theme={theme}
          {...asked}
          title={`Move ${task.key} to ${STATUS[moving!].label}?`}
          action="Move"
          onConfirm={(closePr) => {
            void move(moving!, closePr);
            setMoving(null);
          }}
          onKeep={() => setMoving(null)}
        />
      ) : null}

      {attention ? <AttentionBox key={attention.since} theme={theme} task={task} act={act} /> : null}

      {sub ? null : (
        <Section theme={theme} title="Labels" inset={EDITABLE}>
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
            {task.labels.length ? null : <Text style={muted}>None. Press to add some.</Text>}
          </View>
        </Editable>
        </Section>
      )}

      {task.status === "in_review" && !attention && task.execution?.attachment?.role !== "reviewer" ? (
        <Section theme={theme} title="Review">
          <Text style={muted}>
            No reviewer is on this yet. One starts while automation is running, or with Run under Agent. You can also
            review the {task.prUrl ? "pull request" : "branch"} yourself: merge it to finish the task, or say what to change.
          </Text>
          <Field key={reply.turn} theme={theme} label="What should change?" multiline initial={reply.value} onChange={reply.set} />
          <View style={row}>
            <Button theme={theme} label="Send back to rework" onPress={() => used(reply, resolve("rework"))} />
          </View>
        </Section>
      ) : null}

      {task.status === "proposed" ? (
        <Section theme={theme} title="Proposal">
          <View style={{ gap: 12 }}>
            <ProposalBody theme={theme} task={task} project={project?.name ?? ""} act={act} />
          </View>
        </Section>
      ) : null}

      <Section theme={theme} title="Description" inset={EDITABLE + (task.description ? MARKDOWN : 0)}>
        <Editable theme={theme} label="Description (Markdown)" value={task.description} multiline textStyle={text} startEditing={props.editing} onSave={(description, was) => save({ description, was: { description: was } })}>
          {task.description ? <Markdown>{task.description}</Markdown> : <Text style={muted}>None. Press to add one.</Text>}
        </Editable>
      </Section>
      <Section theme={theme} title="Acceptance criteria" inset={EDITABLE + (task.acceptance ? MARKDOWN : 0)}>
        <Editable theme={theme} label="Acceptance criteria (Markdown)" value={task.acceptance} multiline textStyle={text} onSave={(acceptance, was) => save({ acceptance, was: { acceptance: was } })}>
          {task.acceptance ? <Markdown>{task.acceptance}</Markdown> : <Text style={muted}>None. A reviewer would rely on the description alone.</Text>}
        </Editable>
      </Section>

      <Section theme={theme} title="Depends on">
        {task.dependsOn.map((other) => (
          <View key={other} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Icon
              name={task.waitingOn.includes(other) ? "Circle" : "CircleCheck"}
              size={14}
              color={task.waitingOn.includes(other) ? theme.colors.foregroundMuted : statusColor(theme, "done")}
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
                onPress={() => moveTask(item, item.status === "done" ? "todo" : "done")} />
              <Pressable accessibilityRole="link" style={{ flex: 1 }} onPress={() => props.onOpen(item.id)}>
                <Text style={[text, item.status === "cancelled" ? { textDecorationLine: "line-through" } : null]}>
                  <Text style={muted}>{item.key} </Text>
                  {item.title}
                </Text>
              </Pressable>
            </View>
          ))}
          {task.status === "done" || task.status === "cancelled" ? null : (
            <Field key={subtask.turn} theme={theme} label="Add a sub-task, then press Enter" initial={subtask.value} onChange={subtask.set}
              onSubmit={() => used(subtask, act("task.create", { title: subtask.value, parent: key }))} />
          )}
        </Section>
      )}

      {sub || !(task.execution?.branch || task.prUrl) ? null : (
        <Section theme={theme} title="Git">
          {task.execution?.branch ? (
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Icon name="GitBranch" size={14} color={theme.colors.foregroundMuted} />
              <Text selectable style={[muted, { flex: 1 }]}>
                {task.execution.branch}
              </Text>
            </View>
          ) : null}
          {task.prUrl ? <PullRequestRow theme={theme} url={task.prUrl} /> : null}
          {/* Under the address, clear of its icon. */}
          {prLines(task.pr).length ? (
            <View style={{ paddingLeft: 22, gap: 2 }}>
              {prLines(task.pr).map((line, i) => (
                <Text key={i} selectable style={muted}>
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
          {!canForceDone(task) ? null : (
            // No wider than its words, so that only they can be pressed.
            <View style={{ alignSelf: "flex-start" }}>
              <TextButton theme={theme} muted icon="CircleCheck" label="Force done" onPress={() => setForcing(true)} />
              {forcing ? (
                <Confirm
                  theme={theme}
                  {...forceDoneConfirmation(task)}
                  title={`Force ${task.key} to done?`}
                  action="Force done"
                  onConfirm={(closePr) => {
                    replaced();
                    void act("task.force-done", { key, closePr });
                    setForcing(false);
                  }}
                  onKeep={() => setForcing(false)}
                />
              ) : null}
            </View>
          )}
        </Section>
      )}

      {sub ? null : (
        <Section theme={theme} title="Agent" inset={6}>
          <View onLayout={(e) => setRoomy(e.nativeEvent.layout.width >= ROOMY)} style={{ gap: 6 }}>
          {(["developer", "reviewer"] as const).map((role) => {
            const field = role === "developer" ? "developerPreset" : "reviewerPreset";
            const label = role === "developer" ? "Developer" : "Reviewer";
            const fallback = role === "developer" ? project?.defaultDeveloperPreset : project?.defaultReviewerPreset;
            const attachment = task.execution?.attachment;
            const current = attachment?.role === role ? attachment : null;
            // The latest agent of this role, attached or not. One still being created cannot be opened.
            const latest = [...(task.execution?.sessions ?? [])]
              .reverse()
              .find((r) => r.role === role && (r.session !== attachment?.session || task.session !== null));
            const working = !!current && task.phase?.name === (role === "developer" ? "working" : "reviewing");
            return (
              <View key={role} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 28 }}>
                <Text style={[muted, { width: 72 }]} accessibilityLabel={working ? `${label}, working` : label}>
                  {label}
                  {working ? <Text style={{ color: statusColor(theme, "in_progress") }}> ●</Text> : null}
                </Text>
                <Dropdown<string>
                  theme={theme}
                  label={`${label} preset`}
                  muted
                  shrink
                  value={task[field] ?? ""}
                  options={[
                    { value: "", label: `Default (${fallback})` },
                    ...(presets.data ?? []).map((p) => ({ value: p.name, label: p.name })),
                  ]}
                  onChange={(name) => act("task.update", { key, [field]: name || null })}
                />
                <View style={{ flexGrow: 1 }} />
                {task.run?.role === role ? (
                  <TextButton theme={theme} icon="Play" label={starting ? "Starting…" : "Run"} disabled={starting || !!task.run.blocked} onPress={start} />
                ) : null}
                {current?.adopted ? <Text style={muted}>adopted</Text> : null}
                {latest && navigation ? (
                  <TextButton theme={theme} muted iconOnly={!roomy} icon="SquareArrowOutUpRight" label="Open" onPress={() => navigation.openAgent({ agentId: latest.session })} />
                ) : null}
                {/* Kept on both lines, so that Open stays in place. */}
                <View style={{ width: roomy ? muted.fontSize * 5.5 : muted.fontSize + 2 }}>
                  {current ? (
                    <TextButton theme={theme} muted iconOnly={!roomy} icon="Unlink" label="Detach" onPress={() => act("task.detach", { key })} />
                  ) : null}
                </View>
              </View>
            );
          })}
          {task.run?.blocked ? <Text style={muted}>{task.run.blocked}</Text> : null}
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
          <Field key={comment.turn} theme={theme} label="Write a comment" multiline initial={comment.value} onChange={comment.set} />
          {comment.value.trim() ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button
                theme={theme}
                selected
                label="Comment"
                onPress={() => used(comment, act("task.comment.add", { key, text: comment.value }))}
              />
            </View>
          ) : null}
          {[...task.comments].reverse().map((c) => (
            <View key={c.id} style={{ gap: 2 }}>
              <Text style={muted}>
                {who(c.author)} · {when(c.createdAt)}
                {c.review ? ` · review ${c.review.round}: ${c.review.verdict.replace("_", " ")}` : ""}
                {c.reviewRequest ? ` · asked for review ${c.reviewRequest.round}` : ""}
              </Text>
              <Text style={text}>{c.text}</Text>
              {c.reviewRequest?.responses.map((r) => (
                <Text key={r.findingId} style={muted}>
                  {r.findingId}: {r.outcome}
                  {r.reason ? `, ${r.reason}` : ""}
                </Text>
              ))}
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

/** Where a started task stands, shaped like its status and priority, with what can be done about it. */
function PhaseLine(props: {
  theme: PluginTheme;
  task: TaskDetail;
  navigation?: Navigation;
  starting: boolean;
  onRun(): void;
}) {
  const { theme, task, navigation } = props;
  const { text, muted } = styles(theme);
  const { name, round, maxRounds } = task.phase!;
  const full = name === "queued" ? task.run?.full : undefined;
  const session = task.session;
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }}>
        <Icon name={PHASE[name].icon} size={14} color={phaseColor(theme, name)} />
        <Text style={text}>
          {PHASE[name].label}
          {name === "reviewing" ? ` ${round}/${maxRounds}` : ""}
        </Text>
        {task.attention ? <Text style={muted}> · {since(task.attention.since)}</Text> : null}
        {full ? <Text style={muted}> · {full.active}/{full.max} agents busy</Text> : null}
      </View>
      {session && navigation ? (
        <TextButton theme={theme} muted icon="SquareArrowOutUpRight" label="Open session" onPress={() => navigation.openAgent({ agentId: session })} />
      ) : null}
      {name === "queued" && task.run && !task.run.blocked ? (
        <TextButton theme={theme} muted icon="Play" label={props.starting ? "Starting…" : "Run now"} disabled={props.starting} onPress={props.onRun} />
      ) : null}
    </>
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
