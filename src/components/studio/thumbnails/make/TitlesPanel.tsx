"use client";

/** Titles beside the picture (#614): one is chosen for each concept, or one is decided for all of them. */
import { useState } from "react";
import { Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";
import { MAKE_LIMITS, type Concept, type Project } from "@/lib/video/thumbnails/make/project";

/** From here a phone may cut a title off. */
const SHOWN = 60;

export function TitlesPanel({ project, concept, busy, onTitle, onLock, onAsk }: { project: Project; concept: Concept; busy: boolean; onTitle: (title: string) => void; onLock: (title: string, locked: boolean) => void; onAsk: (words: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const { titleLocked, title: decided } = project.brief;
  const title = text ?? concept.title;
  const save = () => {
    if (text !== null && text.trim() !== concept.title) onTitle(text.trim());
    setText(null);
  };
  return (
    <div>
      <h2 className="text-[15px] font-semibold text-ink">Title</h2>
      <label className="mt-2 block">
        <span className="sr-only">The title shown with this thumbnail</span>
        <textarea
          rows={2}
          maxLength={MAKE_LIMITS.title}
          value={title}
          onChange={(e) => setText(e.target.value.replace(/\n/g, " "))}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.currentTarget.blur();
          }}
          className="field !min-h-[72px] !text-[15px] !font-semibold"
        />
      </label>
      <p className={cn("num mt-1 text-[12.5px]", title.length > SHOWN ? "text-alert" : "text-graphite")}>
        {title.length} characters{title.length > SHOWN ? `. Phones may cut it after about ${SHOWN}.` : ""}
      </p>
      <label className="mt-3 flex cursor-pointer items-start gap-2 text-[13.5px] text-ink">
        <input type="checkbox" checked={titleLocked && decided === concept.title} disabled={!concept.title} onChange={(e) => onLock(concept.title, e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-ink)]" />
        <span>
          This title is decided
          <span className="block text-[12.5px] text-graphite">New ideas are then made to go with it.</span>
        </span>
      </label>
      {concept.titles.length > 0 && (
        <>
          <h3 className="mt-5 text-[13px] text-graphite">Others for this picture</h3>
          <ul className="mt-1">
            {concept.titles
              .filter((t) => t !== concept.title)
              .map((t) => (
                <li key={t}>
                  <button type="button" className="w-full rounded-[8px] px-2 py-2 text-left text-[14px] text-ink hover:bg-hover" onClick={() => (setText(null), onTitle(t))}>
                    {t}
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
      <button type="button" className="btn btn-quiet btn-sm mt-3" disabled={busy} onClick={() => onAsk("Give me five other titles for this picture. Leave the picture as it is.")}>
        <Sparkles className="size-4" aria-hidden />
        More titles
      </button>
      {(concept.idea || concept.why) && (
        <div className="mt-6 border-t border-rule pt-4 text-[14px]">
          <h3 className="font-semibold text-ink">Why this one</h3>
          <p className="mt-1 text-ink">{concept.idea}</p>
          {concept.why && <p className="mt-2 text-graphite">{concept.why}</p>}
          {concept.patterns.length > 0 && <p className="mt-2 text-[13px] text-graphite">With what your library knows of: {concept.patterns.map((p) => p.name).join(", ")}.</p>}
        </div>
      )}
    </div>
  );
}
