// What is typed or unfolded, remembered while the app is open, so that going elsewhere and back finds it again.
import { useRef, useState } from "react";

const kept = new Map<string, unknown>();

/** Like `useState`, under a name that other places can share. The name stays the same while mounted. */
export function useKept<T>(name: string, initial: T): [T, (next: T | ((was: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(name) ? (kept.get(name) as T) : initial));
  const latest = useRef(value);
  const set = (next: T | ((was: T) => T)) => {
    latest.current = typeof next === "function" ? (next as (was: T) => T)(latest.current) : next;
    kept.set(name, latest.current);
    setValue(latest.current);
  };
  return [value, set];
}

/** Forgets everything whose name starts like this, once it is sent. */
export function forget(start: string): void {
  for (const name of kept.keys()) if (name.startsWith(start)) kept.delete(name);
}
