/**
 * The Brands screen's Video Playbook form (#512): a brand's playbook as typed,
 * and the playbook it saves, checked by the server's own rules
 * (`pickBrandPlaybook`). Lessons are not part of the form: each is kept and
 * removed on its own, or comes with an imported brand file (#522).
 */
import { MIX_SECONDS, narrationSeconds, pickBrandPlaybook, withStarter } from "@/lib/video-playbook";
import { PLAYBOOK_KEYS, type BrandPlaybook, type PlaybookKey } from "@/types/playbook";

export interface PlaybookForm {
  text: Record<PlaybookKey, string>;
  channelName: string;
  channelUrl: string;
  /** Seconds in a five-minute video, as typed; both empty for no preference. */
  dialogueSeconds: string;
  breathingSeconds: string;
}

export function playbookFormOf(stored: Omit<BrandPlaybook, "lessons"> | undefined): PlaybookForm {
  return {
    text: Object.fromEntries(PLAYBOOK_KEYS.map((key) => [key, stored?.[key] ?? ""])) as Record<PlaybookKey, string>,
    channelName: stored?.channelName ?? "",
    channelUrl: stored?.channelUrl ?? "",
    dialogueSeconds: stored?.mix ? String(stored.mix.dialogueSeconds) : "",
    breathingSeconds: stored?.mix ? String(stored.mix.breathingSeconds) : "",
  };
}

/** The form with the starter's words wherever nothing is written yet. */
export function fillWithStarter(form: PlaybookForm): PlaybookForm {
  const typed = Object.fromEntries(PLAYBOOK_KEYS.filter((k) => form.text[k].trim() !== "").map((k) => [k, form.text[k]]));
  const starter = playbookFormOf(withStarter(typed));
  const noMix = form.dialogueSeconds.trim() === "" && form.breathingSeconds.trim() === "";
  return { ...form, text: starter.text, ...(noMix ? { dialogueSeconds: starter.dialogueSeconds, breathingSeconds: starter.breathingSeconds } : {}) };
}

const seconds = (typed: string): number => (/^\d{1,3}$/.test(typed.trim()) ? Number(typed.trim()) : Number.NaN);

/** What the typed mix leaves for narration in five minutes, or null while it is not a mix. */
export function narrationLeft(form: PlaybookForm): number | null {
  const mix = { dialogueSeconds: seconds(form.dialogueSeconds), breathingSeconds: form.breathingSeconds.trim() === "" ? 0 : seconds(form.breathingSeconds) };
  const left = narrationSeconds(mix);
  return Number.isFinite(left) && left >= 0 && left <= MIX_SECONDS ? left : null;
}

/** The playbook to send: undefined when there is none and none is written, or why it cannot be saved. */
export function playbookFromForm(form: PlaybookForm, stored: BrandPlaybook | undefined): { ok: true; playbook: BrandPlaybook | undefined } | { ok: false; error: string } {
  const hasMix = form.dialogueSeconds.trim() !== "" || form.breathingSeconds.trim() !== "";
  const mix = { dialogueSeconds: form.dialogueSeconds.trim() === "" ? 0 : seconds(form.dialogueSeconds), breathingSeconds: form.breathingSeconds.trim() === "" ? 0 : seconds(form.breathingSeconds) };
  const picked = pickBrandPlaybook({ playbook: { ...form.text, channelName: form.channelName, channelUrl: form.channelUrl, ...(hasMix ? { mix } : {}) } });
  if (!picked.ok) return { ok: false, error: picked.error.replace(/^playbook: /, "") };
  const playbook = picked.playbook ?? {};
  return { ok: true, playbook: Object.keys(playbook).length === 0 && stored === undefined ? undefined : playbook };
}
