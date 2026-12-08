"use client";

import { useState } from "react";
import { useDemoState } from "@/lib/hooks";
import { store } from "@/lib/store";
import type { BackupBlob } from "@/lib/types";

/**
 * "Try Demo Data": a large floating button, shown only while the app is empty
 * (nothing tracked, no home location). Loads the real checks recorded daily by
 * the demo-data GitHub Action (/api/demo-data) through the backup import.
 * Sits above the section switcher (PageSwitcher, fixed at bottom-6).
 */
export function DemoButton() {
  const state = useDemoState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!state?.empty) return null;

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const res = (await (await fetch("/api/demo-data")).json()) as
        | { ok: true; blob: BackupBlob }
        | { ok: false; error: string };
      if (!res.ok) setError(res.error);
      else await store.loadDemo(res.blob);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the demo data.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4">
      <button
        onClick={load}
        disabled={busy}
        className="pointer-events-auto rounded-full bg-foreground px-7 py-3 text-base font-semibold text-background shadow-lg shadow-black/20 transition-transform hover:scale-[1.03] active:scale-[0.98] disabled:opacity-60 motion-reduce:transition-none"
      >
        {busy ? "Loading demo…" : "Try Demo Data"}
      </button>
      {error && (
        <p className="pointer-events-auto rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-down shadow">
          {error}
        </p>
      )}
    </div>
  );
}

/** Slim strip under the nav while demo data is loaded, with a way out. */
export function DemoBanner() {
  const state = useDemoState();
  const [busy, setBusy] = useState(false);
  if (!state?.demo) return null;

  async function clear() {
    setBusy(true);
    try {
      await store.clearDemo();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-b border-border bg-surface">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-xs text-muted">
        <span>
          You&apos;re looking at demo data: real checks, recorded once a day.
        </span>
        <button
          onClick={clear}
          disabled={busy}
          className="font-medium text-foreground underline underline-offset-2 hover:text-down disabled:opacity-50"
        >
          {busy ? "Clearing…" : "Clear demo data"}
        </button>
      </div>
    </div>
  );
}
