"use client";

import { useState } from "react";
import { X } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { fillWithStarter, narrationLeft, type PlaybookForm } from "@/lib/playbook-form";
import { maxOf, PLAYBOOK_GROUPS, PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { PLAYBOOK_KEYS, type LessonNote, type PlaybookLesson } from "@/types/playbook";

const label = "mb-1.5 block text-[14px] font-semibold";
const hint = "mt-1.5 text-[13px] text-graphite";

/**
 * The brand's Video Playbook (#512): how its videos tell a story, in the
 * creator's words. Every part is optional. A video takes a copy when it is
 * made, so editing this changes the next video and none already made.
 */
export function PlaybookFields({ brandId, form, onChange, lessons, onRemoveImported }: { brandId: string | null; form: PlaybookForm; onChange: (form: PlaybookForm) => void; lessons: readonly LessonNote[]; onRemoveImported?: (lesson: LessonNote) => void }) {
  const left = narrationLeft(form);
  const gaps = PLAYBOOK_KEYS.some((k) => k !== "examples" && k !== "captions" && form.text[k].trim() === "");
  return (
    <div className="mt-4 max-w-[720px] space-y-7">
      {gaps && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => onChange(fillWithStarter(form))}>
            Fill the gaps with the commentary starter
          </button>
          <span className="text-[13px] text-graphite">Nothing you wrote is replaced.</span>
        </div>
      )}
      {PLAYBOOK_GROUPS.map((group) => (
        <fieldset key={group.id}>
          <legend className="text-[15px] font-semibold">{group.title}</legend>
          {group.id === "channel" && (
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="playbook-channel" className={label}>Channel name</label>
                <input id="playbook-channel" className="field" value={form.channelName} maxLength={PLAYBOOK_LIMITS.channelName} autoComplete="off" onChange={(e) => onChange({ ...form, channelName: e.target.value })} />
              </div>
              <div>
                <label htmlFor="playbook-url" className={label}>Channel link</label>
                <input id="playbook-url" type="url" className="field" value={form.channelUrl} maxLength={PLAYBOOK_LIMITS.channelUrl} autoComplete="off" placeholder="https://" aria-describedby="playbook-url-hint" onChange={(e) => onChange({ ...form, channelUrl: e.target.value })} />
                <p id="playbook-url-hint" className={hint}>For your reference. CreatorBrio never opens it or signs in.</p>
              </div>
            </div>
          )}
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {group.fields.map((f, i) => (
              // A part left alone on its row takes the whole row, so no text is cut off beside an empty half.
              <div key={f.key} className={group.id === "learned" || (i % 2 === 0 && i === group.fields.length - 1) ? "sm:col-span-2" : undefined}>
                <label htmlFor={`playbook-${f.key}`} className={label}>{f.label}</label>
                <textarea id={`playbook-${f.key}`} className="field min-h-[104px] resize-y" rows={4} value={form.text[f.key]} maxLength={maxOf(f.key)} aria-describedby={`playbook-${f.key}-hint`} onChange={(e) => onChange({ ...form, text: { ...form.text, [f.key]: e.target.value } })} />
                <p id={`playbook-${f.key}-hint`} className={hint}>{f.hint}</p>
              </div>
            ))}
          </div>
          {group.id === "edit" && (
            <div className="mt-4">
              <p className="text-[14px] font-semibold">In a five-minute video</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[14px]">
                <label className="flex items-center gap-2">
                  <input aria-label="Seconds of original dialogue in a five-minute video" className="field num w-[72px]" inputMode="numeric" maxLength={3} value={form.dialogueSeconds} onChange={(e) => onChange({ ...form, dialogueSeconds: e.target.value })} />
                  seconds of dialogue
                </label>
                <label className="flex items-center gap-2">
                  <input aria-label="Seconds of breathing room in a five-minute video" className="field num w-[72px]" inputMode="numeric" maxLength={3} value={form.breathingSeconds} onChange={(e) => onChange({ ...form, breathingSeconds: e.target.value })} />
                  of breathing room
                </label>
                {left !== null && <span className="num text-graphite">{left} of narration</span>}
              </div>
              <p className={hint}>A preference, scaled to each video&apos;s length. A line is never cut off to meet it. Leave both empty for none.</p>
            </div>
          )}
          {group.id === "learned" && (onRemoveImported ? <LessonList lessons={lessons} onRemove={onRemoveImported} /> : brandId && <Lessons brandId={brandId} lessons={lessons as readonly PlaybookLesson[]} />)}
        </fieldset>
      ))}
    </div>
  );
}

/** What the creator kept from earlier videos. Removing one takes effect at once, for the next video. */
function Lessons({ brandId, lessons }: { brandId: string; lessons: readonly PlaybookLesson[] }) {
  const { reload, toast } = useApp();
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = async (id: string) => {
    setRemoving(id);
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brandId)}/lessons/${encodeURIComponent(id)}`, { method: "DELETE" });
      // One already gone is what was asked for.
      if (!res.ok && res.status !== 404) throw new Error();
      await reload();
    } catch {
      toast("The lesson could not be removed.", { tone: "alert" });
    }
    setRemoving(null);
  };
  return <LessonList lessons={lessons} busy={removing !== null} onRemove={(lesson) => void remove(lesson.id)} />;
}

/** The lessons themselves. Those of an imported file (#522) are not stored yet, so removing one only changes the form. */
function LessonList<T extends LessonNote>({ lessons, busy = false, onRemove }: { lessons: readonly T[]; busy?: boolean; onRemove: (lesson: T) => void }) {
  return (
    <div className="mt-4">
      <p className="text-[14px] font-semibold">Lessons from your videos</p>
      {lessons.length === 0 ? (
        <p className={hint}>None yet. Keep one from a video&apos;s Story tab in Video Studio.</p>
      ) : (
        <ul className="mt-2 divide-y divide-rule border-y border-rule">
          {lessons.map((l, i) => (
            <li key={i} className="flex items-start gap-3 py-2.5">
              <div className="min-w-0 flex-1 text-[14px]">
                <p className="break-words">{l.text}</p>
                {l.example && <p className="mt-1 break-words text-graphite">&ldquo;{l.example}&rdquo;</p>}
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} aria-label={`Remove the lesson: ${l.text.slice(0, 60)}`} onClick={() => onRemove(l)}>
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
