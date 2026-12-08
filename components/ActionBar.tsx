"use client";

import { type ReactNode, useState } from "react";
import type { FetchOutcome } from "@/lib/fetchers";
import { FetchBar, type FetchNote } from "./FetchBar";

/**
 * A page's sticky action row: [Fetch Now] first, then (after a divider) any
 * page-specific controls, e.g. the weather page's Temp / Rain/Wind toggle.
 * It sticks to the top while scrolling and wraps onto more lines when narrow.
 * Fetch results show under the row, inside the bar. `hint` is small text next
 * to the button (e.g. a credit cost).
 */
export function ActionBar({
  onFetch,
  hint,
  children,
}: {
  onFetch: () => Promise<FetchOutcome>;
  hint?: string;
  children?: ReactNode;
}) {
  const [note, setNote] = useState<FetchNote>({ msg: null, errors: [] });
  return (
    // -mx-4/px-4: the backdrop spans <main>'s side padding. -my-2 offsets the
    // bar's own padding so it takes the same room in the page flow as before.
    // z-30: above the tables' floating "%" toggles (MatrixFrame, z-20).
    <div className="sticky top-0 z-30 -mx-4 -my-2 bg-background/85 px-4 py-2 backdrop-blur">
      <div className="flex flex-wrap items-center gap-1">
        <FetchBar onFetch={onFetch} onResult={setNote} />
        {hint && <span className="ml-1 text-xs text-muted">{hint}</span>}
        {children && (
          <>
            <span aria-hidden className="mx-2 h-6 w-px bg-border" />
            {children}
          </>
        )}
      </div>
      {note.msg && <p className="mt-1.5 text-xs text-muted">{note.msg}</p>}
      {note.errors.map((e, i) => (
        <p key={i} className="mt-1.5 text-xs text-down">
          {e}
        </p>
      ))}
    </div>
  );
}
