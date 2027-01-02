// Keeps what is being typed above the on-screen keyboard, which Paseo does not do for a plugin's
// screen. Browsers see to it themselves, so nothing here does anything on the web.
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { createContext, useEffect, useRef, useState, type ComponentRef, type RefObject } from "react";
import { Dimensions, Keyboard, Platform, TextInput, View, type ScrollViewProps } from "react-native";

/** Room left under the focused box for the buttons that send it. */
const UNDER = 56;

/** How much of the view's bottom the keyboard covers. */
export function useKeyboardOverlap(view: RefObject<View | null>): number {
  const [overlap, setOverlap] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const shown = Keyboard.addListener("keyboardDidShow", (e) => {
      // iOS reports 0 for the top with "Prefer Cross-Fade Transitions" on.
      const top = e.endCoordinates.screenY || Dimensions.get("window").height - e.endCoordinates.height;
      // Measured, so that nothing is added where the system has already made room.
      view.current?.measureInWindow((_, y, __, height) => setOverlap(Math.max(0, y + height - top)));
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => setOverlap(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [view]);
  return overlap;
}

/**
 * Keeps the scroll view around it from scrolling, for what is dragged in it by a finger. Browsers are told in
 * another way (`watchPointer`), as there this would take the scroll bar away.
 */
export const ScrollLock = createContext<(locked: boolean) => void>(() => {});

/** A scroll view that brings the focused text box back into sight when the keyboard shrinks it. */
export function FormScroll(props: ScrollViewProps) {
  const frame = useRef<View>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const [locked, setLocked] = useState(false);
  const reveal = () => {
    if (Platform.OS === "web" || !Keyboard.isVisible()) return;
    const input = TextInput.State.currentlyFocusedInput();
    frame.current?.measureInWindow((left, top, width, height) =>
      input?.measureInWindow((x, y, _, h) => {
        // Another scroll view's box, such as one in the task panel beside this list.
        if (x < left || x >= left + width) return;
        // No further than the top of the box, for one taller than the room there is.
        const by = Math.min(y + h + UNDER - (top + height), y - top);
        if (by > 0) scroller.current?.scrollTo({ y: offset.current + by });
      }),
    );
  };
  return (
    <View ref={frame} collapsable={false} style={{ flex: 1, minHeight: 0 }} onLayout={reveal}>
      <ScrollView
        {...props}
        {...(locked && Platform.OS !== "web" ? { scrollEnabled: false } : null)}
        ref={scroller}
        style={{ flex: 1 }}
        // A button beside the box works on the first press, without closing the keyboard first.
        keyboardShouldPersistTaps="handled"
        onScroll={(e) => {
          offset.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
      >
        <ScrollLock.Provider value={setLocked}>{props.children}</ScrollLock.Provider>
      </ScrollView>
    </View>
  );
}
