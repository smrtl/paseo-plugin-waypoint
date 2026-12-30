// Search, filters and sort (spec 11.6).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PRIORITIES, STATUSES, type Task } from "../shared/core/model";
import { compareReady } from "../shared/core/ordering";
import type { Item } from "./data";
import { MenuItem, Popover, STATUS, styles } from "./ui";

type Group = "priority" | "status" | "label" | "preset" | "only";
export type Sort = "priority" | "rank" | "created" | "updated";

export const SORTS: { value: Sort; label: string }[] = [
  { value: "priority", label: "Priority" },
  { value: "rank", label: "Manual order" },
  { value: "created", label: "Newest" },
  { value: "updated", label: "Recently updated" },
];

export interface Filters {
  search: string;
  sort: Sort;
  chosen: Record<Group, string[]>;
}

const NONE: Filters = {
  search: "",
  sort: "priority",
  chosen: { priority: [], status: [], label: [], preset: [], only: [] },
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

const presetsOf = (t: Item) => [
  t.developerPreset ?? t.project.defaultDeveloperPreset,
  t.reviewerPreset ?? t.project.defaultReviewerPreset,
];

export function applyFilters(tasks: Item[], { search, chosen }: Filters): Item[] {
  const wanted = search.trim().toLowerCase();
  const any = (group: Group, values: string[]) =>
    !chosen[group].length || values.some((v) => chosen[group].includes(v));
  return tasks.filter(
    (t) =>
      (!wanted || `${t.key} ${t.title}`.toLowerCase().includes(wanted)) &&
      any("priority", [t.priority]) &&
      any("status", [t.status]) &&
      any("label", t.labels) &&
      any("preset", presetsOf(t)) &&
      chosen.only.every((name) => ONLY[name as keyof typeof ONLY](t)),
  );
}

/** Priority order keeps the manual order within each priority. */
export function compare(sort: Sort) {
  return (a: Item, b: Item): number => {
    if (sort === "priority") return compareReady(a as unknown as Task, b as unknown as Task);
    if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
    if (sort === "updated") return b.updatedAt.localeCompare(a.updatedAt);
    return a.rank - b.rank;
  };
}

export const activeOf = (filters: Filters) =>
  (Object.entries(filters.chosen) as [Group, string[]][]).flatMap(([group, values]) =>
    values.map((value) => ({ group, value })),
  );

const labelOf = (group: Group, value: string) =>
  group === "status" ? STATUS[value as keyof typeof STATUS].label : value;

function toggle(filters: Filters, group: Group, value: string): Filters {
  const current = filters.chosen[group];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  return { ...filters, chosen: { ...filters.chosen, [group]: next } };
}

export function FilterMenu(props: {
  theme: PluginTheme;
  tasks: Item[];
  filters: Filters;
  compact: boolean;
  onChange(filters: Filters): void;
}) {
  const { theme, filters, onChange, compact } = props;
  const { muted, text } = styles(theme);
  const active = activeOf(filters).length;
  const unique = (values: string[]) => [...new Set(values)].sort();
  const groups: [Group, string, string[]][] = [
    ["only", "Show only", Object.keys(ONLY)],
    ["priority", "Priority", [...PRIORITIES]],
    ["status", "Status", [...STATUSES]],
    ["label", "Label", unique(props.tasks.flatMap((t) => t.labels))],
    ["preset", "Preset", unique(props.tasks.flatMap(presetsOf))],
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
      {() =>
        groups.map(([group, title, values]) =>
          values.length ? (
            <View key={group}>
              <Text style={[muted, { paddingHorizontal: 8, paddingTop: 8 }]}>{title}</Text>
              {values.map((value) => (
                <MenuItem
                  key={value}
                  theme={theme}
                  label={labelOf(group, value)}
                  checked={filters.chosen[group].includes(value)}
                  onPress={() => onChange(toggle(filters, group, value))}
                />
              ))}
            </View>
          ) : null,
        )
      }
    </Popover>
  );
}

/** What is filtered out, each removable. Takes no room when nothing is. */
export function FilterChips(props: { theme: PluginTheme; filters: Filters; onChange(filters: Filters): void }) {
  const { theme, filters, onChange } = props;
  const { muted, row } = styles(theme);
  const active = activeOf(filters);
  if (!active.length) return null;
  return (
    <View style={row}>
      {active.map(({ group, value }) => (
        <Pressable
          key={`${group}-${value}`}
          accessibilityRole="button"
          accessibilityLabel={`Remove filter ${labelOf(group, value)}`}
          onPress={() => onChange(toggle(filters, group, value))}
          style={{ flexDirection: "row", gap: 4, alignItems: "center", borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: theme.colors.surface2 }}
        >
          <Text style={muted}>{labelOf(group, value)}</Text>
          <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" onPress={() => onChange({ ...filters, chosen: NONE.chosen })}>
        <Text style={muted}>Clear all</Text>
      </Pressable>
    </View>
  );
}
