"use client";

/** The videos a thumbnail was shown in (#613): the moment, what the presenter said of it, and what stood beside it. What was read wrongly is put right here. */
import { useRef, useState, type PointerEvent } from "react";

import { clock, momentOf, SHOWN_LABELS } from "@/lib/video/studio/thumbnails";
import { SHOWN_AS, type Showing, type ShownAs, type ThumbnailReference } from "@/lib/video/thumbnails/types";
import { Choice } from "./parts";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const ORDER: readonly ShownAs[] = ["before", "in_progress", "version", "after"];
const placeOf = (as: ShownAs) => (ORDER.includes(as) ? ORDER.indexOf(as) : 1);

/** The references that were shown in one group with this one, the original first. */
function groupOf(s: Showing, all: readonly ThumbnailReference[]): string[] {
  if (!s.set) return [];
  return all
    .flatMap((r) => (r.shown ?? []).filter((o) => o.viewing === s.viewing && o.set === s.set).map((o) => ({ id: r.id, o })))
    .sort((a, b) => placeOf(a.o.as) - placeOf(b.o.as) || a.o.atUs - b.o.atUs)
    .map(({ id }) => id);
}

export function ShownIn({ reference: r, loaded, onOpen }: { reference: ThumbnailReference; loaded: Loaded; onOpen: OpenThumbnail }) {
  if (!r.shown?.length) return null;
  return (
    <section className="mt-12" aria-labelledby="shown-in">
      <h2 id="shown-in" className="type-section">
        Shown in {r.shown.length === 1 ? "a video" : `${r.shown.length} videos`}
      </h2>
      <div className="mt-4 space-y-8">
        {r.shown.map((s, i) => (
          <OneShowing key={`${s.viewing} ${s.n}`} reference={r} showing={s} own={r.kind === "shown" && i === 0} loaded={loaded} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

function OneShowing({ reference: r, showing: s, own, loaded, onOpen }: { reference: ThumbnailReference; showing: Showing; own: boolean; loaded: Loaded; onOpen: OpenThumbnail }) {
  const { thumbnails, library } = loaded;
  const [drawing, setDrawing] = useState(false);
  const change = (what: { sure?: true; as?: ShownAs; box?: Showing["box"] }, done?: string) => thumbnails.act((c) => c.changeReference(r.id, { showing: { viewing: s.viewing, n: s.n, ...what } }), done);
  const group = groupOf(s, library.references);
  return (
    <div className="grid gap-x-8 gap-y-4 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
      <Moment
        showing={s}
        drawing={drawing}
        onDrawn={async (box) => {
          if (await change({ box }, "Cut out anew.")) setDrawing(false);
        }}
        onCancel={() => setDrawing(false)}
      />
      <div className="min-w-0 text-[15px] text-ink">
        <p className="font-semibold break-words">
          {s.video}, {clock(s.atUs)}
        </p>
        {s.untilUs - s.fromUs >= 1e6 && <p className="mt-0.5 text-[14px] text-graphite">{`On screen from ${clock(s.fromUs)} to ${clock(s.untilUs)}`}</p>}
        {s.says && (
          <p className="mt-3 max-w-[60ch]">
            <span className="text-graphite">The presenter says: </span>
            {s.says}
          </p>
        )}
        {s.covered && <p className="mt-3 text-[14px] text-graphite">Partly hidden: {s.covered}. Nothing was filled in.</p>}
        {!s.sure && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] bg-ground p-3 text-[14px]">
            <span className="mr-auto">It is not certain that this is a whole thumbnail. Until you say so, no pattern rests on it.</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => void change({ sure: true })}>
              It is one
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void thumbnails.act((c) => c.changeReference(r.id, { verdict: "discarded" }), "Discarded.")}>
              It is not
            </button>
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Choice label="What it was shown as" value={s.as} onChange={(as) => void change({ as: as as ShownAs })} options={SHOWN_AS.map((a) => [a, SHOWN_LABELS[a]])} />
          {group.length > 1 && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpen({ compare: group.slice(0, 4).join(",") })}>
              {s.as === "before" || s.as === "after" ? "Before and after" : "See its group"}
            </button>
          )}
          {own && !drawing && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDrawing(true)}>
              Its edges are wrong
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const within = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** The moment of the video with the thumbnail's edges on it, which can be drawn anew: by dragging, or with the arrow keys. */
function Moment({ showing: s, drawing, onDrawn, onCancel }: { showing: Showing; drawing: boolean; onDrawn: (box: Showing["box"]) => Promise<void>; onCancel: () => void }) {
  const [box, setBox] = useState(s.box);
  const [gone, setGone] = useState(false);
  const [saving, setSaving] = useState(false);
  const from = useRef<[number, number] | null>(null);
  const at = (e: PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [within(((e.clientX - r.left) / r.width) * 100, 0, 100), within(((e.clientY - r.top) / r.height) * 100, 0, 100)];
  };
  const [x, y, w, h] = drawing ? box : s.box;
  if (gone) return <p className="text-[14px] text-graphite">The picture of this moment is not kept any more.</p>;
  return (
    <div>
      <div
        className={drawing ? "relative cursor-crosshair touch-none select-none focus-visible:outline-2 focus-visible:outline-offset-4" : "relative"}
        {...(drawing && {
          tabIndex: 0,
          role: "group",
          "aria-label": "Its edges. Arrow keys move them, with Shift they change the size.",
          onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            from.current = at(e);
          },
          onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
            if (!from.current) return;
            const [[ax, ay], [bx, by]] = [from.current, at(e)];
            if (Math.abs(ax - bx) > 1 || Math.abs(ay - by) > 1) setBox([Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)]);
          },
          onPointerUp: () => void (from.current = null),
          onPointerCancel: () => void (from.current = null),
          onKeyDown: (e: React.KeyboardEvent) => {
            const step = { ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0], ArrowUp: [0, -0.5], ArrowDown: [0, 0.5] }[e.key];
            if (!step) return;
            e.preventDefault();
            setBox(([bx, by, bw, bh]) => (e.shiftKey ? [bx, by, within(bw + step[0], 4, 100 - bx), within(bh + step[1], 2, 100 - by)] : [within(bx + step[0], 0, 100 - bw), within(by + step[1], 0, 100 - bh), bw, bh]));
          },
        })}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a local picture the app serves */}
        <img src={momentOf(s)} alt={`The video at ${clock(s.atUs)}`} draggable={false} className="block w-full rounded-[10px]" onError={() => setGone(true)} />
        <span className="pointer-events-none absolute border-2 border-create shadow-[0_0_0_1px_var(--color-sheet)]" style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }} aria-hidden />
      </div>
      {drawing && (
        <div className="mt-2">
          <p className="text-[13px] text-graphite">Drag a box around the thumbnail.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving || box[2] < 4 || box[3] < 2}
              onClick={async () => {
                setSaving(true);
                await onDrawn(box);
                setSaving(false);
              }}
            >
              Cut it out
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setBox(s.box);
                onCancel();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
