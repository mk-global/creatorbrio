"use client";

/**
 * Chooses a transition or an effect for a shot (#615): those the app begins
 * with and the learned techniques it can draw. The ones this video has and the
 * starred ones come first, so what worked is at hand again.
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2, Search, Star } from "lucide-react";

import { looksOf, needsPlace, type Look } from "@/lib/video/picture/catalogue";
import type { LibraryTechnique } from "@/lib/video/motion/library-types";
import { REACHES, type Reach } from "@/lib/video/studio/picture-edits";
import type { PictureEdit } from "@/types/picture";
import { ChoiceField } from "./InspectorFields";
import { Modal } from "./library/Modal";
import { problemOf } from "./motion/useMotion";
import { useWorkspace } from "./workspace";

interface Props {
  kind: PictureEdit["kind"];
  /** The name of the one it takes the place of. */
  replacing: string | null;
  /** The looks this video has. */
  used: ReadonlySet<string>;
  canScene: boolean;
  onChoose(look: Look, reach: Reach): void;
  onClose(): void;
}

export function LookPicker({ kind, replacing, used, canScene, onChoose, onClose }: Props) {
  const { api } = useWorkspace();
  const [learned, setLearned] = useState<LibraryTechnique[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [reach, setReach] = useState<Reach>("shot");
  useEffect(() => {
    let current = true;
    api.motionLibrary().then(
      (l) => current && setLearned(l.techniques),
      (e) => current && (setLearned([]), setError(problemOf(e)))
    );
    return () => {
      current = false;
    };
  }, [api]);
  const looks = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const rank = (l: Look) => (used.has(l.id) ? 2 : 0) + (l.favourite ? 1 : 0);
    return [...looksOf(learned ?? []).values()].filter((l) => l.recipe.kind === kind && words.every((w) => [l.name, l.summary, l.useWhen, ...l.mood].join(" ").toLowerCase().includes(w))).sort((a, b) => rank(b) - rank(a));
  }, [learned, kind, query, used]);
  const what = kind === "transition" ? "transition" : "effect";
  return (
    <Modal title={replacing ? `Choose another ${what}` : `Choose ${kind === "transition" ? "a transition" : "an effect"}`} description={replacing ? `It takes the place of ${replacing}.` : kind === "transition" ? "It lies over the cut into this shot. No words, sound or timing move." : "It lies on the film and can be changed or taken away at any time."} onClose={onClose} width={720}>
      {kind === "effect" && !replacing && (
        <div className="mt-4 max-w-sm">
          <ChoiceField label="On" value={reach} options={canScene ? REACHES : REACHES.filter((r) => r.value !== "scene")} onChange={(to) => setReach(to)} />
        </div>
      )}
      <div className="relative mt-4">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
        <input aria-label={`Search ${what}s`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, use or mood" className="field !h-10 !pl-9 !text-[14px]" />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error} Learned techniques are not shown.
        </p>
      )}
      {!learned && (
        <p role="status" className="mt-4 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your Creative Library…
        </p>
      )}
      {learned && looks.length === 0 && <p className="mt-6 text-[14px] text-graphite">Nothing matches.</p>}
      <ul className="mt-4 space-y-1.5" aria-label={kind === "transition" ? "Transitions" : "Effects"}>
        {looks.map((l) => {
          const oneShot = reach !== "shot" && needsPlace(l.recipe);
          return (
            <li key={l.id}>
              <button type="button" disabled={oneShot} onClick={() => onChoose(l, reach)} className="block w-full rounded-[10px] px-3 py-2.5 text-left shadow-[inset_0_0_0_1px_var(--color-field)] hover:bg-ground focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[14px] font-semibold text-ink">{l.name}</span>
                  {l.favourite && <Star className="size-3.5 fill-current text-create" aria-label="Starred" />}
                  {used.has(l.id) && <span className="meta">In this video</span>}
                  {l.learned && <span className="meta">Learned</span>}
                </span>
                <span className="mt-0.5 block text-[13px] text-ink">{l.summary}</span>
                <span className="mt-0.5 block text-[12.5px] text-graphite">{oneShot ? "It is about one thing in one shot, so it goes on a shot." : l.useWhen}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
