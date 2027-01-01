// What a task needs from a person, and the ways to answer (spec 11.4). Used by the Inbox and the task panel.
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AttentionReason } from "../shared/core/model";
import type { TaskSummary } from "../shared/views";
import type { Act } from "./data";
import { PullRequestRow } from "./links";
import { confirmation } from "./moves";
import { attentionColors } from "./colors";
import { Button, Confirm, Field, IconButton, styles, TextButton } from "./ui";
import { Questions } from "./questions";
import { questionsAsMessage, questionsInMessage, toReply } from "../shared/core/questions";

export function since(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/**
 * The first lines of an entry: the key with its age at the far end, so that ages line up down a
 * list, and the title under them.
 */
export function Heading(props: { theme: PluginTheme; taskKey: string; age: string; title: string; onOpen?(): void }) {
  const { theme } = props;
  const { text, muted } = styles(theme);
  const size = (theme.fontSize?.base ?? 14) + 2;
  const lines = (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Text style={muted}>{props.taskKey}</Text>
        <Text style={muted}>{props.age}</Text>
      </View>
      <Text style={[text, { fontSize: size, fontWeight: "600" }]}>{props.title}</Text>
    </View>
  );
  return props.onOpen ? (
    <Pressable accessibilityRole="link" onPress={props.onOpen}>
      {lines}
    </Pressable>
  ) : (
    lines
  );
}

/** Reasons that carrying on without an answer cannot resolve. */
const NOT_RETRYABLE = ["permission", "max_rounds", "awaiting_merge"];
/** Where nothing failed, so there is nothing to try again. */
const RESUMABLE = ["question", "other"];

/** What is asked for, where that says more than that the task needs input. */
const TITLE: Partial<Record<AttentionReason, string>> = {
  question: "Question",
  permission: "Permission request",
  awaiting_merge: "Ready to merge",
};

/** Absent on apps that cannot navigate from a plugin. */
export type Navigation = PluginScreenProps["navigation"];

export function AttentionBox(props: {
  theme: PluginTheme;
  task: Pick<
    TaskSummary,
    | "key"
    | "attention"
    | "session"
    | "permission"
    | "approval"
    | "merge"
    | "status"
    | "parent"
    | "agent"
    | "branch"
    | "prUrl"
    | "subtaskCount"
  >;
  act: Act;
  navigation?: Navigation;
  /** Names the task, for a list of several. The panel of a task has no need to. */
  heading?: { title: string; onOpen(): void };
  /** A link shown with the one to the session, under the title. */
  aside?: React.ReactNode;
}) {
  const { theme, act, navigation } = props;
  const { key, session, permission, approval, merge } = props.task;
  const attention = props.task.attention!;
  const { text, muted, row } = styles(theme);
  const [reply, setReply] = useState("");
  // Bumped to empty the input after it is used.
  const [sent, setSent] = useState(0);
  const used = async (result: Promise<unknown>) => {
    if (await result) setSent((n) => n + 1);
  };
  const resolve = (action: "retry" | "rework" | "todo") =>
    act("task.attention.resolve", { key, action, comment: reply || undefined });
  const [cancelling, setCancelling] = useState(false);
  const asked = confirmation(props.task, "cancelled");
  const cancel = (closePr?: boolean) => act("task.set_status", { key, status: "cancelled", closePr });
  const answerPermission = (allow: boolean, answers?: Record<string, string>) =>
    act("task.permission", { key, requestId: permission!.id, allow, answers });
  // A little more air than the default, for text that is read through.
  const spaced = (style: typeof text | typeof muted) => [style, { lineHeight: Math.round((style.fontSize ?? 14) * 1.45) }];
  // A merge done here can be tried again from the same place.
  const merging =
    attention.reason === "awaiting_merge" || (attention.reason === "merge_failed" && (!!merge?.into || !!merge?.unchecked));
  // Sending takes a moment, and the forge another before it shows the merge.
  const [sending, setSending] = useState(false);
  const underway = sending || !!merge?.sent;
  const mergeNow = async () => {
    setSending(true);
    await act("task.merge", { key });
    setSending(false);
  };
  const rework = () => used(resolve("rework"));
  const carryOn = NOT_RETRYABLE.includes(attention.reason) ? null : RESUMABLE.includes(attention.reason) ? "Resume" : "Retry";
  // What Enter does: send what is typed, or carry on without it where that is possible.
  const answer = () =>
    reply.trim() ? used(act("task.attention.answer", { key, text: reply })) : carryOn ? resolve("retry") : undefined;
  // The green button is always the one Enter presses, and in the reply box that is rework.
  const [replying, setReplying] = useState(false);
  const enterReworks = merging && replying && !underway;
  const asking = attention.reason === "permission";
  // Asked through Paseo, where the agent waits mid-turn, or reported to Waypoint, which ends the turn.
  const reported = attention.reason === "question" ? (attention.questions ?? questionsInMessage(attention.message)) : null;
  const questions = asking ? permission?.questions : (reported ?? undefined);
  // Left out where the questions below would only say it again.
  const repeated =
    !!questions && (asking || !attention.questions || attention.message === questionsAsMessage(questions));
  const highlight = attentionColors(theme, attention);

  return (
    // An outline in the color of what it is about, around a plain surface that is easy to read on.
    <View style={{ borderWidth: 1, borderRadius: 10, borderColor: highlight.mark, backgroundColor: theme.colors.surface0 }}>
      <View style={{ gap: 4, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: theme.colors.border }}>
        {props.heading ? (
          <Heading theme={theme} taskKey={key} age={`waiting ${since(attention.since)}`} {...props.heading} />
        ) : (
          // The panel of a task says itself which one it is, and for how long it has waited.
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name={attention.reason === "awaiting_merge" ? "GitMerge" : attention.reason === "question" ? "MessageCircleQuestion" : "TriangleAlert"} size={16} color={highlight.text} />
            <Text style={[text, { flex: 1, fontWeight: "600", color: highlight.text }]}>
              {TITLE[attention.reason] ?? "Needs input"}
            </Text>
          </View>
        )}
        {props.heading && ((session && navigation) || props.aside) ? (
          <View style={[row, { gap: 16 }]}>
            {session && navigation ? (
              <TextButton theme={theme} muted icon="SquareArrowOutUpRight" label="Open session" onPress={() => navigation.openAgent({ agentId: session })} />
            ) : null}
            {props.aside}
          </View>
        ) : null}
      </View>
      <View style={{ gap: 12, padding: 12 }}>
        {/* What an agent asks is Markdown. Other messages can hold raw output, which Markdown would garble. */}
        {repeated ? null : attention.reason === "question" ? (
          <Markdown>{attention.message}</Markdown>
        ) : (
          <Text style={spaced(text)}>{attention.message}</Text>
        )}
        {questions ? (
          <Questions
            key={asking ? permission!.id : attention.since}
            theme={theme}
            questions={questions}
            onSend={(answers) =>
              asking
                ? answerPermission(true, answers)
                : act("task.attention.answer", { key, text: toReply(questions, answers) })
            }
            onDismiss={asking ? () => answerPermission(false) : undefined}
          />
        ) : null}
        {/* Also under Git in the task's panel; here it is at hand where the merge is decided. */}
        {merging && props.task.prUrl ? <PullRequestRow theme={theme} url={props.task.prUrl} /> : null}
        {asking && permission?.detail ? (
          <Text style={[text, { fontFamily: "monospace", padding: 8, borderRadius: 6, backgroundColor: theme.colors.surface1 }]}>
            {permission.detail}
          </Text>
        ) : null}
        {asking && permission && !permission.answerable ? (
          <Text style={muted}>Answer it in the agent's conversation.</Text>
        ) : null}
        {merging && approval ? <Text style={spaced(muted)}>{approval}</Text> : null}
        {merging && merge ? (
          <Text style={muted}>
            {merge.conflict
              ? "Merge conflict"
              : merge.into
                ? `Merges ${props.task.branch} into ${merge.into}${merge.checks === "passed" ? "" : `. Checks ${merge.checks}`}`
                : `Checks ${merge.checks}`}
            {merge.leavesPr ? ". The pull request is left open." : ""}
            {merge.behind
              ? ". The branch is behind the base branch."
              : merge.needsReview
                ? ". Waiting for an approval on the pull request."
                : merge.blocked
                  ? ". The forge does not allow the merge yet."
                  : ""}
          </Text>
        ) : null}
        {merging && merge?.newCommits ? (
          <Text style={[text, { fontWeight: "600" }]}>New commits since approval. They have not been reviewed.</Text>
        ) : null}
        {/* Questions take their answers themselves. */}
        {asking || questions ? null : <Field
            key={sent}
            theme={theme}
            // Where there is no carrying on without an answer, the empty box says why.
            label={attention.reason === "max_rounds" ? "Out of review rounds: say how to continue" : "Reply or instructions"}
            lines={2}
            onChange={setReply}
            // Enter presses the green button. While a merge waits, what is typed sends the work back.
            onSubmit={merging ? (underway ? undefined : rework) : answer}
            onFocusChange={setReplying}
            // One action: carry on as it is, or once something is typed, send that.
            trailing={
              merging ? undefined : reply.trim() || !carryOn ? (
                <IconButton theme={theme} icon="SendHorizontal" label="Answer and resume" disabled={!reply.trim()} primary={!!reply.trim()} onPress={answer} />
              ) : (
                <TextButton theme={theme} muted icon="Play" label={carryOn} onPress={() => resolve("retry")} />
              )
            }
          />}
        {(asking && permission?.answerable && !questions) || merging ? <View style={row}>
          {asking && permission?.answerable && !questions ? (
            <>
              <Button theme={theme} selected label="Allow" onPress={() => answerPermission(true)} />
              <Button theme={theme} label="Deny" onPress={() => answerPermission(false)} />
            </>
          ) : null}
          {merging && carryOn ? <Button theme={theme} label={carryOn} onPress={() => resolve("retry")} /> : null}
          {merging ? <Button theme={theme} selected={!enterReworks} label="Merge now" busy={underway} onPress={mergeNow} /> : null}
          {merging ? <Button theme={theme} selected={enterReworks} label="Send back to rework" disabled={underway} onPress={rework} /> : null}
        </View> : null}
        <MoreActions theme={theme}>
          {/* Without the box that has it otherwise. */}
          {questions && carryOn ? <Button theme={theme} label={`${carryOn} without answering`} onPress={() => resolve("retry")} /> : null}
          <Button theme={theme} label="Send back to To Do" onPress={() => resolve("todo")} />
          <Button theme={theme} danger label="Cancel task" onPress={() => (asked ? setCancelling(true) : void cancel())} />
          {cancelling && asked ? (
            <Confirm
              theme={theme}
              {...asked}
              title={`Cancel ${key}?`}
              action="Cancel task"
              onConfirm={(closePr) => {
                void cancel(closePr);
                setCancelling(false);
              }}
              onKeep={() => setCancelling(false)}
            />
          ) : null}
        </MoreActions>
      </View>
    </View>
  );
}

/** Closed until asked for, so that what throws work away is not hit by accident. */
function MoreActions({ theme, children }: { theme: PluginTheme; children: React.ReactNode }) {
  const { muted, row } = styles(theme);
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="More actions"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4 }}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={muted}>More actions</Text>
      </Pressable>
      {open ? <View style={row}>{children}</View> : null}
    </View>
  );
}
