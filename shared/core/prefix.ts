// The key prefix a project gets when nobody chooses one.

/** Initials for a name of several words, otherwise its first letters. */
export function suggestPrefix(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter((w) => /^[A-Za-z]/.test(w));
  const prefix = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "PRJ").slice(0, 3);
  return prefix.slice(0, 5).toUpperCase();
}
