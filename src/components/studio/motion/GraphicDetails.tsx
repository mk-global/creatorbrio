"use client";

/** How a graphic is filed and what it is for (#528), and the versions it went through. */
import { useId, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { editedPhrase } from "@/lib/relative-time";
import { CATEGORIES, type GraphicDetails, type GraphicView } from "@/lib/video/motion/library-types";
import { CATEGORY_LABELS } from "@/lib/video/studio/motion-library";

const INPUT = "field !h-10 !px-3 !text-[14px]";
const LABEL = "mb-1 block text-[12.5px] font-medium text-ink";

interface Typed {
  name: string;
  description: string;
  category: GraphicView["category"];
  collection: string;
  tags: string;
  brandId: string | null;
}

export function GraphicDetailsForm({ graphic, collections, onSave }: { graphic: GraphicView; collections: readonly string[]; onSave: (details: GraphicDetails) => Promise<boolean> }) {
  const { brands } = useApp();
  const id = useId();
  // Only what is typed is kept here, so what a request or the star changes meanwhile shows in the rest.
  const [typed, setTyped] = useState<Partial<Typed>>({});
  const set = (change: Partial<Typed>) => setTyped((was) => ({ ...was, ...change }));
  const { name, description, category, collection, tags, brandId }: Typed = { name: graphic.name, description: graphic.description, category: graphic.category, collection: graphic.collection ?? "", tags: graphic.tags.join(", "), brandId: graphic.brandId, ...typed };
  const [saving, setSaving] = useState(false);
  const list = [...new Set(tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
  const changed = name.trim() !== graphic.name || description.trim() !== graphic.description || category !== graphic.category || collection.trim() !== (graphic.collection ?? "") || list.join() !== graphic.tags.join() || brandId !== graphic.brandId;
  const { purpose, useWhen, avoidWhen, mood, energy } = graphic.editorial;
  return (
    <div className="p-5">
      <form
        className="space-y-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          setSaving(true);
          void onSave({ name, description, category, collection: collection.trim() || null, tags: list, brandId }).then((saved) => saved && setTyped({})).finally(() => setSaving(false));
        }}
      >
        <div>
          <label htmlFor={`${id}-name`} className={LABEL}>
            Name
          </label>
          <input id={`${id}-name`} value={name} maxLength={80} required onChange={(e) => set({ name: e.target.value })} className={INPUT} />
        </div>
        <div>
          <label htmlFor={`${id}-description`} className={LABEL}>
            Description
          </label>
          <textarea id={`${id}-description`} value={description} maxLength={240} rows={2} onChange={(e) => set({ description: e.target.value })} className="field !min-h-[64px] !px-3 !text-[14px]" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-category`} className={LABEL}>
              Kind
            </label>
            <select id={`${id}-category`} value={category} onChange={(e) => set({ category: e.target.value as typeof category })} className={INPUT}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-brand`} className={LABEL}>
              Brand
            </label>
            <select id={`${id}-brand`} value={brandId ?? ""} onChange={(e) => set({ brandId: e.target.value || null })} className={INPUT}>
              <option value="">Every brand</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor={`${id}-collection`} className={LABEL}>
            Collection
          </label>
          <input id={`${id}-collection`} value={collection} maxLength={60} list={`${id}-collections`} placeholder="A name to keep graphics together" onChange={(e) => set({ collection: e.target.value })} className={INPUT} />
          <datalist id={`${id}-collections`}>
            {collections.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <div>
          <label htmlFor={`${id}-tags`} className={LABEL}>
            Tags, separated by commas
          </label>
          <input id={`${id}-tags`} value={tags} onChange={(e) => set({ tags: e.target.value })} className={INPUT} />
        </div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!changed || saving || name.trim() === ""}>
          Save
        </button>
      </form>
      <dl className="mt-6 space-y-3 border-t border-rule pt-5 text-[13.5px]">
        {(
          [
            ["What it does", purpose],
            ["Use it when", useWhen],
            ["Avoid it when", avoidWhen],
            ["Feels", [...mood, `${energy} energy`].join(", ")],
          ] as const
        ).map(([label, text]) => (
          <div key={label}>
            <dt className="font-medium text-ink">{label}</dt>
            <dd className="mt-0.5 text-graphite">{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function VersionList({ graphic, onRestore }: { graphic: GraphicView; onRestore: (version: number) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const first = graphic.origin === "starter" ? "As it came" : "First version";
  return (
    <ol className="divide-y divide-rule">
      <li className="px-5 py-4">
        <p className="text-[14px] font-semibold text-ink">Version {graphic.revision}, the current one</p>
        <p className="mt-0.5 text-[13.5px] break-words text-graphite">{graphic.latest?.note ?? first}</p>
      </li>
      {[...graphic.versions].reverse().map((v) => (
        <li key={v.revision} className="flex items-start gap-3 px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-medium text-ink">Version {v.revision}</p>
            <p className="mt-0.5 line-clamp-3 text-[13.5px] break-words text-graphite">{v.note}</p>
            <p className="mt-0.5 text-[12.5px] text-graphite">{editedPhrase(v.at)}</p>
          </div>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            aria-label={`Go back to version ${v.revision}`}
            onClick={() => {
              setBusy(true);
              void onRestore(v.revision).finally(() => setBusy(false));
            }}
          >
            Go back to it
          </button>
        </li>
      ))}
    </ol>
  );
}
