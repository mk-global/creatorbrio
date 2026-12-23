import { fillMixWithStarter, narrationLeft, noPictures, picturesTotal, type MixForm } from "@/lib/playbook-form";
import { PICTURE_LABELS } from "@/lib/video-playbook";
import { cn } from "@/lib/utils";
import { PICTURE_KEYS } from "@/types/playbook";

const hint = "mt-1.5 text-[13px] text-graphite";

/** What the picture shares still need, or that they are right, in words. */
function pictureStatus(form: MixForm): { text: string; wrong: boolean } {
  const total = picturesTotal(form);
  if (total === null) return { text: "Each share is a whole number from 0 to 100", wrong: true };
  if (total === 100) return { text: "100% in all", wrong: false };
  return total < 100 ? { text: `${total}% so far, ${100 - total}% left`, wrong: false } : { text: `${total}% in all, ${total - 100}% over`, wrong: true };
}

/**
 * The numbers of a mix (#512, #514): seconds of dialogue and breathing room in
 * a five-minute video, and how its pictures are shared. Used for a brand's
 * playbook and, `narrow`, for one video in the production panel.
 */
export function MixFields<T extends MixForm>({ id, form, onChange, narrow = false }: { id: string; form: T; onChange: (form: T) => void; narrow?: boolean }) {
  const left = narrationLeft(form);
  const empty = noPictures(form);
  const status = pictureStatus(form);
  return (
    <>
      <p className="text-[14px] font-semibold">In a five-minute video</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[14px]">
        <label className="flex items-center gap-2">
          <input id={`${id}-dialogue-seconds`} aria-label="Seconds of original dialogue in a five-minute video" className="field num w-[72px]" inputMode="numeric" maxLength={3} autoComplete="off" value={form.dialogueSeconds} onChange={(e) => onChange({ ...form, dialogueSeconds: e.target.value })} />
          seconds of dialogue
        </label>
        <label className="flex items-center gap-2">
          <input id={`${id}-breathing-seconds`} aria-label="Seconds of breathing room in a five-minute video" className="field num w-[72px]" inputMode="numeric" maxLength={3} autoComplete="off" value={form.breathingSeconds} onChange={(e) => onChange({ ...form, breathingSeconds: e.target.value })} />
          of breathing room
        </label>
        {left !== null && <span className="num text-graphite">{left} of narration</span>}
      </div>
      <p className={hint}>A preference, scaled to each video&apos;s length. A line is never cut off to meet it.{narrow ? "" : " Leave both empty for none."}</p>
      <fieldset className="mt-4 min-w-0" aria-describedby={`${id}-pictures-hint`}>
        <legend className="text-[14px] font-semibold">What is on screen</legend>
        <div className={cn("mt-2 grid gap-2 text-[14px]", !narrow && "sm:grid-cols-2 sm:gap-x-8")}>
          {PICTURE_KEYS.map((key) => (
            <label key={key} className="flex items-center justify-between gap-3">
              <span className="min-w-0">{PICTURE_LABELS[key]}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                <input id={`${id}-pictures-${key}`} aria-label={`${PICTURE_LABELS[key]}, percent of the video`} className="field num w-[64px]" inputMode="numeric" maxLength={3} autoComplete="off" value={form.pictures[key]} onChange={(e) => onChange({ ...form, pictures: { ...form.pictures, [key]: e.target.value } })} />%
              </span>
            </label>
          ))}
        </div>
        {empty ? (
          <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => {
              onChange(fillMixWithStarter(form));
              requestAnimationFrame(() => document.getElementById(`${id}-pictures-${PICTURE_KEYS[0]}`)?.focus());
            }}>
            Use the starting values
          </button>
        ) : (
          <p aria-live="polite" className={cn("num mt-2 text-[13px] font-semibold", status.wrong ? "text-alert" : "text-graphite")}>
            {status.text}
          </p>
        )}
        <p id={`${id}-pictures-hint`} className={hint}>
          Starting preferences, not quotas. The story comes first, and nothing is added or cut short to reach a share. The five make 100%; leave them all empty for no preference.
        </p>
      </fieldset>
    </>
  );
}
