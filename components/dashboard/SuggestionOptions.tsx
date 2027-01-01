"use client";

// One shared look for every suggestion / option message in chat:
// full-width dashed-border buttons under the agent's message, left-aligned
// semibold text, soft rounded corners — the style Prince picked.
import type { ReactNode } from "react";

export type SuggestionOption = {
  key: string;
  label: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** the quiet way out ("No thanks", "Turn off") — same shape, muted text */
  quiet?: boolean;
};

export default function SuggestionOptions({ options }: { options: SuggestionOption[] }) {
  if (!options.length) return null;
  return (
    <div className="mt-3 flex w-full flex-col gap-2">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          disabled={o.disabled}
          onClick={o.onClick}
          className={`w-full rounded-[12px] border border-dashed border-line px-3.5 py-2.5 text-left text-[13.5px] font-semibold leading-snug transition-colors hover:bg-panel2/60 active:bg-panel2 disabled:opacity-50 ${
            o.quiet ? "font-medium text-muted" : "text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
