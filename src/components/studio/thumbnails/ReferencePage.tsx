"use client";

/** One reference (#609): the picture large and as a phone shows it, what was understood, and what the person thinks of it. */
import { useMemo, useState } from "react";
import { ExternalLink, ThumbsDown, ThumbsUp } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { factsSaid, KIND_LABELS, nameOf, RELATION_LABELS } from "@/lib/video/studio/thumbnails";
import { similarTo } from "@/lib/video/thumbnails/alike";
import { COMPOSITION_LABELS, FIELD_LABELS } from "@/lib/video/thumbnails/search";
import { LIMITS } from "@/lib/video/thumbnails/types";
import { SectionPage } from "../StudioNav";
import { Correctable } from "./Correctable";
import { LessonsHere } from "./LessonCard";
import { BackLink, Choice, Picture, ReferenceCard } from "./parts";
import { ShownIn } from "./ShownIn";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const UNDERSTOOD = [
  ["idea", "The idea"],
  ["promise", "What it promises"],
  ["draws", "Why it may draw attention"],
  ["feeling", "The feeling"],
] as const;
const SMALL = { clear: "Clear at the size a phone shows it", partly: "Only partly readable at the size a phone shows it", lost: "Lost at the size a phone shows it" };

export function ReferencePage({ id, loaded, onOpen }: { id: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  const { library, patterns, references, thumbnails } = loaded;
  const [removing, setRemoving] = useState(false);
  const r = references.get(id);
  const similar = useMemo(() => (r ? similarTo(r, library.references.filter((o) => o.verdict !== "discarded"), 8) : []), [r, library]);
  const back = <BackLink onClick={() => onOpen({ view: "references" })}>References</BackLink>;
  if (!r)
    return (
      <SectionPage>
        {back}
        <p className="mt-6 text-[15px] text-graphite">This reference is not in the library any more.</p>
      </SectionPage>
    );
  const s = r.study;
  const facts = factsSaid(r);
  const busy = library.sources.some((x) => x.status === "running" && r.sources.includes(x.id));
  const verdict = (v: "kept" | "discarded") => void thumbnails.act((c) => c.changeReference(id, { verdict: r.verdict === v ? null : v }), r.verdict === v ? undefined : v === "kept" ? "Kept." : "Discarded. It is left out of patterns and answers, and stays out when it is met again.");
  const its = r.patterns.flatMap((p) => patterns.get(p) ?? []);
  const others = library.patterns.filter((p) => !r.patterns.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name, "en"));
  return (
    <SectionPage>
      {back}
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div>
          <Picture reference={r} large />
          <div className="mt-4 flex flex-wrap items-start gap-5">
            <figure className="shrink-0">
              <Picture reference={r} className="w-[168px]" />
              <figcaption className="mt-1.5 text-[12px] text-graphite">On a phone</figcaption>
            </figure>
            <div className="min-w-0 flex-1 basis-[240px] text-[14px] text-graphite">
              <p>
                <span className="tag tag-neutral">{KIND_LABELS[r.kind]}</span>
              </p>
              {r.kind === "frame" && <p className="mt-2">Taken from the video, because no cover is stored with it. Nobody made or published it as a thumbnail.</p>}
              {r.kind === "cover" && <p className="mt-2">Stored with the video. Whether it was ever published is not known.</p>}
              {r.kind === "shown" && <p className="mt-2">Cut out of a video that shows it. Whether and where it was published is not known.</p>}
              {r.videoId && (
                <p className="mt-2">
                  <a href={`https://www.youtube.com/watch?v=${r.videoId}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-ink underline underline-offset-4">
                    Watch on YouTube
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </p>
              )}
              {facts && <p className="mt-2">{facts}. How many people saw the thumbnail, and how many clicked, is not public.</p>}
              <p className="mt-2 flex items-center gap-1.5" aria-label={`Its colours: ${r.look.colours.join(", ")}`}>
                {r.look.colours.map((c) => (
                  <span key={c} title={c} className="size-5 rounded-full shadow-[inset_0_0_0_1px_var(--color-rule-strong)]" style={{ background: c }} />
                ))}
              </p>
            </div>
          </div>
        </div>
        <div>
          <h1 className="type-title break-words">{nameOf(r)}</h1>
          {r.channel && <p className="mt-1.5 text-[15px] text-graphite">{r.channel}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={r.verdict === "kept" ? "btn btn-primary btn-sm" : "btn btn-quiet btn-sm"} aria-pressed={r.verdict === "kept"} onClick={() => verdict("kept")}>
              <ThumbsUp className="size-4" aria-hidden />
              {r.verdict === "kept" ? "Kept" : "Keep"}
            </button>
            <button type="button" className={r.verdict === "discarded" ? "btn btn-primary btn-sm" : "btn btn-quiet btn-sm"} aria-pressed={r.verdict === "discarded"} onClick={() => verdict("discarded")}>
              <ThumbsDown className="size-4" aria-hidden />
              {r.verdict === "discarded" ? "Discarded" : "Discard"}
            </button>
          </div>
          {r.sameAs && <p className="mt-4 text-[14px] text-graphite">It looks the same as another reference, so it was not studied twice. What is said here belongs to both.</p>}
          {!s && <p className="mt-6 text-[15px] text-graphite">{busy ? "It is waiting to be studied." : (r.problem ?? "It has not been studied yet.")}</p>}
          {s && (
            <div className="mt-6 space-y-4">
              {UNDERSTOOD.slice(0, 3).map(([key, label]) => (
                <Correctable key={key} label={label} value={s[key]} max={LIMITS.text} corrected={r.corrected?.includes(key) ?? false} onSave={(value) => thumbnails.act((c) => c.changeReference(id, { study: { [key]: value } }))} />
              ))}
              {s.title && (
                <div>
                  <h3 className="flex min-h-8 items-center text-[14px] font-semibold text-ink">With its title: {RELATION_LABELS[s.title.relation].toLowerCase()}</h3>
                  <p className="max-w-[68ch] text-[15px] leading-relaxed text-ink">{s.title.how}</p>
                </div>
              )}
              <ul className="flex flex-wrap gap-1.5" aria-label="What it is like">
                {[...(s.field === "other" ? [] : [FIELD_LABELS[s.field]]), COMPOSITION_LABELS[s.composition], ["Nobody in it", "One person", "Two people", "Several people"][s.people], s.text.words === 0 ? "No text" : `${s.text.words} ${s.text.words === 1 ? "word" : "words"} on it`, SMALL[s.small]].map((t) => (
                  <li key={t} className="rounded-full bg-hover px-3 py-1 text-[13px] text-ink">
                    {t}
                  </li>
                ))}
              </ul>
              <Correctable label="The feeling" value={s.feeling} max={LIMITS.text} corrected={r.corrected?.includes("feeling") ?? false} onSave={(feeling) => thumbnails.act((c) => c.changeReference(id, { study: { feeling } }))} />
              <p className="text-[13px] text-graphite">This is Claude&rsquo;s reading of the picture, not a measure of how it did. Put right what is wrong: your words stay.</p>
            </div>
          )}
          <div className="mt-6 border-t border-rule pt-5">
            <h2 className="text-[15px] font-semibold text-ink">{r.kind === "frame" ? "Patterns it could serve" : "Patterns in it"}</h2>
            <ul className="mt-2 space-y-1.5">
              {its.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-[14px]">
                  <button type="button" className="text-left font-medium text-ink underline underline-offset-4" onClick={() => onOpen({ pattern: p.id })}>
                    {p.name}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`It does not use ${p.name}`} onClick={() => void thumbnails.act((c) => c.changeReference(id, { patterns: r.patterns.filter((x) => x !== p.id) }))}>
                    Not this
                  </button>
                </li>
              ))}
              {its.length === 0 && <li className="text-[14px] text-graphite">None so far.</li>}
            </ul>
            {others.length > 0 && (
              <div className="mt-3">
                <Choice label="Add a pattern it uses" value="" onChange={(p) => p && void thumbnails.act((c) => c.changeReference(id, { patterns: [...r.patterns, p] }))} options={others.map((p) => [p.id, p.name])} all="Add a pattern it uses" />
              </div>
            )}
          </div>
          <div className="mt-6 border-t border-rule pt-5">
            <Correctable label="Your note" value={r.note} max={LIMITS.note} corrected={false} onSave={(note) => thumbnails.act((c) => c.changeReference(id, { note }))} />
          </div>
          <div className="mt-6 flex flex-wrap gap-2 border-t border-rule pt-5">
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy} title="One request to Claude; what you put right stays" onClick={() => void thumbnails.act((c) => c.studyAgain(id), "It is being studied again.")}>
              {s ? "Study it again" : "Study it"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setRemoving(true)}>
              Remove
            </button>
          </div>
        </div>
      </div>
      <ShownIn reference={r} loaded={loaded} onOpen={onOpen} />
      <LessonsHere lessons={library.lessons.filter((l) => l.examples.some((e) => e.referenceId === id))} here={id} loaded={loaded} onOpen={onOpen} />
      {similar.length > 0 && (
        <section className="mt-14" aria-labelledby="similar">
          <h2 id="similar" className="type-section">
            Similar compositions
          </h2>
          <ul className="mt-4 grid grid-cols-2 gap-x-5 gap-y-7 md:grid-cols-4">
            {similar.map((o) => (
              <li key={o.id} className="min-w-0">
                <ReferenceCard reference={o} onOpen={() => onOpen({ reference: o.id })} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        variant="destructive"
        title="Remove this reference?"
        description={r.videoId ? "What was learned from this one is removed too. If it is met again it is studied again; to keep it out, discard it instead." : "What was learned from this one, and CreatorBrio's copy of the picture, are removed. Your own file is not touched."}
        confirmLabel="Remove"
        onConfirm={() => {
          setRemoving(false);
          void thumbnails.act((c) => c.forgetReference(id), "Removed.").then((done) => done && onOpen({ view: "references" }));
        }}
      />
    </SectionPage>
  );
}
