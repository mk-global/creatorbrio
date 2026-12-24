"use client";

/**
 * A graphic's properties (#528), the same form in the library and in a video:
 * its content, made from the inputs its design names, then its colours and
 * type, then its pace. Nothing here knows any graphic in particular.
 */
import { useId, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { brandStyle } from "@/lib/video/motion/brand";
import { emptyValue } from "@/lib/video/motion/design";
import { MOTION_FONT_IDS, MOTION_FONTS, type MotionFontId } from "@/lib/video/motion/fonts";
import { PALETTE_ROLES, type FieldInput, type ImageValue, type MotionDesign, type MotionFieldValue, type MotionInput, type MotionValue, type MotionValues, type PaletteRole, type StyleOverride } from "@/lib/video/motion/types";
import { withValue } from "@/lib/video/studio/motion-library";
import { PictureField } from "./PictureField";

const INPUT = "w-full min-w-0 rounded-[8px] bg-sheet px-2.5 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)] placeholder:text-placeholder hover:shadow-[inset_0_0_0_1px_var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-1";
const SMALL = "btn btn-ghost btn-sm btn-icon !size-7";

export interface MotionByHandState {
  values: MotionValues;
  style: StyleOverride;
  speed: number;
}

export function MotionFields({ design, state, onChange }: { design: MotionDesign; state: MotionByHandState; onChange: (state: MotionByHandState) => void }) {
  const set = (id: string, value: MotionValue | undefined) => onChange({ ...state, values: withValue(state.values, id, value) });
  return (
    <div className="space-y-6">
      {design.inputs.length > 0 && (
        <Section title="Content">
          {design.inputs.map((input) =>
            input.type === "list" ? (
              <ListField key={input.id} input={input} value={(state.values[input.id] as Item[] | undefined) ?? input.default} onChange={(value) => set(input.id, value)} />
            ) : (
              <Field key={input.id} input={input} value={(state.values[input.id] as MotionFieldValue | undefined) ?? ("default" in input ? input.default : null)} onChange={(value) => set(input.id, value)} />
            )
          )}
        </Section>
      )}
      <StyleFields design={design} style={state.style} onChange={(style) => onChange({ ...state, style })} />
      <Section title="Pace">
        <PaceField speed={state.speed} onChange={(speed) => onChange({ ...state, speed })} />
      </Section>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <div className="mb-3 flex min-h-7 items-center justify-between gap-2">
        <h3 id={id} className="text-[14px] font-semibold text-ink">
          {title}
        </h3>
        {aside}
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Label({ htmlFor, input }: { htmlFor: string; input: Pick<MotionInput, "label" | "optional" | "hint"> }) {
  return (
    <label htmlFor={htmlFor} title={input.hint} className="mb-1 block text-[12.5px] font-medium text-ink">
      {input.label}
      {input.optional && <span className="font-normal text-graphite"> (optional)</span>}
    </label>
  );
}

function Field({ input, value, onChange }: { input: FieldInput; value: MotionFieldValue; onChange: (value: MotionFieldValue) => void }) {
  const id = useId();
  if (input.type === "image") return <PictureField label={input.label} optional={input.optional === true} value={value as ImageValue | null} onChange={onChange} />;
  if (input.type === "number") {
    return (
      <div>
        <Label htmlFor={id} input={input} />
        <input
          id={id}
          type="number"
          step="any"
          min={input.min}
          max={input.max}
          defaultValue={Number(value)}
          key={`${input.id}${String(value)}`}
          onBlur={(e) => {
            const typed = Number(e.target.value);
            // An unreadable number goes back; one past its range is brought to it.
            const next = e.target.value.trim() === "" || !Number.isFinite(typed) ? Number(value) : Math.min(input.max, Math.max(input.min, typed));
            if (next !== value) onChange(next);
            else e.target.value = String(value);
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className={`${INPUT} h-9 tabular-nums`}
        />
      </div>
    );
  }
  const text = String(value ?? "");
  const long = input.max > 60;
  const Tag = long ? "textarea" : "input";
  return (
    <div>
      <Label htmlFor={id} input={input} />
      <Tag id={id} value={text} maxLength={input.max} rows={long ? 2 : undefined} onChange={(e) => onChange(oneLine(e.target.value))} aria-invalid={!input.optional && text.trim() === "" ? true : undefined} aria-describedby={`${id}-hint`} className={long ? `${INPUT} resize-y py-2 leading-snug` : `${INPUT} h-9`} />
      <p id={`${id}-hint`} className={!input.optional && text.trim() === "" ? "mt-1 text-[12px] text-alert" : "sr-only"}>
        {!input.optional && text.trim() === "" ? "This needs some words." : (input.hint ?? `At most ${input.max} characters.`)}
      </p>
    </div>
  );
}

/** The words are one paragraph that the graphic breaks into lines itself, so a line break or a tab is a space. */
const oneLine = (text: string) => text.replace(/\s*[\t\r\n\u2028\u2029]+\s*/g, " ");

type Item = Record<string, MotionFieldValue>;

function ListField({ input, value, onChange }: { input: Extract<MotionInput, { type: "list" }>; value: Item[]; onChange: (value: Item[]) => void }) {
  const move = (from: number, to: number) => {
    const next = [...value];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  return (
    <fieldset>
      <legend className="mb-1.5 text-[12.5px] font-medium text-ink">{input.label}</legend>
      <ol className="space-y-2">
        {value.map((item, i) => (
          <li key={i} className="rounded-[10px] bg-ground p-3">
            <div className="mb-1 flex items-center gap-0.5">
              <span className="mr-auto text-[12px] font-semibold text-graphite tabular-nums">{i + 1}</span>
              <button type="button" className={SMALL} disabled={i === 0} aria-label={`Move item ${i + 1} up`} onClick={() => move(i, i - 1)}>
                <ArrowUp className="size-3.5" aria-hidden />
              </button>
              <button type="button" className={SMALL} disabled={i === value.length - 1} aria-label={`Move item ${i + 1} down`} onClick={() => move(i, i + 1)}>
                <ArrowDown className="size-3.5" aria-hidden />
              </button>
              <button type="button" className={SMALL} disabled={value.length <= input.min} aria-label={`Remove item ${i + 1}`} onClick={() => onChange(value.filter((_, at) => at !== i))}>
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </div>
            <div className="space-y-2.5">
              {input.item.map((field) => (
                <Field key={field.id} input={field} value={item[field.id] ?? emptyValue(field)} onChange={(v) => onChange(value.map((it, at) => (at === i ? { ...it, [field.id]: v } : it)))} />
              ))}
            </div>
          </li>
        ))}
      </ol>
      <button type="button" className="btn btn-quiet btn-sm mt-2" disabled={value.length >= input.max} onClick={() => onChange([...value, Object.fromEntries(input.item.map((f) => [f.id, "default" in f ? f.default : null]))])}>
        <Plus className="size-3.5" aria-hidden />
        Add an item
      </button>
      {value.length >= input.max && <p className="mt-1 text-[12px] text-graphite">This graphic holds at most {input.max}.</p>}
    </fieldset>
  );
}

const ROLES: Record<PaletteRole, string> = { background: "Background", surface: "Panels", primary: "Main", secondary: "Second", accent: "Accent", text: "Words", muted: "Quiet words" };
const OWN = "own";
const MIXED = "mixed";

function StyleFields({ design, style, onChange }: { design: MotionDesign; style: StyleOverride; onChange: (style: StyleOverride) => void }) {
  const { brands } = useApp();
  const id = useId();
  const palette = { ...design.style.palette, ...style.palette };
  const fonts = { ...design.style.fonts, ...style.fonts };
  const same = (a: StyleOverride) => PALETTE_ROLES.every((r) => a.palette?.[r] === palette[r]) && a.fonts?.heading === fonts.heading && a.fonts?.body === fonts.body;
  const own = same(design.style);
  const brand = brands.find((b) => same(brandStyle(b)));
  const chosen = own ? OWN : (brand?.id ?? MIXED);
  const used = JSON.stringify(design.layers);
  return (
    <Section
      title="Look"
      aside={
        !own && (
          <button type="button" className="btn btn-ghost btn-sm !h-7 !px-2 !text-[12px]" onClick={() => onChange({})}>
            <RotateCcw className="size-3" aria-hidden />
            Its own look
          </button>
        )
      }
    >
      <div>
        <label htmlFor={`${id}-look`} className="mb-1 block text-[12.5px] font-medium text-ink">
          Colours and type of
        </label>
        <select id={`${id}-look`} value={chosen} onChange={(e) => onChange(e.target.value === OWN ? {} : brandStyle(brands.find((b) => b.id === e.target.value)!))} className={`${INPUT} h-9`}>
          <option value={OWN}>The graphic itself</option>
          {chosen === MIXED && (
            <option value={MIXED} disabled>
              A mix of your own
            </option>
          )}
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        {/* Only the colours this graphic paints with: another would change nothing on screen. */}
        {PALETTE_ROLES.filter((role) => used.includes(`$${role}`)).map((role) => (
          <label key={role} className="flex cursor-pointer items-center gap-2 rounded-[8px] py-0.5 text-[12.5px] text-ink">
            <input type="color" value={palette[role]} onChange={(e) => onChange({ ...style, palette: { ...style.palette, [role]: e.target.value.toLowerCase() } })} className="h-7 w-9 shrink-0 cursor-pointer rounded-[6px] bg-sheet p-0.5 shadow-[inset_0_0_0_1px_var(--color-field)]" />
            {ROLES[role]}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(["heading", "body"] as const).map((which) => (
          <div key={which}>
            <label htmlFor={`${id}-${which}`} className="mb-1 block text-[12.5px] font-medium text-ink">
              {which === "heading" ? "Headings" : "Other words"}
            </label>
            <select id={`${id}-${which}`} value={fonts[which]} onChange={(e) => onChange({ ...style, fonts: { ...style.fonts, [which]: e.target.value as MotionFontId } })} className={`${INPUT} h-9`}>
              {MOTION_FONT_IDS.map((f) => (
                <option key={f} value={f}>
                  {MOTION_FONTS[f].label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </Section>
  );
}

const PACES = [0.5, 0.6, 0.75, 0.9, 1, 1.15, 1.35, 1.6, 2];

function PaceField({ speed, onChange }: { speed: number; onChange: (speed: number) => void }) {
  const id = useId();
  const at = PACES.reduce((best, p, i) => (Math.abs(p - speed) < Math.abs(PACES[best] - speed) ? i : best), 0);
  return (
    <div>
      <div className="mb-1 flex justify-between text-[12.5px]">
        <label htmlFor={id} className="font-medium text-ink">
          How fast it moves
        </label>
        <span className="text-graphite">{speed === 1 ? "As designed" : speed < 1 ? `Slower, ${speed}×` : `Faster, ${speed}×`}</span>
      </div>
      <input id={id} type="range" min={0} max={PACES.length - 1} value={at} onChange={(e) => onChange(PACES[Number(e.target.value)])} aria-valuetext={`${speed} times`} className="block w-full accent-[var(--color-ink)]" />
    </div>
  );
}
