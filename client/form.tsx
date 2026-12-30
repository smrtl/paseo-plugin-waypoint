// The building blocks of the settings pages: a narrow column of labelled controls.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { Dropdown, styles, type Option } from "./ui";

/** Wide enough for a label beside its control, narrow enough for the eye to follow. */
export const FORM_WIDTH = 560;

export function sectionTitle(theme: PluginTheme) {
  return { ...styles(theme).text, fontSize: (theme.fontSize?.base ?? 14) + 2, fontWeight: "700" as const };
}

export function FormSection(props: { theme: PluginTheme; title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={sectionTitle(props.theme)}>
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

/** Label left, control right; the control drops underneath when there is no room. */
export function FormRow(props: { theme: PluginTheme; label: string; hint?: string; children: React.ReactNode }) {
  const { text, muted } = styles(props.theme);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4, alignItems: "flex-start" }}>
      <View style={{ width: 210, paddingTop: 7 }}>
        <Text style={text}>{props.label}</Text>
        {props.hint ? <Text style={muted}>{props.hint}</Text> : null}
      </View>
      <View style={{ flexGrow: 1, flexBasis: 220, alignItems: "stretch" }}>{props.children}</View>
    </View>
  );
}

export function Select<V extends string>(props: {
  theme: PluginTheme;
  label: string;
  value: V;
  options: Option<V>[];
  onChange(value: V): void;
}) {
  return <Dropdown<V> {...props} boxed />;
}

export function Toggle(props: { theme: PluginTheme; value: boolean; label: string; onChange(value: boolean): void }) {
  const { theme, value } = props;
  return (
    <Dropdown<"yes" | "no">
      theme={theme}
      boxed
      label={props.label}
      value={value ? "yes" : "no"}
      options={[
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ]}
      onChange={(next) => props.onChange(next === "yes")}
    />
  );
}

/** One entry of a list: what it is on the left, what can be done with it on the right. */
export function ListCard(props: { theme: PluginTheme; children: React.ReactNode }) {
  return (
    <View
      style={{ flexDirection: "row", gap: 8, alignItems: "center", padding: 10, borderRadius: 8, borderWidth: 1, borderColor: props.theme.colors.border }}
    >
      {props.children}
    </View>
  );
}

/** A framed block that sets itself apart, for what cannot be taken lightly. */
export function DangerZone(props: { theme: PluginTheme; children: React.ReactNode }) {
  const { theme } = props;
  const color = theme.colors.statusDanger;
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: color }}>
      <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
        <Icon name="TriangleAlert" size={16} color={color} />
        <Text accessibilityRole="header" style={[sectionTitle(theme), { color }]}>
          Danger zone
        </Text>
      </View>
      {props.children}
    </View>
  );
}
