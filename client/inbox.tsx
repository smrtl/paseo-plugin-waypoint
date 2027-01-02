// Where a person has to act: tasks that need input, those ready to merge, then proposals (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { previewOf } from "../shared/core/questions";
import { AttentionBody, questionsOf, since, wanted, type Navigation } from "./attention";
import { attentionColors, needsInput, readyToMerge } from "./colors";
import type { Act, Item } from "./data";
import { Entries, Entry } from "./entry";
import { useKept } from "./kept";
import { TextLink } from "./links";
import { Proposals } from "./proposals";
import { styles, TextButton } from "./ui";

export function Inbox(props: {
  theme: PluginTheme;
  /** Those that match, while searching. */
  tasks: Item[];
  /** All of them, for which row starts unfolded. */
  all: Item[];
  searching: boolean;
  act: Act;
  navigation?: Navigation;
  /** The task in the task panel. */
  selected: string | null;
  /** Whether rows unfold in place. If not, they show their task in the panel. */
  unfolds: boolean;
  compact: boolean;
  onOpen(id: string): void;
}) {
  const { theme, unfolds } = props;
  const { muted } = styles(theme);
  const merge = (task: Item) => task.attention!.reason === "awaiting_merge";
  const inOrder = (tasks: Item[]) =>
    tasks
      .filter((t) => t.attention)
      .sort((a, b) => Number(merge(a)) - Number(merge(b)) || a.attention!.since.localeCompare(b.attention!.since));
  const waiting = inOrder(props.tasks);
  // A search must not move which one starts unfolded.
  const every = inOrder(props.all);
  const idOf = (task: Item) => `${task.id}-${task.attention!.since}`;

  // The first is unfolded, and the next one once that is dealt with. One that comes in above it
  // later does not take its place, as it may be being answered.
  const [first, setFirst] = useKept<string | null>("inbox first", null);
  const current = every.some((t) => idOf(t) === first) ? first : every.length ? idOf(every[0]!) : null;
  if (current !== first) setFirst(current);
  const [chosen, setChosen] = useKept<Record<string, boolean>>("inbox unfolded", {});

  const rows = (tasks: Item[]) =>
    tasks.map((task) => {
      const id = idOf(task);
      const open = unfolds && (chosen[id] ?? id === current);
      return (
        <Waiting
          key={id}
          {...props}
          task={task}
          selected={props.selected === task.id}
          open={open}
          onPress={() => (unfolds ? setChosen((all) => ({ ...all, [id]: !open })) : props.onOpen(task.id))}
        />
      );
    });
  const merges = waiting.filter(merge);
  const inputs = waiting.filter((t) => !merge(t));

  return (
    <View style={{ gap: 20 }}>
      {waiting.length || props.searching ? null : <Text style={muted}>Nothing is waiting on you.</Text>}
      {inputs.length ? (
        <Entries theme={theme} title="Needs input" color={needsInput(theme).text} count={inputs.length}>
          {rows(inputs)}
        </Entries>
      ) : null}
      {merges.length ? (
        <Entries theme={theme} title="Ready to merge" color={readyToMerge(theme).text} count={merges.length}>
          {rows(merges)}
        </Entries>
      ) : null}
      <Proposals theme={theme} tasks={props.tasks} act={props.act} selected={props.selected} unfolds={unfolds} compact={props.compact} onOpen={props.onOpen} />
    </View>
  );
}

function Waiting(props: {
  theme: PluginTheme;
  task: Item;
  act: Act;
  navigation?: Navigation;
  selected: boolean;
  compact: boolean;
  open: boolean;
  unfolds: boolean;
  onPress(): void;
  onOpen(id: string): void;
}) {
  const { theme, task, navigation } = props;
  const { row } = styles(theme);
  const attention = task.attention!;
  const { label, icon } = wanted({ ...task, attention });
  const color = attentionColors(theme, attention).text;
  const questions = questionsOf(task);
  // That it can be merged is said already, so for that what the reviewer wrote.
  const written =
    attention.reason === "awaiting_merge" ? (task.approval ?? "") : (questions?.[0]?.question ?? (attention.reason === "question" ? attention.message : null));
  // Commands and output are no Markdown, and are shown as they are.
  const raw = (attention.reason === "permission" && task.permission?.detail) || attention.message;
  const preview = written === null ? (raw.split("\n").find((line) => line.trim()) ?? "").trim().slice(0, 500) : previewOf(written);
  return (
    <Entry
      theme={theme}
      lead={<Icon name={icon} size={16} color={color} />}
      title={task.title}
      found={task.found}
      age={since(attention.since)}
      meta={
        <>
          {task.key} · <Text style={{ color }}>{label}</Text>
        </>
      }
      preview={preview}
      open={props.open}
      unfolds={props.unfolds}
      selected={props.selected}
      compact={props.compact}
      onPress={props.onPress}
    >
      <View style={[row, { columnGap: 16, rowGap: 4 }]}>
        <TextButton theme={theme} muted icon="PanelRight" label="Open task" onPress={() => props.onOpen(task.id)} />
        {task.session && navigation ? (
          <TextButton theme={theme} muted icon="SquareArrowOutUpRight" label="Open session" onPress={() => navigation.openAgent({ agentId: task.session! })} />
        ) : null}
        {/* A merge approval has the link below already. */}
        {task.prUrl && attention.reason !== "awaiting_merge" ? <TextLink theme={theme} url={task.prUrl} label="Pull request" /> : null}
      </View>
      <AttentionBody theme={theme} task={task} act={props.act} />
    </Entry>
  );
}
