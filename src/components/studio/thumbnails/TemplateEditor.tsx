"use client";

/**
 * A template to edit (#609): every part is moved and sized on the picture, or
 * with the arrow keys, and holds the person's own words or picture. It is
 * saved as it is changed. Making a finished thumbnail from it is not here yet,
 * and the page says so.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";

import { useGoogleFonts } from "@/components/app/useGoogleFonts";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { within } from "@/lib/video/thumbnails/templates";
import { hasWords, LIMITS, SLOT_ROLES, type SlotRole, type Template, type TemplatePart } from "@/lib/video/thumbnails/types";
import { cn } from "@/lib/utils";
import { PictureField } from "../motion/PictureField";
import { problemOf } from "../motion/useMotion";
import { SectionPage } from "../StudioNav";
import { BackLink, Choice, slotLabel } from "./parts";
import { PartFace } from "./TemplateFace";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

const SAVE_MS = 700;

export function TemplateEditor({ id, loaded, onOpen }: { id: string; loaded: Loaded; onOpen: OpenThumbnail }) {
  const stored = loaded.library.templates.find((t) => t.id === id);
  const back = <BackLink onClick={() => onOpen({ view: "templates" })}>Templates</BackLink>;
  if (!stored)
    return (
      <SectionPage>
        {back}
        <p className="mt-6 text-[15px] text-graphite">This template is not in the library any more.</p>
      </SectionPage>
    );
  return <Editor stored={stored} loaded={loaded} onOpen={onOpen} back={back} />;
}

/** The template as it is on screen, saved a moment after the last change and when the page is left. */
function useSaved(stored: Template, loaded: Loaded) {
  const { calls, reload } = loaded.thumbnails;
  const [template, setTemplate] = useState(stored);
  const [state, setState] = useState<{ said: "saved" | "saving" | "failed"; why?: string }>({ said: "saved" });
  const waiting = useRef<Template | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // One at a time, so an earlier save never lands on a later one.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback(() => {
    clearTimeout(timer.current);
    const now = waiting.current;
    if (!now) return last.current;
    waiting.current = null;
    last.current = last.current.then(() =>
      calls.changeTemplate(now.id, now).then(
        () => !waiting.current && setState({ said: "saved" }),
        (e: unknown) => {
          waiting.current ??= now;
          setState({ said: "failed", why: problemOf(e) });
        }
      )
    );
    return last.current;
  }, [calls]);
  const change = useCallback(
    (edit: (t: Template) => Template) => {
      setTemplate((t) => {
        const next = edit(t);
        waiting.current = next;
        return next;
      });
      setState({ said: "saving" });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_MS);
    },
    [save]
  );
  useEffect(() => () => void save().then(() => reload()), [save, reload]);
  return { template, change, state, save, drop: () => ((waiting.current = null), clearTimeout(timer.current)) };
}

function Editor({ stored, loaded, onOpen, back }: { stored: Template; loaded: Loaded; onOpen: OpenThumbnail; back: React.ReactNode }) {
  const { template, change, state, save, drop } = useSaved(stored, loaded);
  const [chosen, setChosen] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  useGoogleFonts([template.font]);
  const part = template.parts.find((p) => p.id === chosen);
  const pattern = template.patternId ? loaded.patterns.get(template.patternId) : undefined;
  const edit = (partId: string, to: (p: TemplatePart) => TemplatePart) => change((t) => ({ ...t, parts: t.parts.map((p) => (p.id === partId ? within(to(p)) : p)) }));
  const add = (role: SlotRole) => {
    const partId = `p${Math.max(0, ...template.parts.map((p) => Number(p.id.slice(1)))) + 1}`;
    change((t) => ({ ...t, parts: [...t.parts, { id: partId, role, x: 30, y: 35, w: 40, h: 30, note: slotLabel(role), text: hasWords(role) ? "Your words" : "", colour: role === "background" ? "ground" : "ink", picture: null }] }));
    setChosen(partId);
  };
  return (
    <SectionPage>
      {back}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="min-w-0 flex-1 basis-[260px]">
          <span className="sr-only">Name of the template</span>
          <input value={template.name} maxLength={LIMITS.name} onChange={(e) => change((t) => ({ ...t, name: e.target.value }))} className="field !h-12 !text-[20px] !font-semibold" />
        </label>
        <p role="status" className={cn("text-[14px]", state.said === "failed" ? "text-alert" : "text-graphite")}>
          {!template.name.trim() ? "Give it a name to save it." : state.said === "saved" ? "Saved" : state.said === "saving" ? "Saving…" : `Not saved. ${state.why}`}
        </p>
        {state.said === "failed" && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => void save()}>
            Try again
          </button>
        )}
      </div>
      <p className="mt-3 text-[14px] text-graphite">
        {pattern && (
          <>
            From{" "}
            <button type="button" className="font-medium text-ink underline underline-offset-4" onClick={() => onOpen({ pattern: pattern.id })}>
              {pattern.name}
            </button>
            .{" "}
          </>
        )}
        A layout to work out an idea with. CreatorBrio does not make a finished thumbnail from it yet.
      </p>
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Board template={template} chosen={chosen} onChoose={setChosen} onEdit={edit} />
        <div className="space-y-6">
          {part ? (
            <PartFields
              key={part.id}
              part={part}
              onChange={(next) => edit(part.id, () => next)}
              onRemove={() => {
                change((t) => ({ ...t, parts: t.parts.filter((p) => p.id !== part.id) }));
                setChosen(null);
              }}
            />
          ) : (
            <p className="text-[14px] text-graphite">Choose a part on the picture to change it.</p>
          )}
          <div className="border-t border-rule pt-5">
            <h2 className="text-[15px] font-semibold text-ink">Whole template</h2>
            <div className="mt-3 flex gap-4">
              {(["ground", "ink", "accent"] as const).map((k) => (
                <label key={k} className="text-[13px] text-graphite">
                  <span className="mb-1 block">{{ ground: "Ground", ink: "Words", accent: "Accent" }[k]}</span>
                  <input type="color" value={template.colours[k]} onChange={(e) => change((t) => ({ ...t, colours: { ...t.colours, [k]: e.target.value } }))} className="h-9 w-14 cursor-pointer rounded-[8px] bg-sheet p-1 shadow-[inset_0_0_0_1px_var(--color-field)]" />
                </label>
              ))}
            </div>
            <FontName value={template.font} onChange={(font) => change((t) => ({ ...t, font }))} />
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {template.parts.length < LIMITS.parts && <Choice label="Add a part" value="" onChange={(v) => v && add(v as SlotRole)} options={SLOT_ROLES.map((r) => [r, slotLabel(r)])} all="Add a part" />}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(true)}>
                Remove the template
              </button>
            </div>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        variant="destructive"
        title={`Remove "${template.name}"?`}
        description="The template is removed. The pattern it came from stays."
        confirmLabel="Remove"
        onConfirm={() => {
          setRemoving(false);
          drop();
          void loaded.thumbnails.act((c) => c.forgetTemplate(template.id), "Removed.").then((done) => done && onOpen({ view: "templates" }));
        }}
      />
    </SectionPage>
  );
}

/** Kept while it is typed, and used once it can be a font's name. */
function FontName({ value, onChange }: { value: string; onChange: (font: string) => void }) {
  const [text, setText] = useState(value);
  const usable = /^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(text.trim());
  return (
    <label className="mt-4 block text-[13px] text-graphite">
      <span className="mb-1 block">Font, by its Google Fonts name</span>
      <input value={text} maxLength={60} onChange={(e) => setText(e.target.value)} onBlur={() => (usable ? text.trim() !== value && onChange(text.trim()) : setText(value))} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="field !h-10 !text-[14px]" />
    </label>
  );
}

function PartFields({ part, onChange, onRemove }: { part: TemplatePart; onChange: (part: TemplatePart) => void; onRemove: () => void }) {
  return (
    <section aria-label={slotLabel(part.role)}>
      <div className="flex items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold text-ink">{slotLabel(part.role)}</h2>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Remove this part" onClick={onRemove}>
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      {part.note && <p className="mt-0.5 text-[13px] text-graphite">{part.note}</p>}
      {hasWords(part.role) ? (
        <label className="mt-3 block text-[13px] text-graphite">
          <span className="mb-1 block">Its words</span>
          <textarea rows={2} maxLength={120} value={part.text} onChange={(e) => onChange({ ...part, text: e.target.value.replace(/\n/g, " ") })} className="field !min-h-[64px] !text-[14px]" />
        </label>
      ) : (
        part.role !== "mark" && (
          <div className="mt-3">
            <PictureField label="Its picture" optional value={part.picture} onChange={(picture) => onChange({ ...part, picture })} />
          </div>
        )
      )}
      {!part.picture && (
        <label className="mt-3 flex items-center gap-2 text-[13px] text-graphite">
          Colour
          <Choice label="Colour" value={part.colour} onChange={(v) => onChange({ ...part, colour: v as TemplatePart["colour"] })} options={[["ground", "Ground"], ["ink", "Words"], ["accent", "Accent"]]} />
        </label>
      )}
    </section>
  );
}

const STEPS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The picture itself: a part is dragged by its body, sized by its corner, and with Shift the arrow keys size it. */
function Board({ template, chosen, onChoose, onEdit }: { template: Template; chosen: string | null; onChoose: (id: string | null) => void; onEdit: (id: string, to: (p: TemplatePart) => TemplatePart) => void }) {
  const board = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent<HTMLElement>, part: TemplatePart, sizing: boolean) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onChoose(part.id);
    const target = e.currentTarget;
    const box = board.current!.getBoundingClientRect();
    const [x0, y0] = [e.clientX, e.clientY];
    target.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const dx = ((m.clientX - x0) / box.width) * 100;
      const dy = ((m.clientY - y0) / box.height) * 100;
      onEdit(part.id, (p) => (sizing ? { ...p, x: part.x, y: part.y, w: Math.min(100 - part.x, part.w + dx), h: Math.min(100 - part.y, part.h + dy) } : { ...p, x: part.x + dx, y: part.y + dy }));
    };
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  return (
    <div ref={board} className="paper relative aspect-video touch-none self-start overflow-hidden select-none [container-type:inline-size]" style={{ background: template.colours.ground }} onPointerDown={() => onChoose(null)}>
      {template.parts.map((p) => (
        <div key={p.id} className="absolute" style={{ left: `${p.x}%`, top: `${p.y}%`, width: `${p.w}%`, height: `${p.h}%` }}>
          <button
            type="button"
            aria-label={`${slotLabel(p.role)}${p.text ? `: ${p.text}` : ""}. Arrow keys move it, with Shift they size it.`}
            aria-pressed={p.id === chosen}
            className={cn("block h-full w-full cursor-move text-left outline-offset-0", p.id === chosen && "outline-2 outline-crop")}
            onFocus={() => onChoose(p.id)}
            onPointerDown={(e) => drag(e, p, false)}
            onKeyDown={(e) => {
              const by = STEPS[e.key];
              if (!by) return;
              e.preventDefault();
              onEdit(p.id, (q) => (e.shiftKey ? { ...q, w: Math.min(100 - q.x, q.w + by[0]), h: Math.min(100 - q.y, q.h + by[1]) } : { ...q, x: q.x + by[0], y: q.y + by[1] }));
            }}
          >
            <PartFace part={p} template={template} />
          </button>
          {p.id === chosen && <span className="absolute -right-0 -bottom-0 size-4 cursor-nwse-resize rounded-tl-[6px] bg-crop" aria-hidden onPointerDown={(e) => drag(e, p, true)} />}
        </div>
      ))}
      {/* Where YouTube prints how long the video is. */}
      <span className="pointer-events-none absolute right-[1.2%] bottom-[2%] rounded-[0.6cqw] bg-black/80 px-[0.8cqw] py-[0.3cqw] text-[2.4cqw] leading-none font-medium text-white" aria-hidden>
        12:34
      </span>
    </div>
  );
}
