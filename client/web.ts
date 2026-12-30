// The only file that looks at the DOM. Everything here does nothing on native.
import { Platform } from "react-native";

/** Whether a press landed on a link inside what was pressed, so the link alone should act. */
export function onLink(event: unknown): boolean {
  if (Platform.OS !== "web") return false;
  const target = (event as { nativeEvent?: { target?: { closest?(selector: string): unknown } } }).nativeEvent?.target;
  return !!target?.closest?.('a, [role="link"]');
}

/**
 * The color the host drew a piece of text in, somewhere inside a view. For host colors that the
 * plugin theme does not carry, such as that of Markdown links. Null on native.
 */
export function colorOfText(view: unknown, text: string): string | null {
  if (Platform.OS !== "web") return null;
  type Element = { textContent: string | null; children: { length: number } };
  const root = view as { querySelectorAll?(selector: string): Iterable<Element> } | null;
  const style = (globalThis as { getComputedStyle?(element: unknown): { color: string } }).getComputedStyle;
  const found = [...(root?.querySelectorAll?.("*") ?? [])].find((e) => !e.children.length && e.textContent === text);
  return found && style ? style(found).color : null;
}
