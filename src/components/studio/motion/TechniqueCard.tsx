"use client";

/**
 * A technique the library describes and has no template of (#608): a transition
 * or an effect that changes the footage itself, or a way of editing. Its card
 * and its dialog say so plainly, and it is seen where it was read: in the
 * video, which stays where it is.
 */
import { useEffect, useState } from "react";
import { Clapperboard, Pencil, Scissors, Sparkles, Star, Trash2, WandSparkles } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import type { LibraryTechnique } from "@/lib/video/motion/library-types";
import type { ReferenceView } from "@/lib/video/motion/reference-types";
import { AREA_LABELS, clock } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
import { Modal } from "../library/Modal";
import { useStudioApi } from "../workspace";
import { ReferencePlayer } from "./learn/ReferencePlayer";
import { problemOf, type OnLearn } from "./useMotion";

const ICONS = { transition: WandSparkles, effect: Sparkles, editing: Scissors } as const;
export const NOT_A_TEMPLATE: Record<LibraryTechnique["area"], string> = {
  transition: "Described, not a template: it changes the footage itself, which the editor cannot do yet.",
  effect: "Described, not a template: it changes the footage itself, which the editor cannot do yet.",
  editing: "Described, not a template: it is a decision in the edit, so there is nothing to draw.",
};

export function TechniqueCard({ technique, onOpen }: { technique: LibraryTechnique; onOpen: () => void }) {
  const Icon = ICONS[technique.area];
  return (
    <button type="button" onClick={onOpen} aria-label={`Open ${technique.name}`} className="group flex h-full w-full min-w-0 flex-col rounded-[12px] bg-sheet p-5 text-left shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)] focus-visible:outline-2 focus-visible:outline-offset-4">
      <span className="flex w-full items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-create" aria-hidden />
        <span className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-snug font-semibold text-ink group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-4">{technique.name}</span>
        {technique.favourite && <Star className="mt-0.5 size-4 shrink-0 fill-crop text-crop" aria-label="Favourite" />}
      </span>
      <span className="mt-2 line-clamp-3 text-[13.5px] text-graphite">{technique.summary}</span>
      <span className="mt-auto pt-3 text-[13px] text-graphite">
        {AREA_LABELS[technique.area]} · Described{technique.seenIn.length > 1 && ` · Seen in ${technique.seenIn.length} places`}
      </span>
    </button>
  );
}

export function TechniqueDialog({ technique, onClose, onChanged, onLearn }: { technique: LibraryTechnique; onClose: () => void; onChanged: () => Promise<void>; onLearn: OnLearn }) {
  const api = useStudioApi();
  const { toast } = useApp();
  const [from] = technique.seenIn;
  const [reference, setReference] = useState<ReferenceView | null>(null);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const referenceId = from?.referenceId;
  useEffect(() => {
    if (!referenceId) return;
    let current = true;
    // A video that was forgotten leaves the description, which stands by itself.
    api.reference(referenceId).then((r) => current && setReference(r), () => undefined);
    return () => {
      current = false;
    };
  }, [api, referenceId]);
  const doing = (work: Promise<unknown>, then: () => void = () => undefined) =>
    void work.then(async () => {
      await onChanged();
      then();
    }).catch((e) => toast(problemOf(e), { tone: "alert" }));
  const { use } = technique;
  return (
    <Modal title={technique.name} description={technique.summary} onClose={onClose} width={860}>
      <p className="mt-4 rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink">{NOT_A_TEMPLATE[technique.area]}</p>
      {reference && from && (
        <figure className="mt-5 max-w-[640px]">
          <figcaption className="mb-2 text-[13px] font-medium text-graphite">Where it was read: {from.name}</figcaption>
          <ReferencePlayer reference={reference} stretch={from} loop label={`${technique.name}, ${clock(from.startUs)} to ${clock(from.endUs)}`} />
        </figure>
      )}
      <div className="mt-6 grid gap-x-10 gap-y-6 md:grid-cols-2">
        <section>
          <h3 className="text-[15px] font-semibold text-ink">What happens</h3>
          <ol className="mt-2 space-y-2 text-[14px] text-ink">
            {technique.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          {technique.look && <p className="mt-3 text-[14px] text-graphite">{technique.look}</p>}
        </section>
        <section className="space-y-5">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">What it is for</h3>
            <dl className="mt-2 space-y-2 text-[14px]">
              {([["Purpose", technique.purpose], ["Use it when", use.useWhen], ["Not when", use.avoidWhen], ["Mood", use.mood.join(", ")]] as const).filter(([, said]) => said).map(([label, said]) => (
                <div key={label}>
                  <dt className="text-[13px] text-graphite">{label}</dt>
                  <dd className="text-ink">{said}</dd>
                </div>
              ))}
            </dl>
          </div>
          <Settings settings={use.settings} />
        </section>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-rule pt-4">
        <button type="button" className="btn btn-quiet btn-sm" aria-pressed={technique.favourite} onClick={() => doing(api.editTechnique(technique.id, { favourite: !technique.favourite }))}>
          <Star className={cn("size-4", technique.favourite && "fill-crop text-crop")} aria-hidden />
          {technique.favourite ? "A favourite" : "Make it a favourite"}
        </button>
        {name === null ? (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setName(technique.name)}>
            <Pencil className="size-4" aria-hidden />
            Rename
          </button>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) doing(api.editTechnique(technique.id, { name: name.trim() }), () => setName(null));
            }}
          >
            <input autoFocus aria-label="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="field !h-9 w-64 !text-[14px]" />
            <button type="submit" className="btn btn-quiet btn-sm" disabled={!name.trim()}>
              Save name
            </button>
          </form>
        )}
        {reference && from && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => onLearn(from.referenceId, { animationId: from.animationId })}>
            <Clapperboard className="size-4" aria-hidden />
            Show it in its video
          </button>
        )}
        <span className="flex-1" />
        {removing ? (
          <>
            <span className="text-[14px] text-ink">Remove it from your library?</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(false)}>
              Keep it
            </button>
            <button type="button" className="btn btn-quiet btn-sm text-alert" onClick={() => doing(api.deleteTechnique(technique.id), onClose)}>
              Remove it
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(true)}>
            <Trash2 className="size-4" aria-hidden />
            Remove
          </button>
        )}
      </div>
    </Modal>
  );
}

/** What an editor would set when using a technique, with the value it had where it was read. */
export function Settings({ settings }: { settings: readonly { name: string; value: string; range: string }[] }) {
  if (settings.length === 0) return null;
  return (
    <div>
      <h3 className="text-[15px] font-semibold text-ink">What can be set</h3>
      <dl className="mt-2 divide-y divide-rule text-[14px]">
        {settings.map(({ name, value, range }) => (
          <div key={name} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 py-2">
            <dt className="text-graphite">{name}</dt>
            <dd className="text-ink">
              {value}
              {range && <span className="block text-[13px] text-graphite">{range}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
