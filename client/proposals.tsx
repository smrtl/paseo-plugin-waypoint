// Suggested follow-up work waiting for a person to decide (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import { Heading, since } from "./attention";
import type { Act, Item } from "./data";
import { Button, Check, Dropdown, Field, styles } from "./ui";

export function Proposals(props: { theme: PluginTheme; tasks: Item[]; act: Act; onOpen(id: string): void }) {
  const { theme, act } = props;
  const { muted, row } = styles(theme);
  const [selected, setSelected] = useState<string[]>([]);
  const proposals = props.tasks
    .filter((t) => t.status === "proposed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const chosen = proposals.filter((t) => selected.includes(t.id));

  async function each(run: (task: Item) => Promise<unknown>) {
    for (const task of chosen) await run(task);
    setSelected([]);
  }

  if (!proposals.length) return <Text style={muted}>No proposals to look at.</Text>;
  return (
    <View style={{ gap: 12 }}>
      {chosen.length ? (
        <View style={row}>
          <Button
            theme={theme}
            selected
            label={`Accept ${chosen.length} to backlog`}
            onPress={() => each((t) => act("task.accept", { key: t.id, to: "backlog" }))}
          />
          <Button
            theme={theme}
            danger
            label={`Dismiss ${chosen.length}`}
            onPress={() => each((t) => act("task.dismiss", { key: t.id }))}
          />
        </View>
      ) : null}
      {proposals.map((task) => (
        <Proposal
          key={task.id}
          theme={theme}
          task={task}
          act={act}
          checked={selected.includes(task.id)}
          onCheck={() =>
            setSelected((s) => (s.includes(task.id) ? s.filter((id) => id !== task.id) : [...s, task.id]))
          }
          onOpen={() => props.onOpen(task.id)}
        />
      ))}
    </View>
  );
}

function Proposal(props: {
  theme: PluginTheme;
  task: Item;
  act: Act;
  checked: boolean;
  onCheck(): void;
  onOpen(): void;
}) {
  const { theme, task, act } = props;
  const { text, muted, row } = styles(theme);
  const [mode, setMode] = useState<"accept" | "dismiss" | null>(null);
  // What the form started from, as the task can be edited beside it.
  const [was, setWas] = useState({ title: task.title, acceptance: task.acceptance });
  const [title, setTitle] = useState(task.title);
  /** Null until chosen, so that one changed elsewhere is kept. */
  const [priority, setPriority] = useState<Priority | null>(null);
  const [acceptance, setAcceptance] = useState(task.acceptance);
  const [reason, setReason] = useState("");
  const edit = () => {
    setWas({ title: task.title, acceptance: task.acceptance });
    setTitle(task.title);
    setPriority(null);
    setAcceptance(task.acceptance);
    setMode("accept");
  };
  const accept = (to: "backlog" | "todo") =>
    act("task.accept", { key: task.id, to, title, priority: priority ?? undefined, acceptance, was });

  return (
    <View style={{ gap: 12, padding: 12, borderRadius: 8, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Check theme={theme} label={`Select ${task.key}`} checked={props.checked} onPress={props.onCheck} />
        <Pressable accessibilityRole="button" style={{ flex: 1, gap: 8 }} onPress={props.onOpen}>
          <Heading theme={theme} taskKey={task.key} age={`${since(task.createdAt)} ago`} title={task.title} />
          <Text style={text}>{task.proposal?.rationale}</Text>
          <Text style={muted}>
            {task.project.name} · {task.priority}
            {task.proposal?.sourceTask ? ` · from ${task.proposal.sourceTask}` : ""}
            {task.proposal?.similar.length ? ` · similar to ${task.proposal.similar.join(", ")}` : ""}
          </Text>
        </Pressable>
      </View>
      {mode === "accept" ? (
        <View style={{ gap: 8 }}>
          <Field theme={theme} label="Title" initial={title} onChange={setTitle} />
          <Field theme={theme} label="Acceptance criteria" initial={acceptance} onChange={setAcceptance} multiline />
          <View style={row}>
            <Text style={muted}>Priority</Text>
            <Dropdown<Priority>
              theme={theme}
              label="Priority"
              value={priority ?? task.priority}
              options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              onChange={setPriority}
            />
          </View>
          <View style={row}>
            <Button theme={theme} selected label="Accept to backlog" onPress={() => accept("backlog")} />
            <Button theme={theme} label="Accept to To Do" onPress={() => accept("todo")} />
            <Button theme={theme} label="Cancel" onPress={() => setMode(null)} />
          </View>
        </View>
      ) : mode === "dismiss" ? (
        <View style={{ gap: 8 }}>
          <Field theme={theme} label="Reason (optional)" onChange={setReason} />
          <View style={row}>
            <Button theme={theme} danger label="Dismiss" onPress={() => act("task.dismiss", { key: task.id, reason })} />
            <Button theme={theme} label="Cancel" onPress={() => setMode(null)} />
          </View>
        </View>
      ) : (
        <View style={row}>
          <Button theme={theme} label="Accept…" onPress={edit} />
          <Button theme={theme} label="Dismiss…" onPress={() => setMode("dismiss")} />
        </View>
      )}
    </View>
  );
}
