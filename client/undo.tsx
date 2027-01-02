// Taking back the last move: what is offered, and the bar that offers it (spec 11.2).
import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { createContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, Text, View, type ViewProps } from "react-native";
import type { Status } from "../shared/core/model";
import type { ProjectRecord } from "../shared/core/ports";
import type { TaskSummary } from "../shared/views";
import { SHADOW } from "./colors";
import type { Act, Item } from "./data";
import { standing, undoable, type Offer } from "./moves";
import { STATUS, styles, TextButton } from "./ui";

/** How long a move can be taken back, in ms. */
const OFFERED = 8000;

type Movable = TaskSummary & { project: Pick<ProjectRecord, "id" | "automation"> };

/** Moves tasks of one project by hand, and offers to take that back where it can be. */
export type Move = (tasks: Movable[], to: Status, closePr?: boolean) => Promise<void>;

/** Called by what moves a task without `Move`, as that replaces the offer too. */
export const Replaced = createContext(() => {});

type Shown = Offer & { turn: number };

export function useUndo(act: Act, tasks: Item[], projects: ProjectRecord[]) {
  const toast = useToast();
  const [kept, setKept] = useState<Shown | null>(null);
  const offer = kept && (standing(kept, tasks, projects) as Shown | null);
  useEffect(() => {
    // Unless a move has replaced it since.
    if (offer !== kept) setKept((now) => (now === kept ? offer : now));
  }, [offer, kept]);
  /** Counts the moves, so that a slow one does not bring back an offer that a later one replaced. */
  const turns = useRef(0);

  const move: Move = async (chosen, to, closePr) => {
    const turn = ++turns.current;
    setKept(null);
    const back: Offer["tasks"] = [];
    let moved = 0;
    for (const [i, task] of chosen.entries()) {
      const can = undoable(task, to, task.project.automation === "running");
      if (!(await act("task.set_status", { key: task.id, status: to, closePr }, { more: i < chosen.length - 1 }))) continue;
      moved++;
      if (can) back.push({ id: task.id, key: task.key, from: task.status, seen: false });
    }
    if (turn !== turns.current || !back.length) return;
    const { id: projectId, automation } = chosen[0]!.project;
    setKept({ turn, projectId, running: automation === "running", to, count: moved, tasks: back });
  };

  const undo = async () => {
    if (!offer) return;
    setKept(null);
    const { count, to } = offer;
    let restored = 0;
    let why = "";
    for (const [i, task] of offer.tasks.entries()) {
      const input = { key: task.id, status: task.from, from: to, untouched: true };
      // Of several, how many stayed is said once, with one of the reasons.
      const failed = count > 1 ? (reason: string) => void (why = reason) : undefined;
      if (await act("task.set_status", input, { failed, more: i < offer.tasks.length - 1 })) restored++;
    }
    const stayed = count - restored;
    if (count > 1 && stayed) toast.show(`${stayed} of ${count} tasks could not be moved back${why ? `: ${why}` : ""}`, { variant: "error" });
  };

  return { offer, move, undo, dismiss: () => setKept(null) };
}

const message = (offer: Offer) =>
  `${offer.count > 1 ? `Moved ${offer.count} tasks` : `${offer.tasks[0]!.key} moved`} to ${STATUS[offer.to].label}`;

interface BarProps {
  theme: PluginTheme;
  offer: Shown | null;
  onUndo(): void;
  onExpire(): void;
  /** What to keep clear of at the right and the bottom. */
  right: number;
  bottom: number;
}

/** Lies over the bottom of the view, and takes presses only where it is drawn. */
export function UndoBar(props: BarProps) {
  const { offer } = props;
  const said = offer && message(offer);
  const turn = offer?.turn;
  useEffect(() => {
    // Live regions, which the others read, do not exist on iOS.
    if (said && Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(`${said}. Undo available`);
  }, [turn]);
  return (
    // Stays, as a screen reader only tells of what changes inside a region it already knows.
    <View
      accessibilityLiveRegion="polite"
      aria-live="polite"
      style={[sheet.over, { right: props.right, bottom: props.bottom + 12 }]}
    >
      {offer ? <Pill {...props} offer={offer} /> : null}
    </View>
  );
}

// From a style sheet, as react-native-web drops `box-none` from a plain style object.
const sheet = StyleSheet.create({
  over: { position: "absolute", left: 0, paddingHorizontal: 12, alignItems: "center", zIndex: 20, pointerEvents: "box-none" },
});

function Pill({ theme, offer, onUndo, onExpire }: BarProps & { offer: Shown }) {
  const { text } = styles(theme);
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = over || focused;
  const expire = useRef(onExpire);
  expire.current = onExpire;
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => expire.current(), OFFERED);
    return () => clearTimeout(timer);
  }, [offer.turn, held]);
  // A finger reports entering and leaving around a tap.
  const hover = (entered: boolean) => (e: { nativeEvent: unknown }) => {
    if ((e.nativeEvent as { pointerType?: string }).pointerType !== "touch") setOver(entered);
  };
  const pointer = { onPointerEnter: hover(true), onPointerLeave: hover(false) } as ViewProps;
  return (
    <View
      {...pointer}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 16,
        maxWidth: "100%",
        paddingHorizontal: 14,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
        shadowColor: SHADOW,
        shadowOpacity: 0.35,
        shadowRadius: 12,
        elevation: 8,
      }}
    >
      <Text style={[text, { flexShrink: 1 }]} numberOfLines={1}>
        {message(offer)}
      </Text>
      <TextButton theme={theme} icon="Undo2" label="Undo" onPress={onUndo} onFocusChange={setFocused} />
    </View>
  );
}
