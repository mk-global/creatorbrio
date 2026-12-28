"use client";

import { withLearned } from "@/lib/video-playbook";
import { CATEGORY_LABELS } from "@/lib/video/studio/motion-library";
import { GRAPHIC_KINDS, type GraphicKind, type PlaybookGraphics } from "@/types/playbook";
import { LearnedGraphics, NONE } from "./LearnedGraphics";
import { useLearned } from "./useLearned";

const label = "mb-1.5 block text-[14px] font-semibold";
const hint = "mt-1.5 text-[13px] text-graphite";

/** The three that are chosen from a list. Without a preference a graphic is as designed, and any energy will do. */
const CHOICES = [
  { key: "energy", label: "Energy", options: [["any", "Any"], ["calm", "Calm"], ["medium", "Medium"], ["high", "High"]] },
  { key: "pace", label: "Pace", options: [["slower", "Slower"], ["as-designed", "As designed"], ["faster", "Faster"]] },
  { key: "size", label: "Size over the film", options: [["smaller", "Smaller"], ["as-designed", "As designed"], ["larger", "Larger"]] },
] as const;

const without = <T extends object>(from: T, key: string): T => Object.fromEntries(Object.entries(from).filter(([k]) => k !== key)) as T;

/**
 * How a brand likes the motion graphics chosen for its videos (#531). Colours
 * and fonts are not asked for: a graphic takes the brand's own. A field the
 * brand says nothing in shows what its videos taught, because that is what its
 * next video starts with; `stored` is what the brand said before this form. A field put back to no preference
 * that neither the brand nor its videos had one in says nothing again, so
 * trying one out does not stop the videos from teaching it.
 */
export function GraphicsFields({ brandId, graphics, stored = {}, onChange }: { brandId: string | null; graphics: PlaybookGraphics; stored?: PlaybookGraphics; onChange: (graphics: PlaybookGraphics) => void }) {
  const learned = useLearned(brandId);
  const taught = withLearned({ graphics }, Array.isArray(learned) ? learned : [])!.graphics!;
  const choose = (key: (typeof CHOICES)[number]["key"], value: string) => {
    const untouched = value === NONE[key] && stored[key] === undefined && Array.isArray(learned) && !learned.some((l) => l.setting === key);
    onChange(untouched ? without(graphics, key) : { ...graphics, [key]: value });
  };
  const allow = (kind: GraphicKind, allowed: boolean) => {
    const untouched = allowed && stored.kinds?.[kind] === undefined && Array.isArray(learned) && !learned.some((l) => l.setting === "kinds" && l.kind === kind);
    const kinds = untouched ? without(graphics.kinds ?? {}, kind) : { ...graphics.kinds, [kind]: allowed ? NONE.kinds : "never" };
    onChange(Object.keys(kinds).length > 0 ? { ...graphics, kinds } : without(graphics, "kinds"));
  };
  return (
    <fieldset className="mt-6 min-w-0" aria-describedby="playbook-graphics-hint">
      <legend className="text-[14px] font-semibold">Motion graphics</legend>
      <p id="playbook-graphics-hint" className="mt-1 text-[13px] text-graphite">
        For the graphics chosen for a video from your library. They already take this brand&apos;s colours and fonts, and what you change on one in a video comes first.
      </p>
      <LearnedGraphics learned={learned} graphics={graphics} stored={stored} onChange={onChange} />
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        {CHOICES.map((choice) => (
          <div key={choice.key}>
            <label htmlFor={`playbook-graphics-${choice.key}`} className={label}>{choice.label}</label>
            <select
              id={`playbook-graphics-${choice.key}`}
              className="field"
              value={taught[choice.key] ?? NONE[choice.key]}
              onChange={(e) => choose(choice.key, e.target.value)}
            >
              {choice.options.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <p className={hint}>Energy guides a choice between two that fit. A graphic that would not fit at another size stays as designed.</p>
      <fieldset className="mt-4 min-w-0" aria-describedby="playbook-graphics-kinds-hint">
        <legend className="text-[14px] font-semibold">Kinds that may be chosen</legend>
        <div className="mt-2 grid grid-cols-2 gap-x-4 text-[14px] sm:grid-cols-3">
          {GRAPHIC_KINDS.map((kind) => (
            <label key={kind} className="flex min-h-9 cursor-pointer items-center gap-2.5">
              <input
                id={`playbook-graphics-kind-${kind}`}
                type="checkbox"
                className="size-4 shrink-0 accent-[var(--color-ink)]"
                checked={taught.kinds?.[kind] !== "never"}
                onChange={(e) => allow(kind, e.target.checked)}
              />
              {CATEGORY_LABELS[kind]}
            </label>
          ))}
        </div>
        <p id="playbook-graphics-kinds-hint" className={hint}>
          A kind you leave out is never chosen. You can still add a graphic of it to a video yourself.
        </p>
      </fieldset>
    </fieldset>
  );
}
