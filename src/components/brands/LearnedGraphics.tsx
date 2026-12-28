import { saidOf } from "@/lib/video-playbook";
import { CATEGORY_LABELS } from "@/lib/video/studio/motion-library";
import { GRAPHIC_KINDS, type LearnedPreference, type PlaybookGraphics } from "@/types/playbook";
import type { LearnedRead } from "./useLearned";

const WAYS = { slower: "slowed them down", faster: "sped them up", "as-designed": "", smaller: "made them smaller", larger: "made them larger" } as const;

/** One preference as a sentence that names the videos it comes from. */
function said(l: LearnedPreference): string {
  const [newer, older] = l.from.map((name) => `“${name}”`);
  const both = `in ${newer} and ${older}`;
  if (l.setting === "pace") return `New videos start with ${l.value} graphics, because you ${WAYS[l.value]} ${both}.`;
  if (l.setting === "size") return `New videos start with ${l.value} graphics over the film, because you ${WAYS[l.value]} ${both}.`;
  if (l.setting === "kinds") return `Graphics of the kind ${CATEGORY_LABELS[l.kind]} are no longer chosen, because you deleted every one ${both}.`;
  return `The last two videos you studied for graphics, ${newer} and ${older}, both gave graphics of ${l.value} energy. Prefer that for this brand?`;
}

const setTo = (graphics: PlaybookGraphics, l: LearnedPreference, value: string): PlaybookGraphics =>
  l.setting === "kinds" ? { ...graphics, kinds: { ...graphics.kinds, [l.kind]: value } } : { ...graphics, [l.setting]: value };
/** What a brand says to have none of it, which nothing learned comes before. */
export const NONE = { pace: "as-designed", size: "as-designed", kinds: "allowed", energy: "any" } as const;
const fieldOf = (l: LearnedPreference): string => `playbook-graphics-${l.setting === "kinds" ? `kind-${l.kind}` : l.setting}`;

/** How the brand's videos can still teach it something, which is only what it does not say itself. */
function howItLearns({ pace, size, kinds = {} }: PlaybookGraphics): string {
  const changes = [...(pace ? [] : ["pace"]), ...(size ? [] : ["size"])].join(" or ");
  const own = pace !== undefined || size !== undefined || Object.keys(kinds).length > 0;
  const ways = [
    ...(changes ? [`change the ${changes} of the graphics chosen for two videos the same way`] : []),
    ...(GRAPHIC_KINDS.some((kind) => kinds[kind] === undefined) ? [`delete every one of a kind ${changes ? "in both" : "chosen for two videos"}`] : []),
  ].join(", or ");
  return [ways && `When you ${ways}, new videos start that way.`, own && "What you set here comes first, so your videos no longer change that."].filter(Boolean).join(" ");
}

interface Props {
  graphics: PlaybookGraphics;
  onChange: (graphics: PlaybookGraphics) => void;
}

/**
 * What the brand's videos taught about its motion graphics (#531), to keep,
 * change or remove. It is in use without being kept; each choice only fills
 * the form, and the brand's ordinary save stores it. What the brand already
 * said itself comes first, so nothing is told of that. An energy is asked
 * apart: it comes from the videos the person studied, for any brand, and is
 * not in use until they say so.
 */
export function LearnedGraphics({ learned, graphics, stored, onChange }: Props & { learned: LearnedRead; stored: PlaybookGraphics }) {
  if (learned === null) return <p className="mt-3 text-[13px] text-graphite">Reading what your videos teach…</p>;
  if (learned === "unread") return <p className="mt-3 text-[13px] text-graphite">What your videos teach about this could not be read now.</p>;
  const open = learned.filter((l) => saidOf(stored, l) === undefined);
  const [inUse, offered] = [open.filter((l) => l.setting !== "energy"), open.filter((l) => l.setting === "energy")];
  return (
    <>
      {inUse.length > 0 ? (
        <div className="mt-4 mb-5">
          <p className="text-[14px] font-semibold" id="playbook-graphics-learned">Learned from your videos</p>
          <ul className="mt-2 divide-y divide-rule border-y border-rule" aria-labelledby="playbook-graphics-learned">
            {inUse.map((l) => (
              <Preference key={fieldOf(l)} learned={l} graphics={graphics} onChange={onChange} />
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-graphite">{howItLearns(graphics)}</p>
      )}
      {offered.length > 0 && (
        <ul className="mt-4 mb-5 border-y border-rule" aria-label="From the videos you studied">
          {offered.map((l) => (
            <Preference key={fieldOf(l)} learned={l} graphics={graphics} onChange={onChange} />
          ))}
        </ul>
      )}
    </>
  );
}

function Preference({ learned: l, graphics, onChange }: Props & { learned: LearnedPreference }) {
  const field = fieldOf(l);
  const now = saidOf(graphics, l);
  const choose = (value: string) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const row = e.currentTarget.closest("li");
    onChange(setTo(graphics, l, value));
    // The buttons go, so the keyboard stays with what they were about, which then says what became of it.
    requestAnimationFrame(() => row?.focus());
  };
  const became = l.setting === "energy" ? (now === l.value ? "Preferred" : now === NONE.energy ? "Not asked again" : "Changed") : now === l.value ? "Kept" : now === NONE[l.setting] ? "Removed" : "Changed";
  return (
    <li tabIndex={-1} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
      <p id={`${field}-learned`} className="min-w-0 flex-1 basis-[300px] text-[14px] break-words">{said(l)}</p>
      {now !== undefined ? (
        <p className="text-[13px] text-graphite">{became} when you save the brand.</p>
      ) : l.setting === "energy" ? (
        <div className="flex gap-1.5">
          <button type="button" className="btn btn-quiet btn-sm" aria-describedby={`${field}-learned`} onClick={choose(l.value)}>Prefer it</button>
          <button type="button" className="btn btn-ghost btn-sm" aria-describedby={`${field}-learned`} onClick={choose(NONE.energy)}>No</button>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <button type="button" className="btn btn-quiet btn-sm" aria-describedby={`${field}-learned`} onClick={choose(l.value)}>Keep</button>
          <button type="button" className="btn btn-ghost btn-sm" aria-describedby={`${field}-learned`} onClick={() => changeIn(field)}>Change</button>
          <button type="button" className="btn btn-ghost btn-sm" aria-describedby={`${field}-learned`} onClick={choose(NONE[l.setting])}>Remove</button>
        </div>
      )}
    </li>
  );
}

/** Goes to the field a preference is set in, showing that it is there also after a press of the mouse. */
function changeIn(id: string): void {
  const field = document.getElementById(id);
  field?.focus({ focusVisible: true } as FocusOptions);
  field?.scrollIntoView({ block: "nearest" });
}
