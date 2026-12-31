"use client";

/** References side by side (#609): the same things said of each, and what they share. */
import { nameOf, RELATION_LABELS, SHOWN_LABELS } from "@/lib/video/studio/thumbnails";
import { COMPOSITION_LABELS } from "@/lib/video/thumbnails/search";
import type { ThumbnailReference } from "@/lib/video/thumbnails/types";
import { SectionPage } from "../StudioNav";
import { BackLink, Picture } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

/** What the presenter of a video said of it, and as what it was shown there. */
const saidOf = (r: ThumbnailReference): string | null => r.shown?.map((s) => [SHOWN_LABELS[s.as], s.says].filter(Boolean).join(". ")).join(" ") || null;

const ROWS: [string, (r: ThumbnailReference) => string | null | undefined][] = [
  ["The idea", (r) => r.study?.idea],
  ["What it promises", (r) => r.study?.promise],
  ["Why it may draw attention", (r) => r.study?.draws],
  ["With its title", (r) => r.study?.title && `${RELATION_LABELS[r.study.title.relation]}. ${r.study.title.how}`],
  ["Composition", (r) => r.study && COMPOSITION_LABELS[r.study.composition]],
  ["Words on it", (r) => r.study && (r.study.text.words === 0 ? "None" : String(r.study.text.words))],
  ["The feeling", (r) => r.study?.feeling],
];

export function ComparePage({ ids, loaded, onOpen }: { ids: readonly string[]; loaded: Loaded; onOpen: OpenThumbnail }) {
  const shown = ids.slice(0, 4).flatMap((id) => loaded.references.get(id) ?? []);
  const shared = shown.length > 1 ? shown[0].patterns.filter((p) => shown.every((r) => r.patterns.includes(p))) : [];
  const link = (id: string) => {
    const p = loaded.patterns.get(id);
    return (
      p && (
        <button key={id} type="button" className="block text-left font-medium text-ink underline underline-offset-4" onClick={() => onOpen({ pattern: id })}>
          {p.name}
        </button>
      )
    );
  };
  return (
    <SectionPage>
      <BackLink onClick={() => onOpen({ view: "references" })}>References</BackLink>
      <h1 className="type-title mt-3">Compare</h1>
      {shown.length < 2 ? (
        <p className="mt-6 text-[15px] text-graphite">Choose at least two references to compare.</p>
      ) : (
        <>
          <div className="mt-2 text-[15px] text-graphite">{shared.length > 0 ? <div className="space-y-1">They all use: {shared.map(link)}</div> : "No one pattern is in all of them."}</div>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left align-top" style={{ minWidth: 150 + shown.length * 240 }}>
              <colgroup>
                <col style={{ width: 150 }} />
                {shown.map((r) => (
                  <col key={r.id} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <td />
                  {shown.map((r) => (
                    <th key={r.id} scope="col" className="px-2.5 pb-4 align-top font-normal">
                      <button type="button" className="group block w-full text-left" onClick={() => onOpen({ reference: r.id })}>
                        <Picture reference={r} />
                        <span className="mt-2 block text-[14px] font-semibold text-ink group-hover:underline">{nameOf(r)}</span>
                        {r.channel && <span className="block text-[13px] text-graphite">{r.channel}</span>}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-rule">
                  <th scope="row" className="py-3.5 pr-3 align-top text-[14px] font-semibold text-ink">
                    On a phone
                  </th>
                  {shown.map((r) => (
                    <td key={r.id} className="px-2.5 py-3.5 align-top">
                      <Picture reference={r} className="w-[168px]" />
                    </td>
                  ))}
                </tr>
                {(shown.some(saidOf) ? [["In the video it was shown in", saidOf] as (typeof ROWS)[number], ...ROWS] : ROWS).map(([label, read]) => (
                  <tr key={label} className="border-t border-rule">
                    <th scope="row" className="py-3.5 pr-3 align-top text-[14px] font-semibold text-ink">
                      {label}
                    </th>
                    {shown.map((r) => (
                      <td key={r.id} className="px-2.5 py-3.5 align-top text-[14px] leading-relaxed text-ink">
                        {read(r) ?? <span className="text-graphite">Not known</span>}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="border-t border-rule">
                  <th scope="row" className="py-3.5 pr-3 align-top text-[14px] font-semibold text-ink">
                    Patterns
                  </th>
                  {shown.map((r) => (
                    <td key={r.id} className="space-y-1 px-2.5 py-3.5 align-top text-[14px]">
                      {r.patterns.length > 0 ? r.patterns.map(link) : <span className="text-graphite">None so far</span>}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </SectionPage>
  );
}
