/**
 * The Brands screen's Video Playbook form (#512): a brand's playbook as typed,
 * and the playbook it saves, checked by the server's own rules
 * (`pickBrandPlaybook`). Its mix is a form of its own, which the creative
 * direction screen also uses to change one video's balance (#514). Lessons are
 * not part of the form: each is kept and removed on its own, or comes with an
 * imported brand file (#522).
 */
import { mixProblem, narrationSeconds, pickBrandPlaybook, STARTER_PLAYBOOK, withStarter, MIX_SECONDS } from "@/lib/video-playbook";
import { rulesFormOf, rulesFromForm, type RuleForm } from "@/lib/rules-form";
import { PICTURE_KEYS, PLAYBOOK_KEYS, type BrandPlaybook, type PictureKey, type PlaybookGraphics, type PlaybookKey, type PlaybookMix, type PlaybookMusic } from "@/types/playbook";

/** A mix as typed; everything empty for no preference. */
export interface MixForm {
  /** Seconds in a five-minute video. */
  dialogueSeconds: string;
  breathingSeconds: string;
  /** Percents of a video's length (#514). */
  pictures: Record<PictureKey, string>;
}

export interface PlaybookForm extends MixForm {
  text: Record<PlaybookKey, string>;
  channelName: string;
  channelUrl: string;
  /** The music its videos have (#559), or null for none. */
  music: PlaybookMusic | null;
  /** How its motion graphics are (#531); only what is set. */
  graphics: PlaybookGraphics;
  /** What its videos must do, should do and could do (#622). */
  rules: RuleForm[];
}

export function mixFormOf(mix: PlaybookMix | undefined): MixForm {
  return {
    dialogueSeconds: mix ? String(mix.dialogueSeconds) : "",
    breathingSeconds: mix ? String(mix.breathingSeconds) : "",
    pictures: Object.fromEntries(PICTURE_KEYS.map((key) => [key, mix?.pictures ? String(mix.pictures[key]) : ""])) as Record<PictureKey, string>,
  };
}

export function playbookFormOf(stored: Omit<BrandPlaybook, "lessons"> | undefined): PlaybookForm {
  return {
    text: Object.fromEntries(PLAYBOOK_KEYS.map((key) => [key, stored?.[key] ?? ""])) as Record<PlaybookKey, string>,
    channelName: stored?.channelName ?? "",
    channelUrl: stored?.channelUrl ?? "",
    music: stored?.music ?? null,
    graphics: stored?.graphics ?? {},
    rules: rulesFormOf(stored?.rules),
    ...mixFormOf(stored?.mix),
  };
}

const blank = (typed: string): boolean => typed.trim() === "";
const noSeconds = (form: MixForm): boolean => blank(form.dialogueSeconds) && blank(form.breathingSeconds);
export const noPictures = (form: MixForm): boolean => PICTURE_KEYS.every((key) => blank(form.pictures[key]));

/** The mix with the starter's seconds and picture shares where there are none: nothing typed is replaced. */
export function fillMixWithStarter<T extends MixForm>(form: T): T {
  const starter = mixFormOf(STARTER_PLAYBOOK.mix);
  return {
    ...form,
    ...(noSeconds(form) ? { dialogueSeconds: starter.dialogueSeconds, breathingSeconds: starter.breathingSeconds } : {}),
    ...(noPictures(form) ? { pictures: starter.pictures } : {}),
  };
}

/** The form with the starter's words wherever nothing is written yet. */
export function fillWithStarter(form: PlaybookForm): PlaybookForm {
  const typed = Object.fromEntries(PLAYBOOK_KEYS.filter((k) => !blank(form.text[k])).map((k) => [k, form.text[k]]));
  return { ...fillMixWithStarter(form), text: playbookFormOf(withStarter(typed)).text };
}

/** A whole number as typed, an empty field counting as none of it. */
const whole = (typed: string): number => (blank(typed) ? 0 : /^\d{1,3}$/.test(typed.trim()) ? Number(typed.trim()) : Number.NaN);

/** What the typed mix leaves for narration in five minutes, or null while it is not a mix. */
export function narrationLeft(form: MixForm): number | null {
  if (blank(form.dialogueSeconds)) return null;
  const left = narrationSeconds({ dialogueSeconds: whole(form.dialogueSeconds), breathingSeconds: whole(form.breathingSeconds) });
  return Number.isFinite(left) && left >= 0 && left <= MIX_SECONDS ? left : null;
}

/** What the typed picture shares come to, or null while one of them is not a whole percent. */
export function picturesTotal(form: MixForm): number | null {
  const shares = PICTURE_KEYS.map((key) => whole(form.pictures[key]));
  return shares.every((n) => n <= 100) ? shares.reduce((sum, n) => sum + n, 0) : null;
}

/** The typed mix, undefined when nothing is typed, or why it is not one. */
export function mixFromForm(form: MixForm): { ok: true; mix: PlaybookMix | undefined } | { ok: false; error: string } {
  if (noSeconds(form) && noPictures(form)) return { ok: true, mix: undefined };
  // Empty seconds beside picture shares would be stored as a wish for no dialogue at all, which nobody typed.
  if (noSeconds(form)) return { ok: false, error: "fill in the seconds of dialogue and breathing room too, or leave the picture shares empty" };
  const mix: PlaybookMix = {
    dialogueSeconds: whole(form.dialogueSeconds),
    breathingSeconds: whole(form.breathingSeconds),
    ...(noPictures(form) ? {} : { pictures: Object.fromEntries(PICTURE_KEYS.map((key) => [key, whole(form.pictures[key])])) as Record<PictureKey, number> }),
  };
  if (mix.pictures && picturesTotal(form) === null) return { ok: false, error: "each picture share is a whole percent from 0 to 100" };
  const problem = mixProblem(mix);
  return problem ? { ok: false, error: problem } : { ok: true, mix };
}

/** The playbook to send: undefined when there is none and none is written, or why it cannot be saved. */
export function playbookFromForm(form: PlaybookForm, stored: BrandPlaybook | undefined): { ok: true; playbook: BrandPlaybook | undefined } | { ok: false; error: string } {
  const mix = mixFromForm(form);
  if (!mix.ok) return mix;
  const rules = rulesFromForm(form.rules);
  if (!rules.ok) return rules;
  const picked = pickBrandPlaybook({ playbook: { ...form.text, channelName: form.channelName, channelUrl: form.channelUrl, ...(mix.mix ? { mix: mix.mix } : {}), ...(form.music ? { music: form.music } : {}), ...(Object.keys(form.graphics).length > 0 ? { graphics: form.graphics } : {}), ...(rules.rules.length > 0 ? { rules: rules.rules } : {}) } });
  if (!picked.ok) return { ok: false, error: picked.error.replace(/^playbook: /, "") };
  const playbook = picked.playbook ?? {};
  return { ok: true, playbook: Object.keys(playbook).length === 0 && stored === undefined ? undefined : playbook };
}
