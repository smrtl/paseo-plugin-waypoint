// A task as it appears on the board, as a card or as a row of the list (spec 11.2).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Pressable, Text, View } from "react-native";
import { since, wanted } from "./attention";
import type { Item } from "./data";
import { Facts, rowStyle, RowText } from "./entry";
import { resetTime } from "./limits";
import { cardMarks } from "./marks";
import { Marked, Match } from "./search";
import { attentionColors, markColor, nextColor, phaseColor, priorityColor, shade, statusColor } from "./colors";
import { PHASE, STATUS, styles } from "./ui";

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

/** Where a task stands, in a few words. What is asked is read in the task or the Inbox. */
function standing(theme: PluginTheme, task: Item): { text: string; color?: string; icon?: string; iconColor?: string } | null {
  if (task.attention) {
    const { label, icon } = wanted({ ...task, attention: task.attention });
    return { text: label, icon, color: attentionColors(theme, task.attention).text };
  }
  if (task.waitingOn.length) return { text: `Waits on ${task.waitingOn.join(", ")}` };
  if (task.hold) return { text: `Waiting for ${task.hold.preset} · ${resetTime(task.hold.until)}` };
  if (task.next) return { text: "Next", color: nextColor(theme) };
  if (!task.phase) return null;
  const { name, round, maxRounds } = task.phase;
  return { text: `${PHASE[name].label} (${round}/${maxRounds})`, icon: PHASE[name].icon, iconColor: phaseColor(theme, name) };
}

/** A task in the list. One that waits for a person is led by what it waits for, as in the Inbox. */
export function TaskRow(props: { theme: PluginTheme; task: Item; selected: boolean; onPress(): void }) {
  const { theme, task } = props;
  const { muted } = styles(theme);
  const state = standing(theme, task);
  const { done, total } = task.subtaskCount;
  return (
    <View style={rowStyle(theme, props.selected)}>
      <RowText
        theme={theme}
        lead={
          task.attention && state?.icon ? (
            <Icon name={state.icon} size={16} color={state.color} />
          ) : (
            <Icon name={STATUS[task.status].icon} size={16} color={statusColor(theme, task.status)} />
          )
        }
        title={task.title}
        found={task.found}
        meta={
          <>
            {task.key}
            {state ? (
              <>
                {" · "}
                <Text style={state.color ? { color: state.color } : null}>{state.text}</Text>
              </>
            ) : null}
            {" · "}
            <Facts theme={theme} priority={task.priority} labels={task.labels}>
              {total ? ` · ☑ ${done}/${total}` : ""}
              {task.parent ? ` · part of ${task.parent}` : ""}
            </Facts>
          </>
        }
        end={
          task.agent || task.prUrl || task.attention ? (
            <>
              {task.agent ? <Icon name="Bot" size={14} color={theme.colors.foregroundMuted} /> : null}
              {task.prUrl ? <Icon name="GitPullRequest" size={14} color={theme.colors.foregroundMuted} /> : null}
              {task.attention ? <Text style={muted}>{since(task.attention.since)}</Text> : null}
            </>
          ) : null
        }
        selected={props.selected}
        onPress={props.onPress}
      />
    </View>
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
  const alert = task.attention ? attentionColors(theme, task.attention) : null;
  const fill = alert
    ? shade(theme, alert.mark, "alert").backgroundColor
    : shade(theme, statusColor(theme, task.status), "quiet").backgroundColor;
  // Muted theme text is too faint on a tinted card.
  const meta = [muted, { color: theme.colors.foreground, opacity: 0.78, flexShrink: 0 }];

  const state = standing(theme, task);
  const said = state && task.attention ? `${state.text} · ${since(task.attention.since)}` : state?.text;

  const marks = cardMarks(task.pr);

  // Every card has the same three rows at the same height, whatever it has to say.
  const line = { flexDirection: "row" as const, gap: 8, alignItems: "center" as const, height: 20, overflow: "hidden" as const };
  const titleLine = Math.round((text.fontSize ?? 14) * 1.35);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[`${task.key} ${task.title}`, said, ...marks.map((m) => m.label)].filter(Boolean).join(", ")}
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
      {alert ? <Glow color={alert.mark} still={props.compact} /> : null}
      <View style={{ flexDirection: "row", gap: 6, height: titleLine, alignItems: "center" }}>
        <Icon name={STATUS[task.status].icon} size={16} color={statusColor(theme, task.status)} />
        <Text style={[text, { flex: 1, lineHeight: titleLine }]} numberOfLines={1}>
          <Marked theme={theme}>{task.title}</Marked>
        </Text>
      </View>
      <View style={line}>
        {/* While searching, where it matched takes this line, so that the card keeps its height. */}
        {task.found ? (
          <Text style={[meta, { flexShrink: 1 }]} numberOfLines={1}>
            <Match theme={theme} found={task.found} />
          </Text>
        ) : state ? (
          <View style={{ flexDirection: "row", gap: 4, alignItems: "center", flexShrink: 0, maxWidth: "100%" }}>
            {state.icon ? <Icon name={state.icon} size={13} color={state.iconColor ?? state.color} /> : null}
            <Text style={[meta, state.color ? { color: state.color, opacity: 1, fontWeight: "600" }  : null]} numberOfLines={1}>
              {said}
            </Text>
          </View>
        ) : null}
        {(task.found ? [] : task.labels.slice(0, 2)).map((label) => (
          <Text key={label} numberOfLines={1} style={[meta, { flexShrink: 1, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 4, paddingHorizontal: 4 }]}>
            {label}
          </Text>
        ))}
        {!task.found && task.labels.length > 2 ? <Text style={meta}>+{task.labels.length - 2}</Text> : null}
      </View>
      <View style={[line, { gap: 4 }]}>
        <Text style={meta} numberOfLines={1}>
          {task.key}
        </Text>
        {/* The first to give way, so that no mark is ever cut off. */}
        <Text
          numberOfLines={1}
          style={[meta, { flexShrink: 1, opacity: 1, paddingHorizontal: 6, borderRadius: 4, ...shade(theme, priorityColor(theme, task.priority), "strong") }]}
        >
          {task.priority}
        </Text>
        {/* Takes back one of the gaps beside it. */}
        <View style={{ flex: 1, marginRight: -4 }} />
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
        {task.prUrl ? (
          <View style={{ flexDirection: "row", gap: 4, alignItems: "center", flexShrink: 0 }}>
            <Icon name="GitPullRequest" size={14} color={theme.colors.foregroundMuted} />
            {marks.map((mark) => (
              <View key={mark.icon} style={{ flexDirection: "row", alignItems: "center" }}>
                {/* At 12 they are as tall as the pull request icon, and centre on whole pixels as it does. */}
                <Icon name={mark.icon} size={12} color={markColor(theme, mark.tone)} />
                {mark.count ? (
                  <Text style={[muted, { color: markColor(theme, mark.tone), fontWeight: "600" }]}>{mark.count}</Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}
