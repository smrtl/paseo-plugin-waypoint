// The quick filter and sort bar (spec 11.6).
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import { PRIORITIES, STATUSES } from "../shared/core/model";
import { compareReady } from "../shared/core/ordering";
import type { Task } from "../shared/core/model";
import type { Item } from "./data";
import { Button, Field, STATUS, styles } from "./ui";

type Group = "priority" | "status" | "label" | "preset" | "only";
export type Sort = "rank" | "priority" | "created" | "updated";

export interface Filters {
  search: string;
  sort: Sort;
  chosen: Record<Group, string[]>;
}

const NONE: Filters = {
  search: "",
  sort: "rank",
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

export function compare(sort: Sort) {
  return (a: Item, b: Item): number => {
    if (sort === "priority") return compareReady(a as unknown as Task, b as unknown as Task);
    if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
    if (sort === "updated") return b.updatedAt.localeCompare(a.updatedAt);
    return a.rank - b.rank;
  };
}

export function FilterBar(props: {
  theme: PluginTheme;
  tasks: Item[];
  filters: Filters;
  onChange(filters: Filters): void;
}) {
  const { theme, filters, onChange } = props;
  const { muted, row } = styles(theme);
  const [open, setOpen] = useState(false);
  const [resets, setResets] = useState(0);
  const active = Object.values(filters.chosen).flat().length;
  const unique = (values: string[]) => [...new Set(values)].sort();
  const groups: [Group, string, string[], (value: string) => string][] = [
    ["only", "Show only", Object.keys(ONLY), (v) => v],
    ["priority", "Priority", [...PRIORITIES], (v) => v],
    ["status", "Status", [...STATUSES], (v) => STATUS[v as keyof typeof STATUS].label],
    ["label", "Label", unique(props.tasks.flatMap((t) => t.labels)), (v) => v],
    ["preset", "Preset", unique(props.tasks.flatMap(presetsOf)), (v) => v],
  ];
  const toggle = (group: Group, value: string) => {
    const current = filters.chosen[group];
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    onChange({ ...filters, chosen: { ...filters.chosen, [group]: next } });
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={row}>
        <View style={{ flexGrow: 1, minWidth: 140 }}>
          <Field
            key={resets}
            theme={theme}
            label="Search"
            initial={filters.search}
            onChange={(search) => onChange({ ...filters, search })}
          />
        </View>
        <Button theme={theme} label={active ? `Filter (${active})` : "Filter"} onPress={() => setOpen(!open)} />
        <Button
          theme={theme}
          label={`Sort: ${filters.sort}`}
          onPress={() => {
            const order: Sort[] = ["rank", "priority", "created", "updated"];
            onChange({ ...filters, sort: order[(order.indexOf(filters.sort) + 1) % order.length] });
          }}
        />
        {active || filters.search ? (
          <Button
            theme={theme}
            label="Clear"
            onPress={() => {
              onChange({ ...NONE, sort: filters.sort });
              setResets((n) => n + 1);
            }}
          />
        ) : null}
      </View>
      {open
        ? groups.map(([group, title, values, label]) =>
            values.length ? (
              <View key={group} style={row}>
                <Text style={[muted, { width: 70 }]}>{title}</Text>
                {values.map((value) => (
                  <Button
                    key={value}
                    theme={theme}
                    label={label(value)}
                    selected={filters.chosen[group].includes(value)}
                    onPress={() => toggle(group, value)}
                  />
                ))}
              </View>
            ) : null,
          )
        : null}
    </View>
  );
}
