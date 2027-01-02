// The settings pages: one column in the middle, of Paseo's own settings sections, cards and rows.
import { View } from "react-native";

/** Wide enough for a label beside its control, narrow enough for the eye to follow. */
export const FORM_WIDTH = 640;

export function Page({ children }: { children: React.ReactNode }) {
  return <View style={{ width: "100%", maxWidth: FORM_WIDTH, alignSelf: "center" }}>{children}</View>;
}

/** What stands at the end of a row when that is more than one thing. */
export function Controls({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>{children}</View>;
}
