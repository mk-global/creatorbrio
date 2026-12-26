"use client";

/** The first step of learning from a video (#529): a file on this computer, a public one on YouTube (#530), or one studied before. */
import { useEffect, useState } from "react";
import { ChevronRight, FileVideo, Globe, Loader2 } from "lucide-react";

import { editedPhrase } from "@/lib/relative-time";
import type { ReferenceView } from "@/lib/video/motion/reference-types";
import { clock } from "@/lib/video/studio/motion-library";
import { FolderChooser } from "../../library/FolderChooser";
import { useStudioApi } from "../../workspace";
import { problemOf } from "../useMotion";
import { AddressForm } from "./AddressForm";

const saidOf = (r: ReferenceView): string => {
  const made = r.animations.filter((a) => a.graphicId).length;
  return `${r.web ? `${r.web.channel || "YouTube"} · ` : ""}${r.durationUs === null ? "" : `${clock(r.durationUs)} long · `}${made > 0 ? `${made} graphic${made === 1 ? "" : "s"} made` : r.animations.length > 0 ? "studied, nothing made yet" : "not studied yet"} · ${editedPhrase(r.updatedAt)}`;
};

export function ChooseVideo({ onChosen }: { onChosen: (id: string, atUs?: number | null) => void }) {
  const api = useStudioApi();
  const [path, setPath] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [studied, setStudied] = useState<ReferenceView[]>([]);
  useEffect(() => {
    let current = true;
    // The list is a convenience: without it a video can still be chosen.
    api.studiedVideos().then((list) => current && setStudied(list), () => undefined);
    return () => {
      current = false;
    };
  }, [api]);
  const open = async () => {
    setOpening(true);
    setError(null);
    try {
      onChosen((await api.addReference(path)).id);
    } catch (e) {
      setError(problemOf(e));
      setOpening(false);
    }
  };
  return (
    <div className="mt-7 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section className="panel p-5 sm:p-6" aria-labelledby="choose-video">
        <h2 id="choose-video" className="text-[17px] font-semibold text-ink">
          Choose a video on this computer
        </h2>
        <p className="mt-1 mb-4 text-[14px] text-graphite">It is only looked at. It is not added to your media library, and nothing of it appears in a graphic.</p>
        <FolderChooser
          kind="file"
          chosen={path}
          onChoose={(to) => {
            setPath(to);
            setError(null);
          }}
        />
        {error && (
          <p role="alert" className="mt-3 text-[14px] text-alert">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end">
          <button type="button" className="btn btn-primary" disabled={!path || opening} onClick={() => void open()}>
            {opening && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Use this video
          </button>
        </div>
      </section>
      <div className="space-y-8">
        <AddressForm onChosen={onChosen} />
        {studied.length > 0 && (
          <section aria-labelledby="studied-videos">
            <h2 id="studied-videos" className="type-section">
              Videos you studied
            </h2>
            <ul className="mt-3 divide-y divide-rule">
              {studied.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => onChosen(r.id)} className="flex w-full items-center gap-3 rounded-[8px] px-2 py-3 text-left hover:bg-hover">
                    {r.web ? <Globe className="size-5 shrink-0 text-graphite" aria-hidden /> : <FileVideo className="size-5 shrink-0 text-graphite" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-medium text-ink">{r.name}</span>
                      <span className="block text-[13px] text-graphite">{saidOf(r)}</span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-graphite" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
