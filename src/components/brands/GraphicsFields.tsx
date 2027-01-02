"use client";

import { CATEGORY_LABELS } from "@/lib/video/studio/motion-library";
import { GRAPHIC_KINDS, type GraphicKind, type PlaybookGraphics } from "@/types/playbook";

const label = "mb-1.5 block text-[14px] font-semibold";
const hint = "mt-1.5 text-[13px] text-graphite";

/** What a brand that says nothing has. */
const NONE = { pace: "as-designed", size: "as-designed", energy: "any" } as const;
/** The three that are chosen from a list. */
const CHOICES = [
  { key: "energy", label: "Energy", options: [["any", "Any"], ["calm", "Calm"], ["medium", "Medium"], ["high", "High"]] },
  { key: "pace", label: "Pace", options: [["slower", "Slower"], ["as-designed", "As designed"], ["faster", "Faster"]] },
  { key: "size", label: "Size over the film", options: [["smaller", "Smaller"], ["as-designed", "As designed"], ["larger", "Larger"]] },
] as const;

const without = <T extends object>(from: T, key: string): T => Object.fromEntries(Object.entries(from).filter(([k]) => k !== key)) as T;

/**
 * How a brand likes the motion graphics in its videos (#531). Colours and
 * fonts are not asked for: a graphic takes the brand's own. A field put back
 * to no preference says nothing again.
 */
export function GraphicsFields({ graphics, onChange }: { graphics: PlaybookGraphics; onChange: (graphics: PlaybookGraphics) => void }) {
  const choose = (key: (typeof CHOICES)[number]["key"], value: string) => onChange(value === NONE[key] ? without(graphics, key) : { ...graphics, [key]: value });
  const allow = (kind: GraphicKind, allowed: boolean) => {
    const kinds = allowed ? without(graphics.kinds ?? {}, kind) : { ...graphics.kinds, [kind]: "never" as const };
    onChange(Object.keys(kinds).length > 0 ? { ...graphics, kinds } : without(graphics, "kinds"));
  };
  return (
    <fieldset className="mt-6 min-w-0" aria-describedby="playbook-graphics-hint">
      <legend className="text-[14px] font-semibold">Motion graphics</legend>
      <p id="playbook-graphics-hint" className="mt-1 text-[13px] text-graphite">
        What Claude should prefer when it chooses graphics for this brand&apos;s videos. They already take its colours and fonts. What must hold in every video belongs in the rules above.
      </p>
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        {CHOICES.map((choice) => (
          <div key={choice.key}>
            <label htmlFor={`playbook-graphics-${choice.key}`} className={label}>{choice.label}</label>
            <select
              id={`playbook-graphics-${choice.key}`}
              className="field"
              value={graphics[choice.key] ?? NONE[choice.key]}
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
      <fieldset className="mt-4 min-w-0" aria-describedby="playbook-graphics-kinds-hint">
        <legend className="text-[14px] font-semibold">Kinds to choose from</legend>
        <div className="mt-2 grid grid-cols-2 gap-x-4 text-[14px] sm:grid-cols-3">
          {GRAPHIC_KINDS.map((kind) => (
            <label key={kind} className="flex min-h-9 cursor-pointer items-center gap-2.5">
              <input
                id={`playbook-graphics-kind-${kind}`}
                type="checkbox"
                className="size-4 shrink-0 accent-[var(--color-ink)]"
                checked={graphics.kinds?.[kind] !== "never"}
                onChange={(e) => allow(kind, e.target.checked)}
              />
              {CATEGORY_LABELS[kind]}
            </label>
          ))}
        </div>
        <p id="playbook-graphics-kinds-hint" className={hint}>
          Claude is told that a kind you leave out is not wanted. You can still add a graphic of it to a video yourself.
        </p>
      </fieldset>
    </fieldset>
  );
}
