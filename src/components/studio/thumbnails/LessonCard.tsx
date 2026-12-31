"use client";

/** One lesson a video taught (#613): what it says, what that rests on, what it was shown with, and where it comes from. */
import { useState } from "react";
import { ExternalLink, Pencil, Trash2 } from "lucide-react";

import { BASIS_LABELS, clock, nameOf, SHOWN_LABELS, watchAt } from "@/lib/video/studio/thumbnails";
import { LIMITS, type Lesson } from "@/lib/video/thumbnails/types";
import { Picture } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

export function LessonCard({ lesson: l, note, here, loaded, onOpen }: { lesson: Lesson; note?: string; /** The reference it is told on, whose picture need not be shown again. */ here?: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  const { patterns, references, thumbnails } = loaded;
  const [draft, setDraft] = useState<{ text: string; applies: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    if (await thumbnails.act((c) => c.changeLesson(l.id, { text: draft!.text.trim(), applies: draft!.applies.trim() }))) setDraft(null);
    setSaving(false);
  };
  const shown = l.examples.flatMap((e) => (e.referenceId && references.has(e.referenceId) ? [{ ...e, reference: references.get(e.referenceId)! }] : []));
  const pictured = shown.length > 1 || shown[0]?.reference.id !== here;
  const told = l.examples.filter((e) => !e.referenceId || !references.has(e.referenceId));
  const its = l.patterns.flatMap((p) => patterns.get(p) ?? []);
  const { videoId } = l.from;
  return (
    <article className="panel p-5">
      <div className="flex items-center gap-2">
        <p className="mr-auto text-[13px] font-medium text-graphite">
          {BASIS_LABELS[l.basis]}
          {l.corrected?.includes("text") && " · Your words"}
        </p>
        {!draft && (
          <>
            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Correct the lesson: ${l.text}`} onClick={() => setDraft({ text: l.text, applies: l.applies })}>
              <Pencil className="size-3.5" aria-hidden />
            </button>
            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Remove the lesson: ${l.text}`} onClick={() => void thumbnails.act((c) => c.forgetLesson(l.id), "Removed.")}>
              <Trash2 className="size-3.5" aria-hidden />
            </button>
          </>
        )}
      </div>
      {draft ? (
        <form
          className="mt-1 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <textarea autoFocus aria-label="The lesson" rows={3} maxLength={LIMITS.text} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} className="field !min-h-[72px]" />
          <input aria-label="What it applies to" maxLength={LIMITS.text} value={draft.applies} placeholder="What it applies to, if not everything" onChange={(e) => setDraft({ ...draft, applies: e.target.value })} className="field" />
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !draft.text.trim()}>
              Save
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="max-w-[68ch] text-[15px] leading-relaxed text-ink">{l.text}</p>
          {l.applies && <p className="mt-1 text-[14px] text-graphite">Applies to: {l.applies}</p>}
          {l.performance && <p className="mt-1 text-[14px] text-graphite">How something performed cannot be checked here. It is never used as advice.</p>}
        </>
      )}
      {note && <p className="mt-2 border-l-2 border-crop pl-2.5 text-[14px] text-ink">{note}</p>}
      {shown.length > 0 && pictured && (
        <ul className="mt-3 flex flex-wrap gap-3" aria-label="Shown with">
          {shown.map((e) => (
            <li key={e.referenceId} className="w-[132px]">
              <button type="button" className="group block w-full text-left" title={nameOf(e.reference)} aria-label={`Open: ${nameOf(e.reference)}`} onClick={() => onOpen({ reference: e.reference.id })}>
                <Picture reference={e.reference} />
                {(e.as === "before" || e.as === "after") && <span className="mt-1 block text-[13px] text-graphite">{SHOWN_LABELS[e.as]}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {shown.length > 1 && (
        <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => onOpen({ compare: shown.slice(0, 4).map((e) => e.reference.id).join(",") })}>
          See them side by side
        </button>
      )}
      {told.length > 0 && (
        <ul className="mt-3 space-y-1 text-[14px] text-graphite" aria-label="Shown with, in the video">
          {told.map((e, i) => (
            <li key={i}>
              {videoId ? (
                <a href={watchAt(videoId, e.atUs)} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-4">
                  {clock(e.atUs)}
                </a>
              ) : (
                clock(e.atUs)
              )}{" "}
              {e.what}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-graphite">
        {its.map((p) => (
          <button key={p.id} type="button" className="text-left font-medium text-ink underline underline-offset-4" onClick={() => onOpen({ pattern: p.id })}>
            {p.name}
          </button>
        ))}
        <span className="min-w-0 break-words">
          {videoId ? (
            <a href={watchAt(videoId, l.from.atUs)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
              {l.from.video}, {clock(l.from.atUs)}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : (
            `${l.from.video}, ${clock(l.from.atUs)}`
          )}
        </span>
      </div>
    </article>
  );
}

/** The lessons that belong to what is open: a reference, or a pattern. */
export function LessonsHere({ lessons, here, loaded, onOpen }: { lessons: readonly Lesson[]; here?: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  if (lessons.length === 0) return null;
  return (
    <section className="mt-12" aria-labelledby="taught">
      <h2 id="taught" className="type-section">
        What videos teach about it
      </h2>
      <p className="mt-1 text-[14px] text-graphite">A presenter&rsquo;s advice is their opinion, and may contradict another one.</p>
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
        {lessons.map((l) => (
          <LessonCard key={l.id} lesson={l} here={here} loaded={loaded} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}
