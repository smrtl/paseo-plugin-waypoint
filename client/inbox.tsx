// Where a person has to act: tasks that need input, then proposals (spec 11.4).
import type { PluginTheme } from "@getpaseo/plugin";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { AttentionBox, type Navigation } from "./attention";
import type { Act, Item } from "./data";
import { Proposals } from "./proposals";
import { Section, styles } from "./ui";

export function Inbox(props: { theme: PluginTheme; tasks: Item[]; act: Act; navigation?: Navigation; onOpen(id: string): void }) {
  const { theme, act, onOpen } = props;
  const { text, muted } = styles(theme);
  const waiting = props.tasks
    .filter((t) => t.attention)
    .sort((a, b) => a.attention!.since.localeCompare(b.attention!.since));

  return (
    <View style={{ gap: 20 }}>
      <Section theme={theme} title="Needs input">
        {waiting.map((task) => (
          <AttentionBox key={`${task.id}-${task.attention!.since}`} theme={theme} task={task} act={act} navigation={props.navigation}>
            <Pressable accessibilityRole="link" onPress={() => onOpen(task.id)}>
              <Text style={[text, { fontWeight: "600" }]}>
                <Text style={muted}>{task.key} </Text>
                {task.title}
              </Text>
            </Pressable>
            {task.prUrl ? <ExternalLink href={task.prUrl}>Pull request</ExternalLink> : null}
          </AttentionBox>
        ))}
        {waiting.length ? null : <Text style={muted}>Nothing is waiting on you.</Text>}
      </Section>
      <Section theme={theme} title="Proposals">
        <Proposals theme={theme} tasks={props.tasks} act={act} onOpen={onOpen} />
      </Section>
    </View>
  );
}
