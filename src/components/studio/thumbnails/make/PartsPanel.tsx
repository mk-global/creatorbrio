"use client";

/** The parts of a design (#614), the front one first, with what is changed of the chosen one. */
import { ArrowDown, ArrowUp, Blend, Copy, Eye, EyeOff, Image as ImageIcon, Lock, PenTool, Plus, Shapes, Trash2, Type, Unlock } from "lucide-react";

import { Menu } from "@/components/app/Menu";
import { cn } from "@/lib/utils";
import type { Design, Layer, LayerKind } from "@/lib/video/thumbnails/make/design";
import type { Asset } from "@/lib/video/thumbnails/make/project";
import { PaintField } from "./controls";
import { addLayer, moveLayer, setLayer } from "./edit";
import { PartFields, type PartActions } from "./PartFields";

const ICONS: Record<LayerKind, typeof Type> = { text: Type, picture: ImageIcon, shape: Shapes, light: Blend, drawing: PenTool };

export interface PartsPanelProps {
  design: Design;
  assets: readonly Asset[];
  chosen: string | null;
  also: ReadonlySet<string>;
  onChoose: (id: string | null, more?: boolean) => void;
  /** A change, done to the design as it is when it is made. */
  onEdit: (change: (now: Design) => Design, said: string) => void;
  onAddPicture: () => void;
  actions: PartActions;
}

/** Parts a person adds, as they first are. */
const NEW = {
  text: { kind: "text", name: "Words", x: 8, y: 36, w: 48, h: 28, text: "Your words", font: "Anton", weight: 800, size: 150, colour: "#ffffff", align: "left", valign: "middle", line: 1 },
  shape: { kind: "shape", name: "Shape", x: 38, y: 34, w: 24, h: 32, shape: "rect", fill: "#ff5a36", stroke: null, width: 14 },
  arrow: { kind: "shape", name: "Arrow", x: 38, y: 40, w: 26, h: 20, shape: "arrow", fill: "#ff5a36", stroke: "#ff5a36", width: 18 },
  light: { kind: "light", name: "Light", x: 0, y: 0, w: 100, h: 100, light: "side", colour: "#000000", strength: 70, angle: 90, reach: 60, at: [50, 50] },
} as const;

export function PartsPanel({ design, assets, chosen, also, onChoose, onEdit, onAddPicture, actions }: PartsPanelProps) {
  const layer = design.layers.find((l) => l.id === chosen);
  /** Adds a part and chooses it. */
  const put = (part: Omit<Layer, "id">, said: string) => {
    let id: string | null = null;
    onEdit((now) => {
      const added = addLayer(now, part);
      id = added?.id ?? null;
      return added?.design ?? now;
    }, said);
    if (id) onChoose(id);
  };
  const add = (what: keyof typeof NEW) => put(structuredClone(NEW[what]) as unknown as Omit<Layer, "id">, `Added ${NEW[what].name.toLowerCase()}`);
  const set = (id: string, to: Partial<Layer>, said: string) => onEdit((now) => setLayer(now, id, (l) => ({ ...l, ...to }) as Layer), said);
  return (
    <div>
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-ink">Parts</h2>
        <Menu
          label="Add a part"
          trigger={
            <>
              <Plus className="size-4" aria-hidden />
              Add
            </>
          }
          triggerClassName="btn btn-quiet btn-sm"
          items={[
            { label: "Words", icon: <Type className="size-4" />, onSelect: () => add("text") },
            { label: "A picture", hint: "Yours, from the video, or from the library", icon: <ImageIcon className="size-4" />, onSelect: onAddPicture },
            { label: "A shape", icon: <Shapes className="size-4" />, onSelect: () => add("shape") },
            { label: "An arrow", icon: <ArrowUp className="size-4 rotate-45" />, onSelect: () => add("arrow") },
            { label: "Light or shade", icon: <Blend className="size-4" />, onSelect: () => add("light") },
          ]}
        />
      </div>
      <ul className="mt-2 max-h-[236px] overflow-y-auto" aria-label="Parts, the front one first">
        {[...design.layers].reverse().map((l) => {
          const Icon = ICONS[l.kind];
          return (
            <li key={l.id} className={cn("group flex h-9 items-center gap-1 rounded-[8px] pr-1", l.id === chosen ? "bg-ink text-sheet" : also.has(l.id) ? "bg-hover text-ink shadow-[inset_3px_0_0_var(--color-ink)]" : "text-ink hover:bg-hover")}>
              <button type="button" aria-pressed={l.id === chosen || also.has(l.id)} onClick={(e) => onChoose(l.id === chosen && !e.shiftKey ? null : l.id, e.shiftKey)} className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-left text-[13.5px]">
                <Icon className="size-4 shrink-0 opacity-70" aria-hidden />
                <span className={cn("truncate", l.hidden && "line-through opacity-60")}>{l.kind !== "text" ? l.name : l.text.trim() ? l.text.replace(/\s+/g, " ") : `${l.name} (empty)`}</span>
              </button>
              <IconButton label={l.held ? `Unlock ${l.name}` : `Lock ${l.name}, so nothing changes it`} shown={l.held || l.id === chosen} onClick={() => set(l.id, { held: l.held ? undefined : true }, `${l.held ? "Unlocked" : "Locked"} "${l.name}"`)}>
                {l.held ? <Lock className="size-3.5" aria-hidden /> : <Unlock className="size-3.5" aria-hidden />}
              </IconButton>
              <IconButton label={l.hidden ? `Show ${l.name}` : `Hide ${l.name}`} shown={l.hidden || l.id === chosen} onClick={() => set(l.id, { hidden: l.hidden ? undefined : true }, `${l.hidden ? "Showed" : "Hid"} "${l.name}"`)}>
                {l.hidden ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              </IconButton>
            </li>
          );
        })}
        {design.layers.length === 0 && <li className="py-2 text-[14px] text-graphite">Nothing on it yet. Add a part, or say below what it should show.</li>}
      </ul>
      {design.layers.length > 1 && <p className="mt-1.5 text-[12.5px] text-graphite">Hold Shift to choose several and move them together.</p>}
      <div className="mt-4 border-t border-rule pt-4">
        {layer && also.size > 0 ? (
          <p className="text-[14px] text-graphite">{also.size + 1} parts are chosen. Drag them together, or move them with the arrow keys.</p>
        ) : layer ? (
          <section aria-label={layer.name}>
            <div className="mb-2 flex items-center gap-1">
              <h3 className="mr-auto min-w-0 truncate text-[15px] font-semibold text-ink">{layer.name}</h3>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Bring it forward" title="Bring it forward" disabled={design.layers.at(-1)?.id === layer.id} onClick={() => onEdit((now) => moveLayer(now, layer.id, 1), `Brought "${layer.name}" forward`)}>
                <ArrowUp className="size-4" aria-hidden />
              </button>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Send it back" title="Send it back" disabled={design.layers[0]?.id === layer.id} onClick={() => onEdit((now) => moveLayer(now, layer.id, -1), `Sent "${layer.name}" back`)}>
                <ArrowDown className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="Copy it"
                title="Copy it"
                onClick={() => put({ ...structuredClone(layer), x: layer.x + 3, y: layer.y + 3, held: undefined } as Layer, `Copied "${layer.name}"`)}
              >
                <Copy className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="Remove it"
                title="Remove it"
                disabled={layer.held}
                onClick={() => {
                  onEdit((now) => ({ ...now, layers: now.layers.filter((l) => l.id !== layer.id || l.held) }), `Removed "${layer.name}"`);
                  onChoose(null);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
            <PartFields key={layer.id} layer={layer} assets={assets} onChange={(to) => set(layer.id, to, `Changed "${layer.name}"`)} actions={actions} />
          </section>
        ) : (
          <section aria-label="Background">
            <h3 className="mb-1 text-[15px] font-semibold text-ink">Behind everything</h3>
            <PaintField label="Colour" value={design.ground} onChange={(ground) => onEdit((now) => ({ ...now, ground }), "Changed the background colour")} />
          </section>
        )}
      </div>
    </div>
  );
}

function IconButton({ label, shown, onClick, children }: { label: string; shown?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={cn("grid size-7 shrink-0 place-items-center rounded-[6px] focus-visible:opacity-100 group-hover:opacity-100", !shown && "opacity-0")}>
      {children}
    </button>
  );
}
