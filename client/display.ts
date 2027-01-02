// Which project is shown, and how each tab shows its tasks. Kept by Paseo on this device, as a choice made
// for a wide screen need not suit a phone.
import { useSettings } from "@getpaseo/plugin/client";
import { defineSettings } from "@getpaseo/plugin";
import { useEffect, useRef, useState } from "react";
import { overlay, pending, schema, type Display } from "./choices";

const definition = defineSettings({ id: "display", scope: "device", version: 1, schema });
const DEFAULTS = schema.parse({});

/** Chosen but not saved yet. Goes before what is saved, which takes a moment and can fail. */
let chosen: Partial<Display> = {};
/** What was saved when last seen, for while it is read again. */
let known = DEFAULTS;
/** Read once, or failed to. A later read that fails goes back to loading, which must not blank the view. */
let loaded = false;

/** `loading` until what is saved has been read for the first time, or could not be. */
export function useDisplay() {
  const settings = useSettings(definition);
  const [, redraw] = useState(0);
  const saved = settings.status === "ready" ? settings.values : known;
  known = saved;
  const display = overlay(saved, chosen);

  // One that cannot be understood is written over.
  const revision = settings.status === "ready" || settings.status === "invalid" ? settings.revision : null;
  const unsaved = Object.keys(pending(chosen, saved)).length > 0;
  const wanted = JSON.stringify(display);
  // What was tried last, so that one that fails is not tried for ever.
  const tried = useRef("");
  useEffect(() => {
    if (revision === null || settings.saving || !unsaved || tried.current === revision + wanted) return;
    tried.current = revision + wanted;
    const values = JSON.parse(wanted) as Display;
    void settings.save(values, revision).then((done) => {
      // Refused when another window saved meanwhile. Reading that again brings a new revision to try with.
      if (!done) {
        console.warn("Waypoint: the display choices were not saved");
        return settings.reload();
      }
      // No longer ours, so that saving something else later does not bring it back over a newer choice.
      known = values;
      chosen = pending(chosen, values);
    });
  }, [revision, settings.saving, unsaved, wanted]);

  const failed = settings.status === "error" || settings.status === "invalid" ? settings.error : null;
  useEffect(() => {
    if (failed) console.warn(`Waypoint: the display choices could not be read: ${failed}`);
  }, [failed]);

  const choose = (next: Partial<Display>) => {
    const views = { ...chosen.views };
    // Moved to the end, as the one changed last.
    for (const [scope, filters] of Object.entries(next.views ?? {})) {
      delete views[scope];
      views[scope] = filters;
    }
    chosen = { ...chosen, ...next, views };
    // Choosing what is saved already is nothing to keep, and would later undo another window's choice.
    // While a save is on its way, what is saved is about to change.
    if (!settings.saving) chosen = pending(chosen, saved);
    redraw((n) => n + 1);
  };
  loaded ||= settings.status !== "loading";
  return { display, choose, loading: !loaded };
}
