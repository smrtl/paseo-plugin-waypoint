// Which project is shown, and how each tab shows its tasks. Kept by Paseo on this device, as a choice made
// for a wide screen need not suit a phone.
import { useSettings } from "@getpaseo/plugin/client";
import { defineSettings } from "@getpaseo/plugin";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

/** How the rows of the Backlog and the Inbox show their task: unfolded in place, or in the task panel. */
const rows = z.enum(["auto", "list", "drawer"]).catch("auto");

const schema = z.object({
  // A value that is absent, or that another version wrote, gives way to the default.
  board: z.enum(["auto", "columns", "list"]).catch("auto"),
  cancelled: z.boolean().catch(false),
  backlog: rows,
  inbox: rows,
  /** An ID, or "all". One that is gone by now shows all too. */
  project: z.string().catch("all"),
});
export type Display = z.infer<typeof schema>;

const definition = defineSettings({ id: "display", scope: "device", version: 1, schema });
const DEFAULTS = schema.parse({});

/** Chosen but not saved yet. Goes before what is saved, which takes a moment and can fail. */
let chosen: Partial<Display> = {};
/** What was saved when last seen, for while it is read again. */
let known = DEFAULTS;

export function useDisplay(): [Display, (next: Partial<Display>) => void] {
  const settings = useSettings(definition);
  const [, redraw] = useState(0);
  const saved = settings.status === "ready" ? settings.values : known;
  known = saved;
  const display = { ...saved, ...chosen };

  const revision = settings.status === "ready" ? settings.revision : null;
  const unsaved = (Object.keys(chosen) as (keyof Display)[]).some((key) => chosen[key] !== saved[key]);
  const wanted = JSON.stringify(display);
  // What was tried last, so that one that fails is not tried for ever.
  const tried = useRef("");
  useEffect(() => {
    if (revision === null || settings.saving || !unsaved || tried.current === revision + wanted) return;
    tried.current = revision + wanted;
    const values = JSON.parse(wanted) as Display;
    void settings.save(values, revision).then((done) => {
      // Refused when another window saved meanwhile. Reading that again brings a new revision to try with.
      if (!done) return settings.reload();
      // No longer ours, so that saving something else later does not bring it back over a newer choice.
      known = values;
      chosen = Object.fromEntries(Object.entries(chosen).filter(([key, value]) => value !== values[key as keyof Display]));
    });
  }, [revision, settings.saving, unsaved, wanted]);

  const choose = (next: Partial<Display>) => {
    chosen = { ...chosen, ...next };
    redraw((n) => n + 1);
  };
  return [display, choose];
}
