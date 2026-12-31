"use client";

/** The picture being worked on (#614): choose a part by clicking it, drag it, size it by a corner, turn it, or use the arrow keys. */
import { useCallback, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { LENGTH_CHIP, type Design, type Layer } from "@/lib/video/thumbnails/make/design";
import { DesignView } from "./DesignView";
import { dragged, layerAt, setLayer, shift, snapped } from "./edit";

const STEPS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const CORNERS = [
  [0, 0, "nwse-resize"],
  [1, 0, "nesw-resize"],
  [0, 1, "nesw-resize"],
  [1, 1, "nwse-resize"],
] as const;

export interface CanvasProps {
  design: Design;
  chosen: string | null;
  /** Others chosen with it, which move with it. */
  also: ReadonlySet<string>;
  onChoose: (id: string | null, more?: boolean) => void;
  onEdit: (change: (now: Design) => Design, said: string) => void;
  onRemove: () => void;
  onRoot: (root: ShadowRoot) => void;
  onFiles: (files: File[]) => void;
  label: string;
  /** Something is being changed: it is shown, and waits. */
  waiting: boolean;
}

export function Canvas({ design, chosen, also, onChoose, onEdit, onRemove, onRoot, onFiles, label, waiting }: CanvasProps) {
  const board = useRef<HTMLDivElement>(null);
  /** What a drag is doing, done to the design as it is; saved when it is let go. */
  const [moving, setMoving] = useState<((now: Design) => Design) | null>(null);
  const [lines, setLines] = useState<{ x?: number; y?: number }[]>([]);
  const shown = moving ? moving(design) : design;
  const layer = shown.layers.find((l) => l.id === chosen);

  /** Follows the pointer until it is let go; `to` says what the layer is then. */
  const follow = useCallback(
    (e: React.PointerEvent, id: string, said: string, to: (l: Layer, dx: number, dy: number, m: PointerEvent, box: DOMRect) => { layer: Layer; lines?: { x?: number; y?: number }[] }, together?: ReadonlySet<string>) => {
      const box = board.current!.getBoundingClientRect();
      const [x0, y0] = [e.clientX, e.clientY];
      const from = design.layers.find((l) => l.id === id);
      if (!from || from.held || waiting) return;
      let last: ((now: Design) => Design) | null = null;
      const move = (m: PointerEvent) => {
        if (!last && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
        const next = to(from, ((m.clientX - x0) / box.width) * 100, ((m.clientY - y0) / box.height) * 100, m, box);
        const its = (last = dragged(from, next.layer, together));
        setMoving(() => its);
        setLines(next.lines ?? []);
      };
      const end = () => {
        removeEventListener("pointermove", move);
        removeEventListener("pointerup", end);
        removeEventListener("pointercancel", end);
        if (last) onEdit(last, said);
        setMoving(null);
        setLines([]);
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", end);
      addEventListener("pointercancel", end);
    },
    [design, onEdit, waiting]
  );

  const press = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // Nothing else on the page is marked while something is dragged.
    e.preventDefault();
    board.current!.focus({ preventScroll: true });
    const box = board.current!.getBoundingClientRect();
    const [x, y] = [((e.clientX - box.left) / box.width) * 100, ((e.clientY - box.top) / box.height) * 100];
    const within = (l: Layer) => x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h;
    const under = layerAt(design, x, y);
    if (e.shiftKey) return under ? onChoose(under, true) : undefined;
    const inChosen = layer && (within(layer) || design.layers.some((l) => also.has(l.id) && within(l)));
    // What is chosen is dragged even from under another part; a click without dragging then chooses that one.
    const id = inChosen ? layer.id : under;
    if (!inChosen) onChoose(id);
    if (!id) return;
    if (inChosen && (under !== id || also.size > 0)) {
      const [x0, y0] = [e.clientX, e.clientY];
      addEventListener("pointerup", (u) => Math.hypot(u.clientX - x0, u.clientY - y0) < 3 && onChoose(under), { once: true });
    }
    const together = inChosen ? also : undefined;
    const move = (l: Layer, dx: number, dy: number, m: PointerEvent) => {
      const { box: at, lines: on } = m.altKey ? { box: { ...l, x: l.x + dx, y: l.y + dy }, lines: [] } : snapped({ x: l.x + dx, y: l.y + dy, w: l.w, h: l.h });
      return { layer: { ...l, x: at.x, y: at.y }, lines: on };
    };
    follow(e, id, `Moved ${together?.size ? `${together.size + 1} parts` : `"${design.layers.find((l) => l.id === id)?.name}"`}`, move, together);
  };
  const size = (e: React.PointerEvent, id: string, [right, bottom]: readonly [number, number]) => {
    e.stopPropagation();
    follow(e, id, `Sized "${layer?.name}"`, (l, dx, dy, m) => {
      let [w, h] = [Math.max(2, l.w + (right ? dx : -dx)), Math.max(2, l.h + (bottom ? dy : -dy))];
      // Pictures, words and drawings keep their shape; Shift lets go of it. Shapes and lights are the other way round.
      const keeps = (l.kind === "picture" || l.kind === "text" || l.kind === "drawing") !== m.shiftKey;
      if (keeps) {
        const by = Math.max(w / l.w, h / l.h);
        [w, h] = [l.w * by, l.h * by];
      }
      const at = { x: right ? l.x : l.x + l.w - w, y: bottom ? l.y : l.y + l.h - h, w, h };
      return { layer: l.kind === "text" && keeps ? { ...l, ...at, size: Math.min(600, Math.max(10, l.size * (w / l.w))) } : { ...l, ...at } };
    });
  };
  const turn = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    follow(e, id, `Turned "${layer?.name}"`, (l, _dx, _dy, m, box) => {
      const [cx, cy] = [box.left + ((l.x + l.w / 2) / 100) * box.width, box.top + ((l.y + l.h / 2) / 100) * box.height];
      const angle = Math.round((Math.atan2(m.clientY - cy, m.clientX - cx) * 180) / Math.PI + 90);
      const near = Math.round(angle / 15) * 15;
      const turned = Math.abs(angle - near) < 3 ? near : angle;
      return { layer: { ...l, turn: ((turned + 540) % 360) - 180 || undefined } as Layer };
    });
  };
  const key = (e: React.KeyboardEvent) => {
    if (!layer || layer.held || waiting) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return onRemove();
    }
    if (e.key === "Escape") return onChoose(null);
    const by = STEPS[e.key];
    if (!by) return;
    e.preventDefault();
    const [step, sizing] = [e.altKey ? 0.25 : 1, e.shiftKey];
    const one = (now: Design) => (now.layers.some((l) => l.id === layer.id && !l.held) ? setLayer(sizing ? now : shift(now, also, by[0] * step, by[1] * step), layer.id, (l) => (sizing ? { ...l, w: Math.max(2, l.w + by[0] * step), h: Math.max(2, l.h + by[1] * step) } : { ...l, x: l.x + by[0] * step, y: l.y + by[1] * step })) : now);
    onEdit(one, `${sizing ? "Sized" : "Moved"} "${layer.name}"`);
  };
  return (
    <div
      ref={board}
      role="group"
      tabIndex={0}
      aria-label={`${label}. ${layer ? `${layer.name} is chosen: arrow keys move it, with Shift they size it, Delete removes it.` : "Choose a part here, or in the list of parts."}`}
      className="paper relative touch-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 [overflow:visible!important]"
      onPointerDown={press}
      onKeyDown={key}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        onFiles([...e.dataTransfer.files]);
      }}
    >
      <DesignView design={shown} wanting onRoot={onRoot} className="rounded-[inherit]" />
      {waiting && <span className="absolute inset-0 animate-pulse rounded-[inherit] bg-sheet/25" aria-hidden />}
      {/* Where YouTube prints how long the video is. */}
      <span className="pointer-events-none absolute grid place-items-center rounded-[4px] bg-black/80 text-[11px] leading-none font-semibold text-white" style={{ right: "1.2%", bottom: "2%", width: `${LENGTH_CHIP.w - 5}%`, height: `${LENGTH_CHIP.h - 6}%` }} aria-hidden>
        12:34
      </span>
      {lines.map((l, i) => (
        <span key={i} aria-hidden className={cn("pointer-events-none absolute bg-crop", l.x !== undefined ? "inset-y-0 w-px" : "inset-x-0 h-px")} style={l.x !== undefined ? { left: `${l.x}%` } : { top: `${l.y}%` }} />
      ))}
      {!waiting &&
        shown.layers
          .filter((l) => also.has(l.id))
          .map((l) => <div key={l.id} aria-hidden className="pointer-events-none absolute outline-1 outline-crop" style={{ left: `${l.x}%`, top: `${l.y}%`, width: `${l.w}%`, height: `${l.h}%`, transform: l.turn ? `rotate(${l.turn}deg)` : undefined }} />)}
      {layer && !waiting && (
        <div className={cn("pointer-events-none absolute outline-2 outline-crop", layer.held && "outline-dashed")} style={{ left: `${layer.x}%`, top: `${layer.y}%`, width: `${layer.w}%`, height: `${layer.h}%`, transform: layer.turn ? `rotate(${layer.turn}deg)` : undefined }} aria-hidden>
          {!layer.held && also.size === 0 && (
            <>
              {CORNERS.map(([r, b, cursor]) => (
                <span key={`${r}${b}`} data-corner={`${r}${b}`} className="pointer-events-auto absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-crop bg-sheet" style={{ left: `${r * 100}%`, top: `${b * 100}%`, cursor }} onPointerDown={(e) => size(e, layer.id, [r, b])} />
              ))}
              <span className="pointer-events-auto absolute left-1/2 size-3.5 -translate-x-1/2 cursor-grab rounded-full border-2 border-sheet bg-crop" style={{ top: layer.y > 6 ? -22 : 10 }} onPointerDown={(e) => turn(e, layer.id)} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
