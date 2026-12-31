"use client";

/** One pattern (#609): the technique in words anyone can use, where it was seen, and what the person and their brands think of it. */
import { useState } from "react";
import { LayoutTemplate, Loader2, ThumbsDown, ThumbsUp } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { references as referencesSaid } from "@/lib/video/studio/thumbnails";
import { FIELD_LABELS } from "@/lib/video/thumbnails/search";
import type { Pattern, PatternText } from "@/lib/video/thumbnails/types";
import { SectionPage } from "../StudioNav";
import { Correctable } from "./Correctable";
import { LessonsHere } from "./LessonCard";
import { BackLink, Choice, LayoutSketch } from "./parts";
import { PatternExamples } from "./PatternExamples";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const TEXTS: [PatternText, string, number][] = [
  ["why", "Why it may work", 400],
  ["make", "How to make an original one", 500],
  ["title", "What the title does beside it", 300],
  ["avoid", "When not to use it", 300],
];

export function PatternPage({ id, loaded, onOpen }: { id: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  const { library, patterns, members, thumbnails } = loaded;
  const [writing, setWriting] = useState(false);
  const [opening, setOpening] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [into, setInto] = useState<Pattern | null>(null);
  const { selectedBrandId, reload: reloadBrands } = useApp();
  const p = patterns.get(id);
  const back = <BackLink onClick={() => onOpen({ view: "patterns" })}>Patterns</BackLink>;
  if (!p)
    return (
      <SectionPage>
        {back}
        <p className="mt-6 text-[15px] text-graphite">This pattern is not in the library any more.</p>
      </SectionPage>
    );
  const seen = members.get(id) ?? [];
  const change = (what: Parameters<typeof thumbnails.calls.changePattern>[1], done?: string) => thumbnails.act((c) => c.changePattern(id, what), done);
  const correct = (key: PatternText, label: string, max: number) => <Correctable key={key} label={label} value={p[key]} max={max} corrected={p.corrected?.includes(key) ?? false} onSave={(value) => change({ [key]: value })} />;
  const prefer = (v: "preferred" | "avoided") => void change({ preference: p.preference === v ? null : v });
  const write = async () => {
    setWriting(true);
    await thumbnails.act((c) => c.writeUp(id));
    setWriting(false);
  };
  const openTemplate = async () => {
    setOpening(true);
    await thumbnails.act(async (c) => {
      const t = await c.addTemplate(id, selectedBrandId);
      await thumbnails.reload();
      onOpen({ template: t.id });
    });
    setOpening(false);
  };
  const others = library.patterns.filter((o) => o.id !== id).sort((a, b) => a.name.localeCompare(b.name, "en"));
  const written = p.make !== "";
  return (
    <SectionPage>
      {back}
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div>
          <p className="text-[14px] text-graphite">
            {p.family} · {seen.length > 1 ? `Pattern seen in ${referencesSaid(seen.length)}` : "Single idea, seen once"}
          </p>
          <h1 className="type-title mt-1 break-words">{p.name}</h1>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" className={p.preference === "preferred" ? "btn btn-primary btn-sm" : "btn btn-quiet btn-sm"} aria-pressed={p.preference === "preferred"} onClick={() => prefer("preferred")}>
              <ThumbsUp className="size-4" aria-hidden />
              {p.preference === "preferred" ? "Preferred" : "Prefer it"}
            </button>
            <button type="button" className={p.preference === "avoided" ? "btn btn-primary btn-sm" : "btn btn-quiet btn-sm"} aria-pressed={p.preference === "avoided"} onClick={() => prefer("avoided")}>
              <ThumbsDown className="size-4" aria-hidden />
              {p.preference === "avoided" ? "Avoided" : "Avoid it"}
            </button>
            <span className="text-[13px] text-graphite">For every brand</span>
          </div>
          <div className="mt-6 space-y-4">
            {correct("what", "The technique", 400)}
            {written ? (
              TEXTS.map(([key, label, max]) => correct(key, label, max))
            ) : (
              <div className="rounded-[12px] bg-ground p-4 text-[14px] text-graphite">
                <p>Why it may work, how to make an original one, and a layout are written when a second thumbnail uses it. Or have it written now.</p>
                <button type="button" className="btn btn-quiet btn-sm mt-3" disabled={writing || seen.length === 0} title="One request on your Claude plan" onClick={() => void write()}>
                  {writing && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  {writing ? "Writing it up" : "Write it up"}
                </button>
              </div>
            )}
            {p.fits.length > 0 && (
              <div>
                <h3 className="flex min-h-8 items-center text-[14px] font-semibold text-ink">Made for</h3>
                <p className="text-[15px] text-ink">{p.fits.map((f) => FIELD_LABELS[f]).join(", ")}</p>
              </div>
            )}
          </div>
        </div>
        <div className="space-y-7">
          {p.layout.length > 0 && (
            <section aria-labelledby="layout">
              <h2 id="layout" className="text-[15px] font-semibold text-ink">
                Where things stand
              </h2>
              <p className="mt-0.5 mb-3 text-[13px] text-graphite">A sketch of the arrangement, not a design. Open it as a template to put in your own words, colours and pictures.</p>
              <LayoutSketch layout={p.layout} label={`Sketch of the layout: ${p.layout.map((s) => s.note).join("; ")}`} />
              <button type="button" className="btn btn-primary btn-sm mt-3" disabled={opening} onClick={() => void openTemplate()}>
                {opening ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LayoutTemplate className="size-4" aria-hidden />}
                Open as a template
              </button>
            </section>
          )}
          <BrandChoices pattern={p} onChoose={(brandId, as) => change({ brand: { brandId, as } })} />
        </div>
      </div>
      <PatternExamples id={id} loaded={loaded} onOpen={onOpen} />
      <LessonsHere lessons={library.lessons.filter((l) => l.patterns.includes(id))} loaded={loaded} onOpen={onOpen} />
      <section className="mt-12 border-t border-rule pt-6" aria-labelledby="organise">
        <h2 id="organise" className="text-[15px] font-semibold text-ink">
          Organise
        </h2>
        <div className="mt-3 grid max-w-[720px] gap-4 sm:grid-cols-2">
          {correct("name", "Name", 80)}
          {correct("family", "Family", 40)}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {others.length > 0 && <Choice label="It is the same as" value="" onChange={(v) => setInto(patterns.get(v) ?? null)} options={others.map((o) => [o.id, o.name])} all="It is the same as…" />}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(true)}>
            Remove the pattern
          </button>
        </div>
      </section>
      <ConfirmDialog
        open={into !== null}
        onOpenChange={(open) => !open && setInto(null)}
        title={`Make it part of "${into?.name}"?`}
        description={`Its references, and what your brands think of it, go to "${into?.name}". The words of "${p.name}" are removed.`}
        confirmLabel="Join them"
        onConfirm={() => {
          const target = into!;
          setInto(null);
          void thumbnails.act((c) => c.merge(id, target.id), "Joined.").then(async (done) => {
            if (!done) return;
            // What brands think of it moved too; an older copy, saved, would bring this pattern back.
            await reloadBrands();
            onOpen({ pattern: target.id });
          });
        }}
      />
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        variant="destructive"
        title={`Remove "${p.name}"?`}
        description="Its references stay in the library without it. It can be learned again from new references; to have it never suggested, avoid it instead."
        confirmLabel="Remove"
        onConfirm={() => {
          setRemoving(false);
          void thumbnails.act((c) => c.forgetPattern(id), "Removed.").then((done) => done && onOpen({ view: "patterns" }));
        }}
      />
    </SectionPage>
  );
}

function BrandChoices({ pattern, onChoose }: { pattern: Pattern; onChoose: (brandId: string, as: "prefer" | "avoid" | null) => Promise<boolean> }) {
  const { brands, reload } = useApp();
  if (brands.length === 0) return null;
  return (
    <section aria-labelledby="brands-think">
      <h2 id="brands-think" className="text-[15px] font-semibold text-ink">
        For your brands
      </h2>
      <p className="mt-0.5 text-[13px] text-graphite">A brand&rsquo;s own choice comes before the one for every brand.</p>
      <ul className="mt-2 divide-y divide-rule">
        {brands.map((b) => {
          const as = b.thumbnails?.prefer?.some((x) => x.id === pattern.id) ? "prefer" : b.thumbnails?.avoid?.some((x) => x.id === pattern.id) ? "avoid" : "";
          return (
            <li key={b.id} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{b.name || "Unnamed brand"}</span>
              <Choice label={`For ${b.name}`} value={as} onChange={(v) => void onChoose(b.id, (v || null) as "prefer" | "avoid" | null).then((done) => (done ? reload() : undefined))} options={[["prefer", "Prefers it"], ["avoid", "Avoids it"]]} all="No choice" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
