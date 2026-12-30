// The only file that looks at the DOM. Everything here does nothing on native.
import { Platform } from "react-native";

/** Whether a press landed on a link inside what was pressed, so the link alone should act. */
export function onLink(event: unknown): boolean {
  if (Platform.OS !== "web") return false;
  const target = (event as { nativeEvent?: { target?: { closest?(selector: string): unknown } } }).nativeEvent?.target;
  return !!target?.closest?.('a, [role="link"]');
}
