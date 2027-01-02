// Filters and sort (spec 11.6).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, type Status } from "../shared/core/model";
import { compareReady } from "../shared/core/ordering";
import type { Item } from "./data";
import { needsInput, priorityColor } from "./colors";
import { MenuItem, Popover, PRIORITY_ICON, styles } from "./ui";

type Group = "priority" | "label" | "only";
export type Sort = "default" | "priority" | "rank" | "created" | "updated";

export const SORTS: { value: Sort; label: string; hint?: string }[] = [
  { value: "default", label: "Default", hint: "Priority, then your order. Done: latest first" },
  { value: "priority", label: "Priority", hint: "In every column, Done too" },
  { value: "rank", label: "Manual order" },
  { value: "created", label: "Newest" },
  { value: "updated", label: "Recently updated" },
];

/** The backlog is a ranked list, so priority order is its default and there is no other. */
export const BACKLOG_SORTS: typeof SORTS = [
  { value: "priority", label: "Priority", hint: "Then your order" },
  ...SORTS.filter((o) => o.value !== "default" && o.value !== "priority"),
];

export interface Filters {
  sort: Sort;
  /** Which of its two priority orders the board had when the backlog chose another order. */
  priorityAs?: "default" | "priority";
  chosen: Record<Group, string[]>;
}

const NONE: Filters = {
  sort: "default",
  chosen: { priority: [], label: [], only: [] },
};

const ONLY = {
  "Needs input": (t: Item) => !!t.attention,
  Ready: (t: Item) => !t.waitingOn.length,
  Waiting: (t: Item) => !!t.waitingOn.length,
  "Agent attached": (t: Item) => !!t.agent,
};

/** Remembered per view while the app is open. */
const remembered = new Map<string, Filters>();

export function useFilters(scope: string) {
  const [filters, setState] = useState(remembered.get(scope) ?? NONE);
  const set = (next: Filters) => {
    remembered.set(scope, next);
    setState(next);
  };
  return [filters, set] as const;
}

/**
 * The filters that apply to a tab. "Show only" says nothing about tasks in the backlog, so that tab
 * leaves it out, and keeps what is chosen for the board.
 */
export const filtersFor = (filters: Filters, tab: string): Filters =>
  tab === "backlog" ? { ...filters, chosen: { ...filters.chosen, only: [] } } : filters;

/** Without the filters that the tab shows. */
const cleared = (filters: Filters, tab: string): Filters => ({
  ...filters,
  chosen: { ...NONE.chosen, only: tab === "backlog" ? filters.chosen.only : [] },
});

export function applyFilters(tasks: Item[], { chosen }: Filters): Item[] {
  const any = (group: Group, values: string[]) =>
    !chosen[group].length || values.some((v) => chosen[group].includes(v));
  return tasks.filter(
    (t) =>
      any("priority", [t.priority]) &&
      any("label", t.labels) &&
      chosen.only.every((name) => ONLY[name as keyof typeof ONLY](t)),
  );
}

/**
 * The default is priority order, which keeps the manual order within each priority, except among
 * done tasks, where the latest come first.
 */
export function compare(sort: Sort, status?: Status) {
  if (sort === "default" && status === "done") sort = "updated";
  return (a: Item, b: Item): number => {
    if (sort === "default" || sort === "priority") return compareReady(a, b);
    if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
    if (sort === "updated") return b.updatedAt.localeCompare(a.updatedAt);
    return a.rank - b.rank;
  };
}

export const activeOf = (filters: Filters) =>
  (Object.entries(filters.chosen) as [Group, string[]][]).flatMap(([group, values]) =>
    values.map((value) => ({ group, value })),
  );

function toggle(filters: Filters, group: Group, value: string): Filters {
  const current = filters.chosen[group];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  return { ...filters, chosen: { ...filters.chosen, [group]: next } };
}

export function FilterMenu(props: {
  theme: PluginTheme;
  tasks: Item[];
  /** Those the figures count. */
  counted: Item[];
  filters: Filters;
  compact: boolean;
  tab: string;
  onChange(filters: Filters): void;
}) {
  const { theme, filters, onChange, compact, tab } = props;
  const { muted, text } = styles(theme);
  const active = activeOf(filtersFor(filters, tab)).length;
  const labels = [...new Set(props.tasks.flatMap((t) => t.labels))].sort();
  const only: Record<keyof typeof ONLY, { icon: string; color?: string }> = {
    "Needs input": { icon: "TriangleAlert", color: needsInput(theme).mark },
    Ready: { icon: "CirclePlay" },
    Waiting: { icon: "Lock" },
    "Agent attached": { icon: "Bot" },
  };
  const groups: { group: Group; title: string; values: { value: string; icon: string; color?: string; count: number }[] }[] = [
    {
      group: "only",
      title: "Show only",
      values: (Object.keys(ONLY) as (keyof typeof ONLY)[]).map((value) => ({
        value,
        ...only[value],
        count: props.counted.filter(ONLY[value]).length,
      })),
    },
    {
      group: "priority",
      title: "Priority",
      values: PRIORITIES.map((value) => ({
        value,
        icon: PRIORITY_ICON[value],
        color: priorityColor(theme, value),
        count: props.counted.filter((t) => t.priority === value).length,
      })),
    },
    {
      group: "label",
      title: "Label",
      values: labels.map((value) => ({ value, icon: "Tag", count: props.counted.filter((t) => t.labels.includes(value)).length })),
    },
  ];
  const color = active ? theme.colors.accent : theme.colors.foregroundMuted;
  return (
    <Popover
      theme={theme}
      label="Filter"
      triggerStyle={{ padding: 6 }}
      trigger={
        compact ? (
          <Icon name="ListFilter" size={16} color={color} />
        ) : (
          <Text style={[text, { color }]}>{active ? `Filter (${active})` : "Filter"}</Text>
        )
      }
    >
      {() => (
        <>
          {active ? <MenuItem theme={theme} label="Clear filters" icon="X" onPress={() => onChange(cleared(filters, tab))} /> : null}
          {groups.map(({ group, title, values }) =>
            values.length && !(tab === "backlog" && group === "only") ? (
              <View key={group}>
                <Text style={[muted, { paddingHorizontal: 8, paddingTop: 8 }]}>{title}</Text>
                {values.map(({ value, icon, color, count }) => (
                  <MenuItem
                    key={value}
                    theme={theme}
                    label={value}
                    icon={icon}
                    color={color}
                    aside={count}
                    checked={filters.chosen[group].includes(value)}
                    onPress={() => onChange(toggle(filters, group, value))}
                  />
                ))}
              </View>
            ) : null,
          )}
        </>
      )}
    </Popover>
  );
}

/** What is filtered out, each removable. Takes no room when nothing is. */
export function FilterChips(props: { theme: PluginTheme; filters: Filters; tab: string; onChange(filters: Filters): void }) {
  const { theme, filters, tab, onChange } = props;
  const { muted, row } = styles(theme);
  const active = activeOf(filtersFor(filters, tab));
  if (!active.length) return null;
  return (
    <View style={row}>
      {active.map(({ group, value }) => (
        <Pressable
          key={`${group}-${value}`}
          accessibilityRole="button"
          accessibilityLabel={`Remove filter ${value}`}
          onPress={() => onChange(toggle(filters, group, value))}
          style={{ flexDirection: "row", gap: 4, alignItems: "center", borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: theme.colors.surface2 }}
        >
          <Text style={muted}>{value}</Text>
          <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" onPress={() => onChange(cleared(filters, tab))}>
        <Text style={muted}>Clear all</Text>
      </Pressable>
    </View>
  );
}
