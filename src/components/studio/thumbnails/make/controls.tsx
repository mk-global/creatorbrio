"use client";

/** The small controls a design's parts are changed with (#614). */
import { useId, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { Colour, Paint } from "@/lib/video/thumbnails/make/design";
import { solid, withSolid } from "./edit";

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3">
      <span className="text-[13px] text-graphite">{label}</span>
      <span className="flex items-center gap-2">{children}</span>
    </div>
  );
}

export function Slider({ label, value, min, max, step = 1, unit = "", plain, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; plain?: number; onChange: (value: number) => void }) {
  const id = useId();
  return (
    <div className="grid min-h-9 grid-cols-[92px_minmax(0,1fr)_52px] items-center gap-2">
      <label htmlFor={id} className="truncate text-[13px] text-graphite">
        {label}
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => plain !== undefined && onChange(plain)} className="w-full accent-[var(--color-ink)]" />
      <span className="num text-right text-[12.5px] text-ink">
        {Math.round(value * 10) / 10}
        {unit}
      </span>
    </div>
  );
}

export function ColourField({ label, value, onChange }: { label: string; value: Colour; onChange: (value: Colour) => void }) {
  const [text, setText] = useState<string | null>(null);
  const use = (v: string) => {
    const said = v.trim().replace(/^([0-9a-f]{6})$/i, "#$1");
    if (/^#[0-9a-f]{6}$/i.test(said)) onChange(withSolid(value, said));
    setText(null);
  };
  return (
    <Row label={label}>
      <input aria-label={`${label}, as a code`} value={text ?? solid(value)} maxLength={7} onChange={(e) => setText(e.target.value)} onBlur={(e) => text !== null && use(e.target.value)} onKeyDown={(e) => e.key === "Enter" && use(e.currentTarget.value)} className="field meta !h-8 !w-[84px] !px-2 !text-[12px]" />
      <input type="color" aria-label={label} value={solid(value)} onChange={(e) => onChange(withSolid(value, e.target.value))} className="h-8 w-10 cursor-pointer rounded-[8px] bg-sheet p-1 shadow-[inset_0_0_0_1px_var(--color-field)]" />
    </Row>
  );
}

export function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-[13px] text-graphite">
      {label}
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-ink)]" />
    </label>
  );
}

export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, ReactNode, string?])[]; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-[8px] bg-hover p-0.5">
      {options.map(([v, face, name]) => (
        <button key={v} type="button" aria-pressed={v === value} aria-label={name} title={name} onClick={() => onChange(v)} className={cn("inline-flex h-7 min-w-8 items-center justify-center gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium", v === value ? "bg-sheet text-ink shadow-sm" : "text-graphite hover:text-ink")}>
          {face}
        </button>
      ))}
    </div>
  );
}

const kindOf = (p: Paint): "one" | "across" | "round" => (typeof p === "string" ? "one" : "from" in p ? "across" : "round");
const coloursIn = (p: Paint): [Colour, Colour] => (typeof p === "string" ? [p, p] : "from" in p ? [p.from, p.to] : [p.centre, p.edge]);

/** One colour, or two that run into each other. */
export function PaintField({ label, value, onChange }: { label: string; value: Paint; onChange: (value: Paint) => void }) {
  const [first, second] = coloursIn(value);
  const as = (kind: "one" | "across" | "round"): Paint => (kind === "one" ? first : kind === "across" ? { from: first, to: second, angle: 180 } : { centre: first, edge: second, at: [50, 50], reach: 80 });
  return (
    <div>
      <Row label={label}>
        <Segments label={label} value={kindOf(value)} onChange={(k) => onChange(as(k))} options={[["one", "One"], ["across", "Across"], ["round", "Round"]]} />
      </Row>
      {typeof value === "string" ? (
        <ColourField label="Colour" value={value} onChange={onChange} />
      ) : "from" in value ? (
        <>
          <ColourField label="From" value={value.from} onChange={(from) => onChange({ ...value, from })} />
          <ColourField label="To" value={value.to} onChange={(to) => onChange({ ...value, to })} />
          <Slider label="Direction" value={value.angle} min={0} max={360} unit="°" onChange={(angle) => onChange({ ...value, angle })} />
        </>
      ) : (
        <>
          <ColourField label="Middle" value={value.centre} onChange={(centre) => onChange({ ...value, centre })} />
          <ColourField label="Edge" value={value.edge} onChange={(edge) => onChange({ ...value, edge })} />
          <Slider label="Reach" value={value.reach} min={5} max={200} unit="%" onChange={(reach) => onChange({ ...value, reach })} />
          <Slider label="Across" value={value.at[0]} min={0} max={100} unit="%" onChange={(x) => onChange({ ...value, at: [x, value.at[1]] })} />
          <Slider label="Down" value={value.at[1]} min={0} max={100} unit="%" onChange={(y) => onChange({ ...value, at: [value.at[0], y] })} />
        </>
      )}
    </div>
  );
}

/** Settings that are seldom needed, closed until they are. */
export function More({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group border-t border-rule">
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between text-[13.5px] font-semibold text-ink [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden className="text-graphite transition-transform group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="pb-3">{children}</div>
    </details>
  );
}
