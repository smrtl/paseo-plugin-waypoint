// What a task needs from a person, and the ways to answer (spec 11.4). Used by the Inbox and the task panel.
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useContext, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Attention, AttentionReason } from "../shared/core/model";
import type { TaskSummary } from "../shared/views";
import type { Act } from "./data";
import { forget, useKept } from "./kept";
import { PullRequestRow } from "./links";
import { confirmation } from "./moves";
import { Replaced } from "./undo";
import { attentionColors } from "./colors";
import { Button, Confirm, Field, IconButton, styles, TextButton } from "./ui";
import { Questions } from "./questions";
import { questionsAsMessage, questionsInMessage, toReply, type Question } from "../shared/core/questions";

export function since(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

/** Reasons that carrying on without an answer cannot resolve. */
const NOT_RETRYABLE = ["permission", "max_rounds", "awaiting_merge"];
/** Where nothing failed, so there is nothing to try again. */
const RESUMABLE = ["question", "other"];

const ALERT = "TriangleAlert";
const WHAT_FOR: Record<AttentionReason, { label: string; icon: string }> = {
  question: { label: "Question", icon: "MessageCircleQuestion" },
  permission: { label: "Permission request", icon: "ShieldQuestion" },
  awaiting_merge: { label: "Ready to merge", icon: "GitMerge" },
  retries_exhausted: { label: "Failed", icon: ALERT },
  no_report: { label: "No report", icon: ALERT },
  stalled: { label: "Stalled", icon: ALERT },
  max_rounds: { label: "Out of review rounds", icon: ALERT },
  pr_closed: { label: "Pull request closed", icon: ALERT },
  merge_failed: { label: "Merge failed", icon: ALERT },
  workspace_lost: { label: "Workspace lost", icon: ALERT },
  other: { label: "Needs input", icon: ALERT },
};

/** What a person is wanted for, in a word or two. */
export const whatFor = (attention: Attention) => WHAT_FOR[attention.reason];

/** The same for a task in a list, which says how many questions there are if there are several. */
export function wanted(task: Pick<TaskSummary, "permission"> & { attention: Attention }) {
  const count = questionsOf(task)?.length ?? 0;
  const what = whatFor(task.attention);
  return count > 1 ? { ...what, label: `${count} questions` } : what;
}

/** Absent on apps that cannot navigate from a plugin. */
export type Navigation = PluginScreenProps["navigation"];

type Waiting = Pick<
  TaskSummary,
  | "id"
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

/** What an agent asks in a form, whether through Paseo or in its report to Waypoint. */
export function questionsOf({ attention, permission }: Pick<TaskSummary, "attention" | "permission">): Question[] | null {
  if (attention?.reason === "permission") return permission?.questions ?? null;
  return attention?.reason === "question" ? (attention.questions ?? questionsInMessage(attention.message)) : null;
}

/** For the panel of a task, which says itself which one it is and for how long it has waited. */
export function AttentionBox(props: { theme: PluginTheme; task: Waiting; act: Act }) {
  const { theme } = props;
  const attention = props.task.attention!;
  const highlight = attentionColors(theme, attention);
  const { label, icon } = whatFor(attention);
  return (
    // An outline in the color of what it is about, around a plain surface that is easy to read on.
    <View style={{ borderWidth: 1, borderRadius: 10, borderColor: highlight.mark, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: theme.colors.border }}>
        <Icon name={icon} size={16} color={highlight.text} />
        <Text style={[styles(theme).text, { flex: 1, fontWeight: "600", color: highlight.text }]}>{label}</Text>
      </View>
      <View style={{ gap: 12, padding: 12 }}>
        <AttentionBody {...props} />
      </View>
    </View>
  );
}

/** What is asked and the ways to answer, one under the other. */
export function AttentionBody(props: { theme: PluginTheme; task: Waiting; act: Act }) {
  const { theme, act } = props;
  const { key, permission, approval, merge } = props.task;
  const attention = props.task.attention!;
  const { text, muted, row } = styles(theme);
  // Shared by the Inbox and the task panel, so that what was typed in one is found in the other.
  const name = `attention ${props.task.id} ${attention.since} ${permission?.id ?? ""}`;
  const [reply, setReply] = useKept(`${name} reply`, "");
  // Bumped to empty the input after it is used.
  const [sent, setSent] = useState(0);
  const used = async (result: Promise<unknown>) => {
    if (!(await result)) return;
    setReply("");
    setSent((n) => n + 1);
  };
  // Once it is dealt with, one way or another, what was typed for it is of no more use.
  const settle = async <T,>(result: Promise<T>) => {
    const settled = await result;
    if (settled) forget(`${name} `);
    return settled;
  };
  const replaced = useContext(Replaced);
  const resolve = (action: "retry" | "rework" | "todo") => {
    // Retrying leaves the task where it is.
    if (action !== "retry") replaced();
    return settle(act("task.attention.resolve", { key, action, comment: reply || undefined }));
  };
  const [cancelling, setCancelling] = useState(false);
  const asked = confirmation(props.task, "cancelled");
  const cancel = (closePr?: boolean) => {
    replaced();
    return settle(act("task.set_status", { key, status: "cancelled", closePr }));
  };
  const answerPermission = (allow: boolean, answers?: Record<string, string>) =>
    settle(act("task.permission", { key, requestId: permission!.id, allow, answers }));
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
    reply.trim() ? used(settle(act("task.attention.answer", { key, text: reply }))) : carryOn ? resolve("retry") : undefined;
  // The green button is always the one Enter presses, and in the reply box that is rework.
  const [replying, setReplying] = useState(false);
  const enterReworks = merging && replying && !underway;
  const asking = attention.reason === "permission";
  // Asked through Paseo, where the agent waits mid-turn, or reported to Waypoint, which ends the turn.
  const questions = questionsOf(props.task);
  // Left out where the questions below would only say it again.
  const repeated =
    !!questions && (asking || !attention.questions || attention.message === questionsAsMessage(questions));
  return (
    <>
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
          name={name}
          questions={questions}
          onSend={(answers) =>
            asking
              ? answerPermission(true, answers)
              : settle(act("task.attention.answer", { key, text: toReply(questions, answers) }))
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
          initial={reply}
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
        <Button theme={theme} label="Send back to To Do" disabled={underway} onPress={() => resolve("todo")} />
        <Button theme={theme} danger label="Cancel task" disabled={underway} onPress={() => (asked ? setCancelling(true) : void cancel())} />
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
    </>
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
