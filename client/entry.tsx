// The rows of the Backlog, the Inbox and the board's list: two lines each, in titled groups, which can unfold.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { Priority } from "../shared/core/model";
import type { Found } from "../shared/core/search";
import { priorityColor, rowColor } from "./colors";
import { Marked, Match } from "./search";
import { styles, TextButton } from "./ui";

/** Narrow enough for the eye to follow a text from one line to the next. */
const READABLE = 800;
const LEAD = 20;

/** The surface of a row, outlined while its task is in the task panel. */
export const rowStyle = (theme: PluginTheme, selected: boolean) => ({
  borderRadius: 6,
  borderWidth: 1,
  borderColor: selected ? theme.colors.foreground : "transparent",
  backgroundColor: rowColor(theme),
});

/** The two lines of a row, beside what leads it. A press anywhere on them counts, except around a checkbox. */
export function RowText(props: {
  theme: PluginTheme;
  lead: React.ReactNode;
  /** For a lead with a press of its own, such as a checkbox. */
  leadPresses?: boolean;
  title: string;
  /** The second line, kept to one line. */
  meta: React.ReactNode;
  /** At the far end of the title. */
  end?: React.ReactNode;
  /** Shows all of a long title. */
  full?: boolean;
  /** While searching, a third line saying where it matched. */
  found?: Found | null;
  selected: boolean;
  /** For a row that unfolds, whether it is. */
  expanded?: boolean;
  onPress(): void;
}) {
  const { text, muted } = styles(props.theme);
  const lead = <View style={{ width: LEAD, alignItems: "center", alignSelf: "flex-start", paddingTop: 1 }}>{props.lead}</View>;
  return (
    <View style={{ flexDirection: "row" }}>
      {props.leadPresses ? <View style={{ paddingLeft: 8, paddingTop: 8 }}>{lead}</View> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.expanded, selected: props.selected }}
        onPress={props.onPress}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 8, padding: 8 }}
      >
        {props.leadPresses ? null : lead}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={props.full ? undefined : 1} style={[text, { fontWeight: "600" }]}>
            <Marked theme={props.theme}>{props.title}</Marked>
          </Text>
          <Text numberOfLines={1} style={muted}>
            {props.meta}
          </Text>
          {props.found ? (
            <Text numberOfLines={1} style={muted}>
              <Match theme={props.theme} found={props.found} />
            </Text>
          ) : null}
        </View>
        {props.end ? <View style={{ flexDirection: "row", gap: 8, height: 18, alignItems: "center" }}>{props.end}</View> : null}
      </Pressable>
    </View>
  );
}

/** A task's priority and labels, as rows give them. What is put between them is cut off after the labels are. */
export function Facts({ theme, priority, labels, children }: { theme: PluginTheme; priority: Priority; labels: string[]; children?: React.ReactNode }) {
  return (
    <>
      <Text style={{ color: priorityColor(theme, priority) }}>{priority}</Text>
      {children}
      {labels.map((label) => ` · ${label}`)}
    </>
  );
}

export function Entry(props: {
  theme: PluginTheme;
  /** In front of the title: an icon or a checkbox. */
  lead: React.ReactNode;
  leadPresses?: boolean;
  title: string;
  age: string;
  found?: Found | null;
  /** The second line, kept to one line. */
  meta: React.ReactNode;
  /** What is left out of the second line once it can be read below. */
  preview: string;
  open: boolean;
  /** Whether a press unfolds it. If not, it shows the task in the task panel. */
  unfolds: boolean;
  /** Shown in the task panel now. */
  selected: boolean;
  compact: boolean;
  onPress(): void;
  children: React.ReactNode;
}) {
  const { theme, open } = props;
  const { muted } = styles(theme);
  return (
    <View style={rowStyle(theme, props.selected)}>
      <RowText
        theme={theme}
        lead={props.lead}
        leadPresses={props.leadPresses}
        title={props.title}
        found={props.found}
        meta={
          <>
            {props.meta}
            {!open && props.preview ? ` · ${props.preview}` : ""}
          </>
        }
        end={
          <>
            <Text style={muted}>{props.age}</Text>
            {props.unfolds ? <Arrow theme={theme} open={open} /> : null}
          </>
        }
        full={open}
        expanded={props.unfolds ? open : undefined}
        selected={props.selected}
        onPress={props.onPress}
      />
      {open ? <Unfolded compact={props.compact}>{props.children}</Unfolded> : null}
    </View>
  );
}

/** At the far end of a row that unfolds. */
export const Arrow = ({ theme, open }: { theme: PluginTheme; open: boolean }) => (
  <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
);

/** What a row unfolds into, under its title where there is room for that. */
export function Unfolded(props: { compact: boolean; children: React.ReactNode }) {
  return (
    <View style={{ gap: 12, maxWidth: READABLE, padding: 8, paddingTop: 4, paddingBottom: 12, paddingLeft: props.compact ? 8 : 8 + LEAD + 8 }}>
      {props.children}
    </View>
  );
}

/** A group of rows under a title of any kind. */
export function EntryGroup(props: { title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", columnGap: 16, minHeight: 28 }}>
        {props.title}
        {props.actions}
      </View>
      {props.children}
    </View>
  );
}

/** A titled group of rows. */
export function Entries(props: {
  theme: PluginTheme;
  title: string;
  color?: string;
  count: number;
  /** At the far end of the title, so that it coming and going moves nothing. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { text, muted } = styles(props.theme);
  return (
    <EntryGroup
      actions={props.actions}
      title={
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text accessibilityRole="header" style={[text, { fontWeight: "600" }, props.color ? { color: props.color } : null]}>
            {props.title}
          </Text>
          <Text style={muted}>{props.count}</Text>
        </View>
      }
    >
      {props.children}
    </EntryGroup>
  );
}

/** For the title of a group whose rows can be picked: picks them all or none, then what to do with those picked. */
export function Picking(props: { theme: PluginTheme; total: number; picked: number; onAll(): void; onNone(): void; children: React.ReactNode }) {
  const { theme } = props;
  return (
    <>
      {props.picked < props.total ? <TextButton theme={theme} muted icon="ListChecks" label="Select all" onPress={props.onAll} /> : null}
      {props.picked ? (
        <>
          <TextButton theme={theme} muted icon="ListX" label="Clear" onPress={props.onNone} />
          {props.children}
        </>
      ) : null}
    </>
  );
}
