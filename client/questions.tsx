// An agent's questions, answered where they are shown.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isAnswered, toAnswers, type Draft, type Question } from "../shared/core/questions";
import { Button, Field, styles } from "./ui";

export function Questions(props: {
  theme: PluginTheme;
  questions: Question[];
  onSend(answers: Record<string, string>): Promise<unknown>;
  /** Declines to answer, where the agent waits for one way or the other. */
  onDismiss?(): void;
}) {
  const { theme, questions } = props;
  const { text, muted, row } = styles(theme);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  // Bumped to empty a text box when an option is picked over what is typed there.
  const [cleared, setCleared] = useState<Record<string, number>>({});
  const [sending, setSending] = useState(false);
  const answers = toAnswers(questions, drafts);
  const complete = isAnswered(questions, answers);
  const send = async () => {
    if (!complete || sending) return;
    setSending(true);
    await props.onSend(answers);
    setSending(false);
  };
  const draft = (q: Question) => drafts[q.key] ?? { picked: [], typed: "" };
  const put = (q: Question, next: Draft) => setDrafts((all) => ({ ...all, [q.key]: next }));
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
      {questions.map((q) => (
        <View key={q.key} style={{ gap: 6 }}>
          {q.header ? <Text style={[muted, { fontWeight: "600" }]}>{q.header}</Text> : null}
          <Text style={[text, { lineHeight: Math.round((text.fontSize ?? 14) * 1.45) }]}>{q.question}</Text>
          {q.options.map((option) => {
            const checked = draft(q).picked.includes(option.label);
            return (
              <Pressable
                key={option.label}
                accessibilityRole={q.multiSelect ? "checkbox" : "radio"}
                accessibilityLabel={option.label}
                accessibilityState={{ checked }}
                onPress={() => pick(q, option.label)}
                style={{
                  flexDirection: "row",
                  gap: 8,
                  padding: 8,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: checked ? theme.colors.accent : theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Icon
                  name={q.multiSelect ? (checked ? "SquareCheck" : "Square") : checked ? "CircleDot" : "Circle"}
                  size={16}
                  color={checked ? theme.colors.accent : theme.colors.foregroundMuted}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={text}>{option.label}</Text>
                  {option.description ? <Text style={muted}>{option.description}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {q.freeText ? (
            <Field
              key={cleared[q.key] ?? 0}
              theme={theme}
              label={q.options.length ? "Other answer" : "Your answer"}
              secret={q.secret}
              onChange={(typed) => put(q, { picked: q.multiSelect || !typed ? draft(q).picked : [], typed })}
              onSubmit={send}
            />
          ) : null}
        </View>
      ))}
      <View style={row}>
        <Button
          theme={theme}
          selected
          label={questions.length > 1 ? "Send answers" : "Send answer"}
          disabled={!complete}
          busy={sending}
          onPress={send}
        />
        {props.onDismiss ? <Button theme={theme} label="Dismiss" disabled={sending} onPress={props.onDismiss} /> : null}
      </View>
    </View>
  );
}
