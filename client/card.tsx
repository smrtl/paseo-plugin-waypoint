// A task as it appears on the board and in the list (spec 11.2).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Pressable, Text, View } from "react-native";
import { since } from "./attention";
import type { Item } from "./data";
import { goldColor, goldText, priorityColor, shade, STATUS, statusColor, styles, tint } from "./ui";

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
  const { text, muted } = styles(theme);
  const approved = task.phase?.name === "approved";
  // Until there are reviewer agents, a task in review waits for the person.
  const waitsForYou = task.status === "in_review" && task.phase?.name === "queued";
  const alert = approved ? theme.colors.statusSuccess : goldColor(theme);
  const alertText = approved ? theme.colors.statusSuccess : goldText(theme);
  // What waits on a person gets more color than any status.
  const fill = task.attention
    ? tint(alert, theme.appearance === "light" ? "4d" : "70")
    : shade(theme, statusColor(theme, task.status), "card").backgroundColor;
  // Muted theme text is too faint on a tinted card.
  const meta = [muted, { color: theme.colors.foreground, opacity: 0.78, flexShrink: 0 }];

  // One line that says where the task stands. The message itself is read in the task or the Inbox.
  const state = task.attention
    ? { text: `${approved ? "Ready to merge" : "Needs input"} · ${since(task.attention.since)}`, color: alertText, icon: "TriangleAlert" }
    : task.waitingOn.length
      ? { text: `Waits on ${task.waitingOn.join(", ")}` }
      : task.next
        ? { text: "Next", color: theme.colors.accent }
        : task.phase
          ? {
              text: waitsForYou
                ? "Waiting for your review"
                : `${task.phase.name.replace(/_/g, " ")} (${task.phase.round}/${task.phase.maxRounds})`,
            }
          : null;

  // Every card has the same three rows at the same height, whatever it has to say.
  const line = { flexDirection: "row" as const, gap: 8, alignItems: "center" as const, height: 20, overflow: "hidden" as const };
  const titleLine = Math.round((text.fontSize ?? 14) * 1.35);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${task.key} ${task.title}${state ? `, ${state.text}` : ""}`}
      onPress={props.onPress}
      style={{
        height: titleLine + 70,
        padding: 10,
        gap: 4,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: props.selected ? theme.colors.foreground : "transparent",
      }}
    >
      <View
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: 8, backgroundColor: fill }}
      />
      {task.attention ? <Glow color={alert} still={props.compact} /> : null}
      <View style={{ flexDirection: "row", gap: 6, height: titleLine, alignItems: "center" }}>
        <Icon name={STATUS[task.status].icon} size={16} color={statusColor(theme, task.status)} />
        <Text style={[text, { flex: 1, lineHeight: titleLine }]} numberOfLines={1}>
          {task.title}
        </Text>
      </View>
      <View style={line}>
        {state ? (
          <View style={{ flexDirection: "row", gap: 4, alignItems: "center", flexShrink: 0, maxWidth: "100%" }}>
            {state.icon ? <Icon name={state.icon} size={13} color={state.color} /> : null}
            <Text style={[meta, state.color ? { color: state.color, opacity: 1, fontWeight: "600" }  : null]} numberOfLines={1}>
              {state.text}
            </Text>
          </View>
        ) : null}
        {task.labels.slice(0, 2).map((label) => (
          <Text key={label} numberOfLines={1} style={[meta, { flexShrink: 1, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 4, paddingHorizontal: 4 }]}>
            {label}
          </Text>
        ))}
        {task.labels.length > 2 ? <Text style={meta}>+{task.labels.length - 2}</Text> : null}
      </View>
      <View style={line}>
        <Text style={meta} numberOfLines={1}>
          {task.key}
        </Text>
        <Text
          style={[meta, { opacity: 1, paddingHorizontal: 6, borderRadius: 4, ...shade(theme, priorityColor(theme, task.priority), "strong") }]}
        >
          {task.priority}
        </Text>
        <View style={{ flex: 1 }} />
        {task.subtaskCount.total ? (
          <Text style={meta}>
            ☑ {task.subtaskCount.done}/{task.subtaskCount.total}
          </Text>
        ) : null}
        {task.parent ? (
          <Text style={[meta, { flexShrink: 1 }]} numberOfLines={1}>
            part of {task.parent}
          </Text>
        ) : null}
        {task.agent ? <Icon name="Bot" size={14} color={theme.colors.foregroundMuted} /> : null}
        {task.prUrl ? <Icon name="GitPullRequest" size={14} color={theme.colors.foregroundMuted} /> : null}
      </View>
    </Pressable>
  );
}
