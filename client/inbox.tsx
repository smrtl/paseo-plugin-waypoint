// Where a person has to act: tasks that need input, then proposals (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { AttentionBox, type Navigation } from "./attention";
import type { Act, Item } from "./data";
import { TextLink } from "./links";
import { Proposals } from "./proposals";
import { mostUrgentColors, needsInput, shade, statusColor } from "./colors";
import { GroupTitle, STATUS, styles } from "./ui";

const WIDTH = 800;

export function Inbox(props: { theme: PluginTheme; tasks: Item[]; act: Act; navigation?: Navigation; onOpen(id: string): void }) {
  const { theme, act, onOpen } = props;
  const { muted } = styles(theme);
  const waiting = props.tasks
    .filter((t) => t.attention)
    .sort((a, b) => a.attention!.since.localeCompare(b.attention!.since));

  const proposals = props.tasks.filter((t) => t.status === "proposed").length;

  return (
    // Narrow enough for the eye to follow a question from one line to the next.
    <View style={{ gap: 20, width: "100%", maxWidth: WIDTH }}>
      <Block theme={theme} icon="TriangleAlert" color={(mostUrgentColors(theme, waiting) ?? needsInput(theme)).mark} label="Needs input" count={waiting.length}>
        {waiting.map((task) => (
          <AttentionBox
            key={`${task.id}-${task.attention!.since}`}
            theme={theme}
            task={task}
            act={act}
            navigation={props.navigation}
            heading={{ title: task.title, onOpen: () => onOpen(task.id) }}
            // A merge approval has the link in its box already.
            aside={task.prUrl && task.attention!.reason !== "awaiting_merge" ? <TextLink theme={theme} url={task.prUrl} label="Pull request" /> : null}
          />
        ))}
        {waiting.length ? null : <Text style={muted}>Nothing is waiting on you.</Text>}
      </Block>
      <Block theme={theme} icon={STATUS.proposed.icon} color={statusColor(theme, "proposed")} label="Proposals" count={proposals}>
        <Proposals theme={theme} tasks={props.tasks} act={act} onOpen={onOpen} />
      </Block>
    </View>
  );
}

/** A tinted box with its title inside, like a column of the board. */
function Block(props: React.ComponentProps<typeof GroupTitle> & { children: React.ReactNode }) {
  const { children, ...title } = props;
  return (
    <View style={{ gap: 8, padding: 8, borderRadius: 10, backgroundColor: shade(title.theme, title.color, "faint").backgroundColor }}>
      <GroupTitle {...title} />
      {children}
    </View>
  );
}
