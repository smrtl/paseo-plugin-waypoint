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

/**
 * Styles that keep something in view while what is around it scrolls, and that let a sideways
 * scroller scroll down too. Null on native, which has neither.
 */
export const pinned =
  Platform.OS === "web"
    ? ({
        top: { position: "sticky", top: 0, zIndex: 2 },
        left: { position: "sticky", left: 0 },
        bothWays: { overflowY: "auto" },
      } as unknown as { top: object; left: object; bothWays: object })
    : null;

/** The width a scroll bar takes of a view that scrolls down. */
export function scrollBarWidth(view: unknown): number {
  if (Platform.OS !== "web") return 0;
  const element = view as { offsetWidth?: number; clientWidth?: number } | null;
  return (element?.offsetWidth ?? 0) - (element?.clientWidth ?? 0);
}

/** Selects all that is in a text box. Does nothing on native. */
export function selectText(input: unknown): void {
  if (Platform.OS === "web") (input as { select?(): void } | null)?.select?.();
}

/**
 * Calls `close` on Escape while the view is on screen, unless something nearer has the use of the
 * key: an open dialog or menu closes first, and a text box being typed in is left first. Returns a
 * function that stops listening. Does nothing on native.
 */
export function onEscape(view: () => unknown, close: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  type Element = { getClientRects(): { length: number }; contains(other: unknown): boolean; matches(selector: string): boolean; blur(): void };
  type Key = { key: string; repeat: boolean; isComposing: boolean };
  const page = (globalThis as unknown as {
    document: {
      activeElement: Element | null;
      querySelector(selector: string): unknown;
      addEventListener(type: "keydown", listener: (event: Key) => void, capture: boolean): void;
      removeEventListener(type: "keydown", listener: (event: Key) => void, capture: boolean): void;
    };
  }).document;
  const listener = (event: Key) => {
    if (event.key !== "Escape" || event.repeat || event.isComposing) return;
    const root = view() as Element | null;
    if (!root?.getClientRects().length || page.querySelector('[aria-modal="true"]')) return;
    const focused = page.activeElement;
    if (focused?.matches('input, textarea, [contenteditable="true"]')) {
      // Typing elsewhere in Paseo is none of our business. After the box's own handling.
      if (root.contains(focused)) setTimeout(() => focused.blur());
      return;
    }
    close();
  };
  // Ahead of text boxes, which keep their key presses to themselves.
  page.addEventListener("keydown", listener, true);
  return () => page.removeEventListener("keydown", listener, true);
}

/**
 * For an element that is dragged. Tells what kind of pointer presses it ("mouse", "touch" or "pen"), keeps the
 * browser from scrolling with a touch while `keepsTouch` says so, and ignores a click when `dropsClick` does.
 * A mouse or pen that leaves it while pressed is still followed if `follows` says so. `onUp` tells that the press of a
 * mouse or pen is over, and whether it was taken away. Fingers have touch events for that, which go on after the
 * browser has taken their pointer away. Does nothing on native. Returns a function that stops listening.
 */
export function watchPointer(view: unknown, on: { onDown(type: string): void; onUp(cancelled: boolean): void; keepsTouch(): boolean; dropsClick(): boolean; follows(): boolean }): () => void {
  if (Platform.OS !== "web" || !view) return () => {};
  type Listener = (event: { pointerType: string; pointerId: number; buttons: number; cancelable: boolean; preventDefault(): void; stopPropagation(): void }) => void;
  const element = view as {
    setPointerCapture(id: number): void;
    addEventListener(type: string, listener: Listener, options: object): void;
    removeEventListener(type: string, listener: Listener, options: object): void;
  };
  /** Whether the press began here, rather than being dragged in from elsewhere. */
  let pressed = false;
  const down: Listener = (e) => {
    pressed = true;
    on.onDown(e.pointerType);
  };
  const move: Listener = (e) => {
    if (e.cancelable && on.keepsTouch()) e.preventDefault();
  };
  const click: Listener = (e) => {
    if (on.dropsClick()) e.stopPropagation();
  };
  // A quick move is out of the element before it is seen to have moved at all.
  const leave: Listener = (e) => {
    if (pressed && e.buttons === 1 && e.pointerType !== "touch" && on.follows()) element.setPointerCapture(e.pointerId);
    pressed = false;
  };
  const up: Listener = (e) => {
    if (e.pointerType !== "touch") on.onUp(false);
  };
  const cancel: Listener = (e) => {
    if (e.pointerType !== "touch") on.onUp(true);
  };
  element.addEventListener("pointerup", up, {});
  element.addEventListener("pointercancel", cancel, {});
  element.addEventListener("pointerleave", leave, {});
  element.addEventListener("pointerdown", down, { capture: true });
  element.addEventListener("click", click, { capture: true });
  // Browsers take a listener for one that never prevents scrolling unless told.
  element.addEventListener("touchmove", move, { passive: false });
  return () => {
    element.removeEventListener("pointerup", up, {});
    element.removeEventListener("pointercancel", cancel, {});
    element.removeEventListener("pointerleave", leave, {});
    element.removeEventListener("pointerdown", down, { capture: true });
    element.removeEventListener("click", click, { capture: true });
    element.removeEventListener("touchmove", move, {});
  };
}
