// A task as it appears on the board and in the list (spec 11.2).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Pressable, Text, View } from "react-native";
import type { Item } from "./data";
import { priorityColor, shade, STATUS, statusColor, styles } from "./ui";

function since(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/** A slow pulse behind tasks that need a person. Still when motion is reduced. */
function Glow({ color, still }: { color: string; still: boolean }) {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) return;
    let loop: Animated.CompositeAnimation | undefined;
    let stopped = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (reduced || stopped) return;
      const to = (value: number) =>
        Animated.timing(opacity, { toValue: value, duration: 1200, useNativeDriver: false });
      loop = Animated.loop(Animated.sequence([to(0.35), to(1)]));
      loop.start();
    });
    return () => {
      stopped = true;
      loop?.stop();
    };
  }, [opacity, still]);
  return (
    <Animated.View
      style={{
        position: "absolute",
        top: -2,
        left: -2,
        right: -2,
        bottom: -2,
        borderRadius: 9,
        borderWidth: 2,
        borderColor: color,
        opacity,
        pointerEvents: "none",
      }}
    />
  );
}

export function Card(props: {
  theme: PluginTheme;
  task: Item;
  compact: boolean;
  selected?: boolean;
  onPress(): void;
}) {
  const { theme, task } = props;
  const { text, muted, row } = styles(theme);
  const approved = task.phase?.name === "approved";
  // Until there are reviewer agents, a task in review waits for the person.
  const waitsForYou = task.status === "in_review" && task.phase?.name === "queued";
  const alert = approved ? theme.colors.statusSuccess : theme.colors.statusWarning;
  const look = shade(theme, task.attention ? alert : statusColor(theme, task.status), task.attention ? "strong" : "card");
  // Muted theme text is too faint on a tinted card.
  const meta = [muted, { color: theme.colors.foreground, opacity: 0.78 }];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${task.key} ${task.title}`}
      onPress={props.onPress}
      style={{
        padding: 10,
        gap: 6,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: props.selected ? theme.colors.foreground : look.borderColor,
      }}
    >
      <View
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: 8, backgroundColor: look.backgroundColor }}
      />
      {task.attention ? <Glow color={alert} still={props.compact} /> : null}
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Icon name={STATUS[task.status].icon} size={16} color={statusColor(theme, task.status)} />
        <Text style={[text, { flex: 1 }]}>{task.title}</Text>
      </View>
      {task.attention ? (
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Icon name="TriangleAlert" size={14} color={alert} />
          <Text style={{ color: alert, flex: 1 }} numberOfLines={2}>
            {approved ? "Ready to merge" : task.attention.message} · {since(task.attention.since)}
          </Text>
        </View>
      ) : null}
      <View style={row}>
        <Text style={meta}>{task.key}</Text>
        <Text
          style={[meta, { opacity: 1, paddingHorizontal: 6, borderRadius: 4, ...shade(theme, priorityColor(theme, task.priority), "strong") }]}
        >
          {task.priority}
        </Text>
        {task.next ? <Text style={[muted, { color: theme.colors.accent }]}>Next</Text> : null}
        {task.phase && !task.attention ? (
          <Text style={meta}>
            {waitsForYou ? "waiting for your review" : task.phase.name.replace(/_/g, " ")}
            {waitsForYou ? "" : ` (${task.phase.round}/${task.phase.maxRounds})`}
          </Text>
        ) : null}
        {task.subtaskCount.total ? (
          <Text style={meta}>
            ☑ {task.subtaskCount.done}/{task.subtaskCount.total}
          </Text>
        ) : null}
        {task.parent ? <Text style={meta}>part of {task.parent}</Text> : null}
        {task.waitingOn.length ? <Text style={meta}>waits on {task.waitingOn.join(", ")}</Text> : null}
        {task.agent ? <Text style={meta}>◐ {task.agent}</Text> : null}
        {task.prUrl ? <Icon name="GitPullRequest" size={14} color={theme.colors.foregroundMuted} /> : null}
        {task.labels.map((label) => (
          <Text key={label} style={[meta, { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 4, paddingHorizontal: 4 }]}>
            {label}
          </Text>
        ))}
      </View>
    </Pressable>
  );
}
