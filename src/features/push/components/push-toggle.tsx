"use client";

import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { SHOW_INSTALL_EVENT } from "@/features/install-app/components/add-to-home-screen-popup";
import { disablePush, enablePush, getPushState, type PushState } from "@/features/push/browser";

/** Switch that turns alerts on or off for this phone or computer. */
export function PushToggle({
  label,
  description,
  className = "",
}: {
  label: string;
  /** What they will be alerted about. */
  description: string;
  className?: string;
}) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      getPushState()
        .then((s) => mounted && setState(s))
        .catch(() => mounted && setState("unsupported"));
    };
    refresh();
    // They may have changed it in the browser's settings and come back.
    window.addEventListener("focus", refresh);
    return () => {
      mounted = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  if (state === null || state === "unsupported") return null;

  async function toggle() {
    if (state === "needs-install") {
      window.dispatchEvent(new Event(SHOW_INSTALL_EVENT));
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (state === "on") {
        await disablePush();
        setState("off");
      } else {
        setState(await enablePush());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const note =
    error ||
    (state === "blocked"
      ? "Blocked. Allow notifications for this site in your browser settings."
      : state === "needs-install"
        ? "Add Namma Info to your home screen first, then turn this on."
        : description);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={state === "on"}
      disabled={busy || state === "blocked"}
      onClick={toggle}
      className={`flex w-full items-center gap-3 rounded-[5px] px-4 py-3 text-left transition enabled:cursor-pointer enabled:hover:bg-[var(--accent)] ${className}`}
    >
      <Bell size={18} className="shrink-0 text-[var(--muted-foreground)]" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug text-[var(--foreground)]">{label}</span>
        <span className="mt-0.5 block text-xs leading-snug text-[var(--muted-foreground)]" aria-live="polite">
          {note}
        </span>
      </span>
      <span
        aria-hidden
        className={`flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors ${
          state === "on"
            ? "justify-end border-[var(--primary)] bg-[var(--primary)]"
            : "justify-start border-[var(--border)] bg-[var(--accent)]"
        } ${busy || state === "blocked" ? "opacity-50" : ""}`}
      >
        <span
          className={`h-3.5 w-3.5 rounded-full ${
            state === "on" ? "bg-[var(--background)]" : "bg-[var(--muted-foreground)]"
          }`}
        />
      </span>
    </button>
  );
}
