"use client";

/** What can be changed of one part by hand (#614): what it is first, then its place and what is around it. */
import { AlignCenter, AlignLeft, AlignRight, Scissors, Loader2 } from "lucide-react";
import { useState } from "react";

import { BLENDS, FACES, isFace, LIGHTS, SHAPES, type DrawingLayer, type Layer, type LightLayer, type PictureLayer, type ShapeLayer, type TextLayer } from "@/lib/video/thumbnails/make/design";
import { assetAddress, type Asset } from "@/lib/video/thumbnails/make/project";
import { Choice } from "../parts";
import { ColourField, More, PaintField, Row, Segments, Slider, Toggle } from "./controls";
import { coloursOf, recoloured } from "./edit";

export interface PartActions {
  /** Makes the words as large as their place takes. */
  onFill: () => void;
  /** Its words or their letters were changed: they are made smaller where they no longer fit. */
  onWords: () => void;
  onReplacePicture: () => void;
  onCut: () => Promise<void>;
  /** This computer can cut subjects out. */
  cuts: boolean;
}
type Change<L extends Layer> = (to: Partial<L>) => void;

export function PartFields({ layer, assets, onChange, actions }: { layer: Layer; assets: readonly Asset[]; onChange: (to: Partial<Layer>) => void; actions: PartActions }) {
  return (
    <fieldset disabled={layer.held} className="disabled:opacity-60">
      {layer.held && <p className="mb-2 text-[13px] text-graphite">Locked: nothing changes it until you unlock it in the list.</p>}
      {layer.kind === "text" && <TextFields layer={layer} change={onChange as Change<TextLayer>} actions={actions} />}
      {layer.kind === "picture" && <PictureFields layer={layer} asset={assets.find((a) => a.id === layer.picture)} change={onChange as Change<PictureLayer>} actions={actions} />}
      {layer.kind === "shape" && <ShapeFields layer={layer} change={onChange as Change<ShapeLayer>} />}
      {layer.kind === "light" && <LightFields layer={layer} change={onChange as Change<LightLayer>} />}
      {layer.kind === "drawing" && <DrawingFields layer={layer} change={onChange as Change<DrawingLayer>} />}
      {layer.kind !== "light" && <Around layer={layer} onChange={onChange} />}
      <More title="Place">
        <Slider label="Across" value={layer.x} min={-50} max={100} unit="%" onChange={(x) => onChange({ x })} />
        <Slider label="Down" value={layer.y} min={-50} max={100} unit="%" onChange={(y) => onChange({ y })} />
        <Slider label="Width" value={layer.w} min={2} max={200} unit="%" onChange={(w) => onChange({ w })} />
        <Slider label="Height" value={layer.h} min={2} max={200} unit="%" onChange={(h) => onChange({ h })} />
        <Slider label="Turned" value={layer.turn ?? 0} min={-180} max={180} unit="°" plain={0} onChange={(turn) => onChange({ turn: turn || undefined })} />
        <Slider label="Strength" value={layer.opacity ?? 100} min={0} max={100} unit="%" plain={100} onChange={(opacity) => onChange({ opacity: opacity === 100 ? undefined : opacity })} />
        <Row label="Mixed with what is behind">
          <Choice label="Mixed with what is behind" value={layer.blend ?? "normal"} onChange={(v) => onChange({ blend: v === "normal" ? undefined : (v as Layer["blend"]) })} options={BLENDS.map((b) => [b, { normal: "Not mixed", multiply: "Darker", screen: "Lighter", overlay: "Stronger", "soft-light": "A little stronger", color: "Colour only" }[b]])} />
        </Row>
      </More>
    </fieldset>
  );
}

function TextFields({ layer, change, actions }: { layer: TextLayer; change: Change<TextLayer>; actions: PartActions }) {
  const [face, setFace] = useState<string | null>(null);
  const known = FACES.some(([f]) => f === layer.font);
  const mark = layer.marks?.[0];
  /** A change after which the words may need more room than they have. */
  const letters = (to: Partial<TextLayer>) => (change(to), actions.onWords());
  return (
    <div className="space-y-1">
      <label className="block text-[13px] text-graphite">
        <span className="sr-only">Its words</span>
        <textarea rows={2} maxLength={200} value={layer.text} onChange={(e) => letters({ text: e.target.value })} className="field !min-h-[72px] !text-[15px] !font-semibold" />
      </label>
      <div className="flex flex-wrap items-center gap-2 py-1">
        <Choice label="Font" value={known ? layer.font : "other"} onChange={(v) => (v === "other" ? setFace(layer.font) : (setFace(null), letters({ font: v })))} options={[...FACES.map(([f]) => [f, f] as const), ["other", known ? "Another font…" : layer.font]]} />
        <Choice label="Weight" value={String(layer.weight)} onChange={(v) => letters({ weight: Number(v) })} options={[["300", "Light"], ["400", "Regular"], ["500", "Medium"], ["600", "Semibold"], ["700", "Bold"], ["800", "Heavy"]]} />
      </div>
      {(face !== null || !known) && (
        <input aria-label="A font by its Google Fonts name" placeholder="Its Google Fonts name" value={face ?? layer.font} maxLength={60} onChange={(e) => setFace(e.target.value)} onBlur={(e) => isFace(e.target.value.trim()) && e.target.value.trim() !== layer.font && letters({ font: e.target.value.trim() })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="field !h-9 !text-[14px]" />
      )}
      <Slider label="Size" value={layer.size} min={24} max={420} onChange={(size) => change({ size })} />
      <div className="flex flex-wrap items-center justify-between gap-2 py-1">
        <Segments
          label="Side"
          value={layer.align}
          onChange={(align) => change({ align })}
          options={[
            ["left", <AlignLeft key="l" className="size-4" aria-hidden />, "To the left"],
            ["center", <AlignCenter key="c" className="size-4" aria-hidden />, "In the middle"],
            ["right", <AlignRight key="r" className="size-4" aria-hidden />, "To the right"],
          ]}
        />
        <button type="button" className="btn btn-quiet btn-sm" onClick={actions.onFill}>
          Fill its space
        </button>
      </div>
      <ColourField label="Colour" value={layer.colour} onChange={(colour) => change({ colour })} />
      <Row label="Words in another colour">
        <input aria-label="Words in another colour" value={mark?.words ?? ""} placeholder="One word" maxLength={80} onChange={(e) => change({ marks: e.target.value ? [{ words: e.target.value, colour: mark?.colour ?? "#ffc53d" }, ...(layer.marks?.slice(1) ?? [])] : undefined })} className="field !h-8 !w-[128px] !px-2 !text-[13px]" />
      </Row>
      {mark && <ColourField label="Their colour" value={mark.colour} onChange={(colour) => change({ marks: [{ ...mark, colour }, ...layer.marks!.slice(1)] })} />}
      <More title="Letters">
        <Toggle label="Capitals" on={layer.caps ?? false} onChange={(on) => letters({ caps: on || undefined })} />
        <Toggle label="Slanted" on={layer.italic ?? false} onChange={(on) => letters({ italic: on || undefined })} />
        <Slider label="Lines apart" value={layer.line} min={0.7} max={1.6} step={0.01} onChange={(line) => letters({ line })} />
        <Slider label="Letters apart" value={layer.spacing ?? 0} min={-80} max={200} plain={0} onChange={(spacing) => letters({ spacing: spacing || undefined })} />
        <Toggle label="A ground behind the words" on={Boolean(layer.box)} onChange={(on) => letters({ box: on ? { colour: "#000000", pad: 16, round: 8 } : undefined })} />
        {layer.box && (
          <>
            <ColourField label="Its colour" value={layer.box.colour} onChange={(colour) => change({ box: { ...layer.box!, colour } })} />
            <Slider label="Its room" value={layer.box.pad} min={0} max={60} onChange={(pad) => letters({ box: { ...layer.box!, pad } })} />
            <Slider label="Its corners" value={layer.box.round} min={0} max={60} onChange={(round) => change({ box: { ...layer.box!, round } })} />
          </>
        )}
      </More>
    </div>
  );
}

function PictureFields({ layer, asset, change, actions }: { layer: PictureLayer; asset: Asset | undefined; change: Change<PictureLayer>; actions: PartActions }) {
  const [cutting, setCutting] = useState(false);
  const fade = (side: "left" | "right" | "top" | "bottom", v: number) => change({ fade: { ...layer.fade, [side]: v || undefined } });
  return (
    <div>
      <div className="flex items-center gap-3 pb-2">
        {layer.picture && (
          // eslint-disable-next-line @next/next/no-img-element -- a local picture, served by the app itself
          <img src={assetAddress(layer.picture, true)} alt="" className="h-14 w-20 rounded-[8px] bg-hover object-contain" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] text-ink">{asset?.name ?? layer.wanted ?? "No picture yet"}</p>
          {asset && <p className="text-[12.5px] text-graphite">{{ given: "Your picture", film: "A moment of a video", made: "Made on this computer", cut: "Cut out of a picture", logo: "Logo" }[asset.kind]}</p>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pb-1">
        <button type="button" className="btn btn-quiet btn-sm" onClick={actions.onReplacePicture}>
          {layer.picture ? "Replace" : "Choose a picture"}
        </button>
        {layer.picture && asset?.kind !== "cut" && actions.cuts && (
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={cutting}
            onClick={() => {
              setCutting(true);
              void actions.onCut().finally(() => setCutting(false));
            }}
          >
            {cutting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Scissors className="size-4" aria-hidden />}
            Cut out the subject
          </button>
        )}
      </div>
      <Row label="In its place">
        <Segments label="In its place" value={layer.fit} onChange={(fit) => change({ fit })} options={[["cover", "Fills it"], ["contain", "Whole"]]} />
      </Row>
      <Slider label="Closer" value={layer.zoom} min={1} max={5} step={0.05} unit="x" plain={1} onChange={(zoom) => change({ zoom })} />
      <Slider label="Seen, across" value={layer.at[0]} min={0} max={100} unit="%" onChange={(x) => change({ at: [x, layer.at[1]] })} />
      <Slider label="Seen, down" value={layer.at[1]} min={0} max={100} unit="%" onChange={(y) => change({ at: [layer.at[0], y] })} />
      <Toggle label="Mirrored" on={layer.flip ?? false} onChange={(on) => change({ flip: on || undefined })} />
      <More title="Light and colour" open>
        {(
          [
            ["brightness", "Brightness", 40, 220, 100],
            ["contrast", "Contrast", 40, 200, 100],
            ["saturation", "Colour", 0, 220, 100],
            ["warmth", "Warmth", -100, 100, 0],
            ["blur", "Blur", 0, 40, 0],
          ] as const
        ).map(([key, label, min, max, plain]) => (
          <Slider key={key} label={label} value={layer[key] ?? plain} min={min} max={max} plain={plain} onChange={(v) => change({ [key]: v === plain ? undefined : v })} />
        ))}
        <Toggle label="In one colour" on={Boolean(layer.tint)} onChange={(on) => change({ tint: on ? { colour: "#2a5d8f", strength: 70 } : undefined })} />
        {layer.tint && (
          <>
            <ColourField label="Which" value={layer.tint.colour} onChange={(colour) => change({ tint: { ...layer.tint!, colour } })} />
            <Slider label="How much" value={layer.tint.strength} min={5} max={100} unit="%" onChange={(strength) => change({ tint: { ...layer.tint!, strength } })} />
          </>
        )}
      </More>
      <More title="Edges">
        {(["left", "right", "top", "bottom"] as const).map((side) => (
          <Slider key={side} label={`Fades ${{ left: "left", right: "right", top: "above", bottom: "below" }[side]}`} value={layer.fade?.[side] ?? 0} min={0} max={100} unit="%" plain={0} onChange={(v) => fade(side, v)} />
        ))}
        <Slider label="Corners" value={Math.min(200, layer.round ?? 0)} min={0} max={200} plain={0} onChange={(v) => change({ round: v || undefined })} />
      </More>
    </div>
  );
}

const SHAPE_NAMES: Record<ShapeLayer["shape"], string> = { rect: "Rectangle", ellipse: "Circle", ring: "Ring", line: "Line", arrow: "Arrow", curved_arrow: "Curved arrow", cross: "Cross", check: "Tick", triangle: "Triangle", burst: "Burst" };
export const shapeOptions = SHAPES.map((s) => [s, SHAPE_NAMES[s]] as const);
function ShapeFields({ layer, change }: { layer: ShapeLayer; change: Change<ShapeLayer> }) {
  return (
    <div>
      <Row label="Shape">
        <Choice label="Shape" value={layer.shape} onChange={(v) => change({ shape: v as ShapeLayer["shape"] })} options={shapeOptions} />
      </Row>
      <Toggle label="Filled" on={layer.fill !== null} onChange={(on) => change({ fill: on ? (layer.stroke ?? "#ff5a36") : null, ...(!on && !layer.stroke ? { stroke: "#ff5a36", width: layer.width || 12 } : {}) })} />
      {layer.fill !== null && <PaintField label="Colour" value={layer.fill} onChange={(fill) => change({ fill })} />}
      <Toggle label="A line around it" on={layer.stroke !== null} onChange={(on) => change({ stroke: on ? "#ffffff" : null, width: layer.width || 12 })} />
      {layer.stroke !== null && <ColourField label="Line" value={layer.stroke} onChange={(stroke) => change({ stroke })} />}
      <Slider label="Thickness" value={layer.width} min={0} max={80} onChange={(width) => change({ width })} />
      {layer.shape === "rect" && <Slider label="Corners" value={layer.round ?? 0} min={0} max={200} plain={0} onChange={(round) => change({ round: round || undefined })} />}
      <Toggle label="Mirrored" on={layer.flip ?? false} onChange={(on) => change({ flip: on || undefined })} />
    </div>
  );
}

function LightFields({ layer, change }: { layer: LightLayer; change: Change<LightLayer> }) {
  const placed = layer.light === "glow" || layer.light === "rays" || layer.light === "vignette";
  return (
    <div>
      <Row label="Kind">
        <Choice label="Kind" value={layer.light} onChange={(v) => change({ light: v as LightLayer["light"] })} options={LIGHTS.map((l) => [l, { side: "From one side", glow: "Glow", vignette: "Darker edges", rays: "Rays", dots: "Dots", grid: "Grid" }[l]])} />
      </Row>
      <ColourField label="Colour" value={layer.colour} onChange={(colour) => change({ colour })} />
      <Slider label="Strength" value={layer.strength} min={0} max={100} unit="%" onChange={(strength) => change({ strength })} />
      <Slider label="Reach" value={layer.reach} min={5} max={150} unit="%" onChange={(reach) => change({ reach })} />
      {layer.light === "side" && <Slider label="Direction" value={layer.angle} min={0} max={360} unit="°" onChange={(angle) => change({ angle })} />}
      {placed && (
        <>
          <Slider label="Across" value={layer.at[0]} min={0} max={100} unit="%" onChange={(x) => change({ at: [x, layer.at[1]] })} />
          <Slider label="Down" value={layer.at[1]} min={0} max={100} unit="%" onChange={(y) => change({ at: [layer.at[0], y] })} />
        </>
      )}
    </div>
  );
}

function DrawingFields({ layer, change }: { layer: DrawingLayer; change: Change<DrawingLayer> }) {
  const colours = coloursOf(layer.items).slice(0, 8);
  return (
    <div>
      <p className="pb-1 text-[13px] text-graphite">Drawn from {layer.items.length === 1 ? "one form" : `${layer.items.length} forms`}. Its colours are changed here; to change what it shows, say so below the picture.</p>
      {colours.map((c, i) => (
        <ColourField key={i} label={`Colour ${i + 1}`} value={c} onChange={(to) => change({ items: recoloured(layer.items, c, to) })} />
      ))}
    </div>
  );
}

/** An outline, a shadow and a glow, which every kind but light may have. */
function Around({ layer, onChange }: { layer: Layer; onChange: (to: Partial<Layer>) => void }) {
  const { outline, shadow, glow } = layer;
  return (
    <More title="Outline, shadow, glow" open={Boolean(outline || shadow || glow)}>
      <Toggle label="Outline" on={Boolean(outline)} onChange={(on) => onChange({ outline: on ? { colour: "#ffffff", width: 6 } : undefined })} />
      {outline && (
        <>
          <ColourField label="Its colour" value={outline.colour} onChange={(colour) => onChange({ outline: { ...outline, colour } })} />
          <Slider label="Width" value={outline.width} min={1} max={30} onChange={(width) => onChange({ outline: { ...outline, width } })} />
        </>
      )}
      <Toggle label="Shadow" on={Boolean(shadow)} onChange={(on) => onChange({ shadow: on ? { colour: "#000000", x: 0, y: 10, blur: 20, strength: 60 } : undefined })} />
      {shadow && (
        <>
          <Slider label="Strength" value={shadow.strength} min={5} max={100} unit="%" onChange={(strength) => onChange({ shadow: { ...shadow, strength } })} />
          <Slider label="Softness" value={shadow.blur} min={0} max={80} onChange={(blur) => onChange({ shadow: { ...shadow, blur } })} />
          <Slider label="Across" value={shadow.x} min={-60} max={60} onChange={(x) => onChange({ shadow: { ...shadow, x } })} />
          <Slider label="Down" value={shadow.y} min={-60} max={60} onChange={(y) => onChange({ shadow: { ...shadow, y } })} />
        </>
      )}
      <Toggle label="Glow" on={Boolean(glow)} onChange={(on) => onChange({ glow: on ? { colour: "#ffd27a", size: 30, strength: 80 } : undefined })} />
      {glow && (
        <>
          <ColourField label="Its colour" value={glow.colour} onChange={(colour) => onChange({ glow: { ...glow, colour } })} />
          <Slider label="Size" value={glow.size} min={2} max={120} onChange={(size) => onChange({ glow: { ...glow, size } })} />
          <Slider label="Strength" value={glow.strength} min={5} max={100} unit="%" onChange={(strength) => onChange({ glow: { ...glow, strength } })} />
        </>
      )}
    </More>
  );
}
