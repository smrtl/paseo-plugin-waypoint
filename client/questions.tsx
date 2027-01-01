// An agent's questions, answered where they are shown.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View, type TextStyle } from "react-native";
import { inlineMarkdown, isAnswered, nextQuestion, readLabel, toAnswers, type Draft, type Question } from "../shared/core/questions";
import { useKept } from "./kept";
import { Button, Field, styles } from "./ui";

export function Questions(props: {
  theme: PluginTheme;
  /** What the answers are kept under, until whoever shows this forgets them. */
  name: string;
  questions: Question[];
  onSend(answers: Record<string, string>): Promise<unknown>;
  /** Declines to answer, where the agent waits for one way or the other. */
  onDismiss?(): void;
}) {
  const { theme, questions } = props;
  const { text, muted, row } = styles(theme);
  const [drafts, setDrafts] = useKept<Record<string, Draft>>(`${props.name} answers`, {});
  // Not kept, so that a secret is gone with the box it was typed in.
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  // Bumped to empty a text box when an option is picked over what is typed there.
  const [cleared, setCleared] = useState<Record<string, number>>({});
  const [sending, setSending] = useState(false);
  // Several are shown one at a time, under tabs.
  const tabbed = questions.length > 1;
  const [shown, setShown] = useKept(`${props.name} shown`, 0);
  const [seen, setSeen] = useKept(`${props.name} seen`, [questions[0]!.key]);
  // A secret is gone after leaving, so its question counts as seen only once it is shown again.
  const [shownNow, setShownNow] = useState([questions[shown]!.key]);
  const secretKeys = questions.filter((one) => one.secret).map((one) => one.key);
  const visited = seen.filter((key) => shownNow.includes(key) || !secretKeys.includes(key));
  const show = (at: number) => {
    setShown(at);
    setSeen((all) => [...all, questions[at]!.key]);
    setShownNow((all) => [...all, questions[at]!.key]);
  };
  const draft = (q: Question): Draft => {
    const kept = drafts[q.key] ?? { picked: [], typed: "" };
    return q.secret ? { ...kept, typed: secrets[q.key] ?? "" } : kept;
  };
  const q = questions[shown]!;
  const answers = toAnswers(questions, Object.fromEntries(questions.map((one) => [one.key, draft(one)])));
  const next = nextQuestion(questions, answers, visited, shown);
  const complete = isAnswered(questions, answers);
  const send = async () => {
    if (!complete || sending) return;
    setSending(true);
    await props.onSend(answers);
    setSending(false);
  };
  // The main button, and Enter in a text box: on to what is left, then send.
  const proceed = () => (next === null ? void send() : show(next));
  const put = (q: Question, next: Draft) => {
    if (q.secret) setSecrets((all) => ({ ...all, [q.key]: next.typed }));
    setDrafts((all) => ({ ...all, [q.key]: q.secret ? { ...next, typed: "" } : next }));
  };
  const pick = (q: Question, label: string) => {
    const { picked, typed } = draft(q);
    if (q.multiSelect) {
      put(q, { typed, picked: picked.includes(label) ? picked.filter((l) => l !== label) : [...picked, label] });
      return;
    }
    // One answer only, so picking replaces what was typed.
    put(q, { picked: [label], typed: "" });
    if (typed) setCleared((all) => ({ ...all, [q.key]: (all[q.key] ?? 0) + 1 }));
  };

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 6 }}>
        {tabbed ? (
          <View accessibilityRole="tablist" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 20, marginBottom: 6 }}>
            {questions.map((one, at) => {
              const selected = at === shown;
              const answered = !!answers[one.key];
              const label = one.header || `Question ${at + 1}`;
              const color = selected ? theme.colors.foreground : theme.colors.foregroundMuted;
              return (
                <Pressable
                  key={one.key}
                  accessibilityRole="tab"
                  accessibilityLabel={answered ? `${label}, answered` : label}
                  accessibilityState={{ selected }}
                  onPress={() => show(at)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", paddingVertical: 6, borderBottomWidth: 2, borderColor: selected ? theme.colors.foreground : "transparent" }}
                >
                  <Icon name={answered ? "CircleCheck" : "Circle"} size={14} color={answered ? theme.colors.accent : color} />
                  <Text numberOfLines={1} style={[text, { flexShrink: 1, color, fontWeight: selected ? "600" : "400" }]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : q.header ? (
          <Text style={[muted, { fontWeight: "600" }]}>{q.header}</Text>
        ) : null}
        <Markdown key={q.key}>{q.question}</Markdown>
        {q.options.length ? (
          <View style={{ marginTop: 4, borderWidth: 1, borderRadius: 8, borderColor: theme.colors.border, overflow: "hidden" }}>
            {q.options.map((option, at) => {
              const checked = draft(q).picked.includes(option.label);
              const label = readLabel(option.label);
              return (
                <Pressable
                  key={`${q.key} ${option.label}`}
                  accessibilityRole={q.multiSelect ? "checkbox" : "radio"}
                  accessibilityLabel={option.label}
                  accessibilityState={{ checked }}
                  onPress={() => pick(q, option.label)}
                  style={{
                    flexDirection: "row",
                    gap: 10,
                    padding: 10,
                    borderTopWidth: at ? 1 : 0,
                    borderColor: theme.colors.border,
                    backgroundColor: checked ? theme.colors.surface2 : theme.colors.surface1,
                  }}
                >
                  <Mark theme={theme} at={at} checked={checked} several={q.multiSelect} />
                  <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
                      <Inline style={{ ...text, fontWeight: "600" }}>{label.text}</Inline>
                      {label.recommended ? <Text style={muted}>Recommended</Text> : null}
                    </View>
                    {option.description ? <Inline style={{ ...muted, lineHeight: Math.round(muted.fontSize * 1.45) }}>{option.description}</Inline> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {q.freeText ? (
          <Field
            key={`${q.key} ${cleared[q.key] ?? 0}`}
            theme={theme}
            label={q.options.length ? "Other answer" : "Your answer"}
            // What was typed before going to another tab and back.
            initial={draft(q).typed}
            secret={q.secret}
            onChange={(typed) => put(q, { picked: q.multiSelect || !typed ? draft(q).picked : [], typed })}
            onSubmit={proceed}
          />
        ) : null}
      </View>
      <View style={row}>
        <Button
          theme={theme}
          selected
          label={next !== null ? "Next question" : tabbed ? "Send answers" : "Send answer"}
          disabled={next === null && !complete}
          busy={sending}
          onPress={proceed}
        />
        {props.onDismiss ? <Button theme={theme} label="Dismiss" disabled={sending} onPress={props.onDismiss} /> : null}
      </View>
    </View>
  );
}

/** In front of an option: its letter, or a checkbox where several can be picked. */
function Mark({ theme, at, checked, several }: { theme: PluginTheme; at: number; checked: boolean; several: boolean }) {
  const size = 22;
  if (several) {
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Icon name={checked ? "SquareCheck" : "Square"} size={18} color={checked ? theme.colors.accent : theme.colors.foregroundMuted} />
      </View>
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 5,
        borderWidth: 1,
        borderColor: checked ? theme.colors.accent : theme.colors.border,
        backgroundColor: checked ? theme.colors.accent : theme.colors.surface0,
      }}
    >
      <Text style={{ fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", color: checked ? theme.colors.accentForeground : theme.colors.foreground }}>
        {at < 26 ? String.fromCharCode(65 + at) : at + 1}
      </Text>
    </View>
  );
}

const SPAN: Record<"code" | "bold" | "italic", TextStyle> = {
  code: { fontFamily: Platform.OS === "web" ? "ui-monospace, Menlo, Consolas, monospace" : Platform.OS === "ios" ? "Menlo" : "monospace" },
  bold: { fontWeight: "700" },
  italic: { fontStyle: "italic" },
};

/** Text with its inline Markdown, in a style of its own, which the host's Markdown does not take. */
function Inline({ style, children }: { style: TextStyle; children: string }) {
  return (
    <Text style={style}>
      {inlineMarkdown(children).map((span, i) => (
        <Text key={i} style={span.style && SPAN[span.style]}>
          {span.text}
        </Text>
      ))}
    </Text>
  );
}
