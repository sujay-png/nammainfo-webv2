"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type NoteSaveStatus = "idle" | "saving" | "saved" | "error";

const norm = (s: string) => s.trim();

/**
 * A contact's note that saves itself:
 *  - about a second after typing stops,
 *  - when the box loses focus or the sheet closes (Back, X, tapping outside),
 *  - when the page is hidden or left (phone Back button, switching apps),
 *  - or straight away with the Save button.
 * Saves run one after another, so an older text never overwrites a newer one.
 */
export function useNoteAutosave(
  initial: string,
  save: (note: string | null) => Promise<boolean>,
  delayMs = 900
) {
  const [value, setValueState] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [status, setStatus] = useState<NoteSaveStatus>("idle");

  const valueRef = useRef(initial);
  const savedRef = useRef(initial);
  const saveRef = useRef(save);
  saveRef.current = save;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);

  const runSave = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (norm(valueRef.current) === norm(savedRef.current)) return queue.current;
    if (mounted.current) setStatus("saving");
    queue.current = queue.current.then(async () => {
      const text = valueRef.current;
      if (norm(text) === norm(savedRef.current)) {
        if (mounted.current) setStatus("saved");
        return;
      }
      let ok = false;
      try {
        ok = await saveRef.current(norm(text) || null);
      } catch {
        ok = false;
      }
      if (ok) {
        savedRef.current = text;
        if (mounted.current) setSaved(text);
      }
      if (mounted.current) setStatus(ok ? (norm(valueRef.current) === norm(text) ? "saved" : "saving") : "error");
    });
    return queue.current;
  }, []);

  const setValue = useCallback(
    (next: string) => {
      valueRef.current = next;
      setValueState(next);
      setStatus((s) => (s === "saving" ? s : "idle"));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(runSave, delayMs);
    },
    [runSave, delayMs]
  );

  // Phone Back button / switching apps / closing the tab: save now.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") runSave();
    };
    window.addEventListener("pagehide", runSave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", runSave);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [runSave]);

  // Sheet closed or page navigated away inside the app: save what's left.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runSave();
    };
  }, [runSave]);

  return {
    value,
    setValue,
    status,
    dirty: norm(value) !== norm(saved),
    /** Save now (Save button, retry). */
    save: () => void runSave(),
    /** Save if anything changed (blur, close). */
    flush: () => void runSave(),
  };
}
