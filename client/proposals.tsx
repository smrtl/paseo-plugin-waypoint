// Suggested follow-up work waiting for a person to decide (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import { previewOf } from "../shared/core/questions";
import { since } from "./attention";
import type { Act, Item } from "./data";
import { Entries, Entry, Facts, Picking } from "./entry";
import { Button, Check, Dropdown, Field, styles, TextButton } from "./ui";

export function Proposals(props: {
  theme: PluginTheme;
  tasks: Item[];
  act: Act;
  /** The task in the task panel. */
  selected: string | null;
  compact: boolean;
  onOpen(id: string): void;
  onClose(): void;
}) {
  const { theme, act } = props;
  const [selected, setSelected] = useState<string[]>([]);
  const proposals = props.tasks
    .filter((t) => t.status === "proposed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const chosen = proposals.filter((t) => selected.includes(t.id));

  async function each(run: (task: Item) => Promise<unknown>) {
    for (const task of chosen) await run(task);
    setSelected([]);
  }

  if (!proposals.length) return null;
  return (
    <Entries
      theme={theme}
      title="Proposals"
      count={proposals.length}
      actions={
        <Picking theme={theme} total={proposals.length} picked={chosen.length} onAll={() => setSelected(proposals.map((t) => t.id))} onNone={() => setSelected([])}>
          <TextButton theme={theme} muted icon="ArrowRight" label={`Accept ${chosen.length} to backlog`} onPress={() => each((t) => act("task.accept", { key: t.id, to: "backlog" }))} />
          <TextButton theme={theme} muted icon="X" label={`Dismiss ${chosen.length}`} onPress={() => each((t) => act("task.dismiss", { key: t.id }))} />
        </Picking>
      }
    >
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
          selected={props.selected === task.id}
          compact={props.compact}
          onOpen={() => props.onOpen(task.id)}
          onClose={props.onClose}
        />
      ))}
    </Entries>
  );
}

function Proposal(props: {
  theme: PluginTheme;
  task: Item;
  act: Act;
  checked: boolean;
  onCheck(): void;
  selected: boolean;
  compact: boolean;
  onOpen(): void;
  onClose(): void;
}) {
  const { theme, task, act } = props;
  const { muted, row } = styles(theme);
  const [unfolded, setUnfolded] = useState(false);
  // What is in the task panel is not shown twice.
  const open = unfolded && !props.selected;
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
    <Entry
      theme={theme}
      lead={<Check theme={theme} label={`Select ${task.key}`} checked={props.checked} onPress={props.onCheck} />}
      title={task.title}
      age={since(task.createdAt)}
      meta={
        <>
          {task.key} · <Facts theme={theme} priority={task.priority} labels={task.labels} />
        </>
      }
      preview={previewOf(task.proposal?.rationale ?? "")}
      open={open}
      selected={props.selected}
      compact={props.compact}
      onPress={() => {
        if (props.selected) props.onClose();
        setUnfolded(!open);
      }}
    >
      <TextButton theme={theme} muted icon="PanelRight" label="Open task" onPress={props.onOpen} />
      {task.proposal?.rationale ? <Markdown>{task.proposal.rationale}</Markdown> : null}
      <Text style={muted}>
        {task.project.name}
        {task.proposal?.sourceTask ? ` · from ${task.proposal.sourceTask}` : ""}
        {task.proposal?.similar.length ? ` · similar to ${task.proposal.similar.join(", ")}` : ""}
      </Text>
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
    </Entry>
  );
}
