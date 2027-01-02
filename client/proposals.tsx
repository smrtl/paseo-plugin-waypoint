// Suggested follow-up work waiting for a person to decide (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { PRIORITIES, type Priority } from "../shared/core/model";
import { previewOf } from "../shared/core/questions";
import type { TaskSummary } from "../shared/views";
import { since } from "./attention";
import type { Act, Item } from "./data";
import { Entries, Entry, Facts, Picking } from "./entry";
import { forget, useKept } from "./kept";
import { Button, Check, Dropdown, Field, styles, TextButton } from "./ui";

export function Proposals(props: {
  theme: PluginTheme;
  tasks: Item[];
  act: Act;
  /** The task in the task panel. */
  selected: string | null;
  unfolds: boolean;
  compact: boolean;
  onOpen(id: string): void;
}) {
  const { theme, act } = props;
  const [selected, setSelected] = useState<string[]>([]);
  const proposals = props.tasks
    .filter((t) => t.status === "proposed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const chosen = proposals.filter((t) => selected.includes(t.id));

  async function each(run: (task: Item, more: boolean) => Promise<unknown>) {
    for (const [i, task] of chosen.entries()) await run(task, i < chosen.length - 1);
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
          <TextButton theme={theme} muted icon="ArrowRight" label={`Accept ${chosen.length} to backlog`} onPress={() => each((t, more) => act("task.accept", { key: t.id, to: "backlog" }, { more }))} />
          <TextButton theme={theme} muted icon="X" label={`Dismiss ${chosen.length}`} onPress={() => each((t, more) => act("task.dismiss", { key: t.id }, { more }))} />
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
          unfolds={props.unfolds}
          compact={props.compact}
          onOpen={() => props.onOpen(task.id)}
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
  unfolds: boolean;
  compact: boolean;
  onOpen(): void;
}) {
  const { theme, task, act } = props;
  const [unfolded, setUnfolded] = useKept(`proposal ${task.id} unfolded`, false);
  const open = unfolded && props.unfolds;

  return (
    <Entry
      theme={theme}
      lead={<Check theme={theme} label={`Select ${task.key}`} checked={props.checked} onPress={props.onCheck} />}
      leadPresses
      title={task.title}
      found={task.found}
      age={since(task.createdAt)}
      meta={
        <>
          {task.key} · <Facts theme={theme} priority={task.priority} labels={task.labels} />
        </>
      }
      preview={previewOf(task.proposal?.rationale ?? "")}
      open={open}
      unfolds={props.unfolds}
      selected={props.selected}
      compact={props.compact}
      onPress={() => (props.unfolds ? setUnfolded(!open) : props.onOpen())}
    >
      <TextButton theme={theme} muted icon="PanelRight" label="Open task" onPress={props.onOpen} />
      <ProposalBody theme={theme} task={task} project={task.project.name} act={act} />
    </Entry>
  );
}

/** What was typed over a text, and the text it started from. */
interface Edit {
  value: string;
  was: string;
}
const changed = (edit: Edit | null) => (edit && edit.value !== edit.was ? edit : null);

/** Why it is proposed, and the ways to decide. Used by the Inbox and the task panel, which share what is typed. */
export function ProposalBody(props: {
  theme: PluginTheme;
  task: Pick<TaskSummary, "id" | "title" | "acceptance" | "priority" | "proposal">;
  project: string;
  act: Act;
}) {
  const { theme, task, act } = props;
  const { muted, row } = styles(theme);
  const name = `proposal ${task.id}`;
  const [mode, setMode] = useKept<"accept" | "dismiss" | null>(`${name} mode`, null);
  // Null until typed in, so that what is changed on the task itself meanwhile is followed.
  const [title, setTitle] = useKept<Edit | null>(`${name} title`, null);
  /** Null until chosen, so that one changed elsewhere is kept. */
  const [priority, setPriority] = useKept<Priority | null>(`${name} priority`, null);
  const [acceptance, setAcceptance] = useKept<Edit | null>(`${name} acceptance`, null);
  const [reason, setReason] = useKept(`${name} reason`, "");
  const done = async (result: Promise<unknown>) => {
    if (await result) forget(`${name} `);
  };
  const edit = () => {
    setTitle(null);
    setPriority(null);
    setAcceptance(null);
    setMode("accept");
  };
  const accept = (to: "backlog" | "todo") =>
    done(
      act("task.accept", {
        key: task.id,
        to,
        title: changed(title)?.value,
        priority: priority ?? undefined,
        acceptance: changed(acceptance)?.value,
        was: { title: changed(title)?.was, acceptance: changed(acceptance)?.was },
      }),
    );

  return (
    <>
      {task.proposal?.rationale ? <Markdown>{task.proposal.rationale}</Markdown> : null}
      <Text style={muted}>
        {props.project}
        {task.proposal?.sourceTask ? ` · from ${task.proposal.sourceTask}` : ""}
        {task.proposal?.similar.length ? ` · similar to ${task.proposal.similar.join(", ")}` : ""}
      </Text>
      {mode === "accept" ? (
        <View style={{ gap: 8 }}>
          <Field theme={theme} label="Title" key={`title ${task.title}`} initial={title?.value ?? task.title} onChange={(value) => setTitle((edit) => ({ value, was: edit?.was ?? task.title }))} />
          <Field theme={theme} label="Acceptance criteria" key={`acceptance ${task.acceptance}`} initial={acceptance?.value ?? task.acceptance} onChange={(value) => setAcceptance((edit) => ({ value, was: edit?.was ?? task.acceptance }))} multiline />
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
          <Field theme={theme} label="Reason (optional)" initial={reason} onChange={setReason} />
          <View style={row}>
            <Button theme={theme} danger label="Dismiss" onPress={() => done(act("task.dismiss", { key: task.id, reason }))} />
            <Button theme={theme} label="Cancel" onPress={() => setMode(null)} />
          </View>
        </View>
      ) : (
        <View style={row}>
          <Button theme={theme} label="Accept…" onPress={edit} />
          <Button theme={theme} label="Dismiss…" onPress={() => setMode("dismiss")} />
        </View>
      )}
    </>
  );
}
