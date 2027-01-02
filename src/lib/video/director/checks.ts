/**
 * What is measured of a directed video (#622). A check never changes
 * anything: it says what was found, where, and on what evidence, and whoever
 * made the video decides what to do about it. Only what nobody could want, or
 * what the person said must hold, is a `must`; taste is never measured here.
 */
import { createHash } from "node:crypto";

import { unreadable } from "@/lib/video/autopilot/graphics-rules";
import { loudnessOf, silences } from "@/lib/video/assistant/watch";
import type { MediaRecord } from "@/lib/video/media/registry";
import { blankStretches, gridFor, looksOf, readGrey, type GreyFrame } from "@/lib/video/media/blank-picture";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { compileForExport } from "@/lib/video/production/api/compiled";
import { MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { RenderPlan } from "@/lib/video/render/plan";
import { usageMedia } from "@/lib/video/usage/read";
import { usageReport } from "@/lib/video/usage/report";
import type { UsageReport } from "@/lib/video/usage/types";
import type { Production, Scene, VoiceSettings } from "@/types/production";
import { narrationDigest } from "./critic";
import { clipsOf } from "./describe";
import type { Desk } from "./desk";
import { clock } from "@/lib/claude-session/read";
import { keepsTo, measureInWords, sharesOf } from "./rules";
import { findWords } from "./parts";
import { Narrator, takeOf } from "./voice";
import type { DirectorFinding, DirectorRecord, FindingLevel } from "./types";
import { NARRATION_GENERATOR_ID } from "@/lib/video/production/narration";

/** A join louder or softer than this beside what came before is heard as a mistake, in dB. */
const JUMP_DB = 9;
/** How many findings of one kind are told one by one. */
const EACH_KIND = 12;

class Findings {
  readonly list: DirectorFinding[] = [];
  private readonly counts = new Map<string, number>();
  constructor(private readonly doc: Production) {}

  add(level: FindingLevel, about: string, evidence: string, place: { key?: string; frame?: number; to?: number; part?: string } = {}): void {
    const n = (this.counts.get(about) ?? 0) + 1;
    this.counts.set(about, n);
    // What stands in the way of finishing is always told whole.
    if (n > EACH_KIND && level !== "must") return;
    const seconds = (frame: number) => Math.round((frame / this.doc.format.fps) * 100) / 100;
    const key = [about, place.part ?? "", place.key ?? evidence].join("\n");
    this.list.push({
      id: createHash("sha256").update(key).digest("hex").slice(0, 8),
      level,
      about,
      evidence,
      ...(place.frame !== undefined ? { from: seconds(place.frame) } : {}),
      ...(place.to !== undefined ? { to: seconds(place.to) } : {}),
      ...(place.part !== undefined ? { part: place.part } : {}),
    });
  }

  done(): DirectorFinding[] {
    for (const [about, n] of this.counts) if (n > this.list.filter((x) => x.about === about).length) this.list.push({ id: createHash("sha256").update(`${about} more`).digest("hex").slice(0, 8), level: "note", about, evidence: `${n - this.list.filter((x) => x.about === about).length} more like these` });
    const order = { must: 0, should: 1, note: 2 };
    return this.list.sort((a, b) => order[a.level] - order[b.level] || (a.from ?? -1) - (b.from ?? -1));
  }
}

export interface Checked {
  findings: DirectorFinding[];
  report: UsageReport | null;
  /** Of the finished file; null when this state of the video has not been rendered. */
  file: boolean;
}

/** Everything that can be measured of the video as it is now: on its timeline, and on its file when there is one of exactly this state. */
export async function check(desk: Desk, doc: Production, record: DirectorRecord, file: string | null): Promise<Checked> {
  const f = new Findings(doc);
  const { fps } = doc.format;
  const { compiled, media, narration: takes } = await compileForExport(desk.deps, doc);
  const clips = clipsOf(doc);
  const placeOf = (clipId: string) => {
    const found = clips.find((c) => c.clip.id === clipId)?.clip;
    return found ? { key: clipId, frame: found.start, to: found.start + found.duration, ...(found.sceneId !== undefined ? { part: found.sceneId } : {}) } : { key: clipId };
  };
  if (!compiled.ok) {
    for (const issue of compiled.issues) f.add("must", "It cannot be rendered", issue.message, issue.clipId ? placeOf(issue.clipId) : {});
    return { findings: f.done(), report: null, file: false };
  }
  const { plan } = compiled;
  for (const notice of compiled.notices ?? []) f.add(notice.code === "narration_not_heard" ? "must" : "should", "Something on the timeline is not shown or heard", notice.message, placeOf(notice.clipId));

  // What was asked for.
  const seconds = plan.durationFrames / fps;
  const { length, rules, narrated } = record.brief;
  if (length && (seconds < length.min - 0.5 || seconds > length.max + 0.5)) {
    f.add(length.asked ? "must" : "should", "Length", `it runs ${seconds.toFixed(0)} s; ${length.min} to ${length.max} s was asked for`, { key: "length" });
  }
  const used = await usageMedia(desk.deps.media, plan, doc, media, takes);
  const report = usageReport(plan, used, null);
  const shares = sharesOf(report);
  for (const rule of rules) {
    // What no figure says is for whoever makes the video to answer: it is asked once, and the person reads the answer.
    if (!rule.measure && rule.strength === "must") f.add(record.brief.task === "make" ? "must" : "note", "The creator's rule", `"${rule.text}" cannot be measured: look at the video for it, mend what breaks it, and say with accept_finding how the video keeps to it`, { key: rule.id });
    if (!rule.measure || keepsTo(rule.measure, shares[rule.measure.what])) continue;
    f.add({ must: "must", prefer: "should", idea: "note" }[rule.strength] as FindingLevel, "The creator's rule", `"${rule.text}" (${measureInWords(rule.measure)}): it is ${shares[rule.measure.what].toFixed(0)}%`, { key: rule.id });
  }
  for (const s of report.suggestions) if (s.kind !== "target") f.add(s.kind === "repeat" ? "should" : "note", s.kind === "repeat" ? "Footage shown again" : "A long stretch of the source", `${s.text} ${s.action}`, { key: `${s.kind} ${s.clipId}`, frame: s.frame });
  voices(f, await unrecorded(desk, doc, media, await new Narrator(desk).ownVoice(doc)), narrated);
  quotations(f, doc, await desk.library());
  const narration = narrationDigest(doc);
  if ((doc.script?.sections ?? []).some((s) => s.lines.some((l) => l.speaker === "narrator")) && record.factsChecked !== narration) {
    f.add(record.factsChecked === null ? "must" : "should", "Facts", record.factsChecked === null ? "nobody but you has checked what the narration states; ask_critic about facts does" : "the narration was changed since its facts were checked", { key: "facts" });
  }
  for (const { clip } of clips) {
    if (clip.kind !== "graphics" || clip.capability.id !== "graphics.motion" || clip.provenance.by === "user") continue;
    const lost = unreadable(clip.capability.params as unknown as MotionGraphic, doc.format, clip.duration / fps);
    if (lost) f.add("should", "A graphic is hard to read", lost.why, placeOf(clip.id));
  }
  if (file) await ofTheFile(f, file, plan, doc, desk.signal);
  else f.add("note", "Not rendered yet", "the video as it is now has not been rendered, so nothing of its file was measured", { key: "file" });
  return { findings: f.done(), report, file: file !== null };
}

export interface Unrecorded {
  scene: Scene;
  /** Lines nobody is heard saying. */
  silent: string[];
  /** Lines in another voice than the video's own. */
  draft: string[];
}

/** The parts with narration nobody speaks yet, or only the voice of a draft, line by line. */
export async function unrecorded(desk: Desk, doc: Production, media: ReadonlyMap<string, MediaRecord>, own: VoiceSettings | null): Promise<Unrecorded[]> {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const out: Unrecorded[] = [];
  for (const scene of doc.storyboard?.scenes ?? []) {
    const narrated = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []).filter((l) => l.speaker === "narrator" && l.spoken === undefined);
    if (narrated.length === 0) continue;
    const ids = clipsOf(doc).flatMap(({ track, clip }) => (clip.sceneId === scene.id && clip.kind === "audio" && track.kind === "audio" && track.role === "voice" ? [clip.source.mediaId] : []));
    const takes = await Promise.all(
      [...new Set(ids)].map(async (mediaId) => {
        const origin = media.get(mediaId)?.provenance.origin;
        const made = origin?.kind === "generated" && origin.generator === NARRATION_GENERATOR_ID;
        const take = made ? await takeOf(desk, mediaId) : null;
        const voice = take?.voice;
        const isOwn = !own || (voice ? voice.engine === own.engine && voice.voiceId === own.voiceId && (voice.model ?? null) === (own.model ?? null) : !made || !own.model || origin.model === own.model);
        return { words: take?.words ?? null, isOwn };
      })
    );
    const silent: string[] = [];
    const draft: string[] = [];
    for (const { text } of narrated) {
      // A recording with no words on record, such as the person's own voice, may say any of them.
      const heard = takes.find((t) => t.words !== null && findWords(t.words, text) >= 0) ?? takes.find((t) => t.words === null);
      if (!heard) silent.push(text);
      else if (!heard.isOwn) draft.push(text);
    }
    if (silent.length > 0 || draft.length > 0) out.push({ scene, silent, draft });
  }
  return out;
}

function voices(f: Findings, missing: readonly Unrecorded[], narrated: boolean): void {
  const some = (texts: readonly string[]) => `${texts.slice(0, 3).map((t) => `"${t.slice(0, 80)}"`).join(", ")}${texts.length > 3 ? ` and ${texts.length - 3} more` : ""}`;
  for (const { scene, silent, draft } of missing) {
    if (silent.length > 0) f.add(narrated ? "must" : "should", "Nobody speaks the narration", `in "${scene.title}" nobody is heard saying ${some(silent)}`, { key: "voice", part: scene.id });
    if (draft.length > 0) f.add("must", "Still in the draft voice", `in "${scene.title}" ${some(draft)} ${draft.length === 1 ? "is" : "are"} not in the video's own voice yet; record_final_voice does that`, { key: "draft", part: scene.id });
  }
}

/** Film with the word that begins or ends inside one. */
function quotations(f: Findings, doc: Production, library: Awaited<ReturnType<Desk["library"]>>): void {
  for (const { track, clip } of clipsOf(doc)) {
    if (track.kind !== "video" || track.role !== "a-roll" || clip.kind !== "video" || clip.audio?.gainDb.every((k) => k.value <= -50)) continue;
    const words = library?.analysis(clip.source.mediaId)?.transcript.words.filter((w) => w.kind !== "breath") ?? [];
    for (const [edge, us] of [["begins", clip.source.inUs], ["ends", clip.source.outUs]] as const) {
      // What a transcript says of a word's edges is a few hundredths of a second out.
      const cut = words.find((w) => w.startUs < us - 60_000 && w.endUs > us + 60_000);
      if (cut) f.add("should", "A word of the film is cut", `it ${edge} inside "${cut.text}", said at ${clock(cut.startUs)}-${clock(cut.endUs)}`, { key: `${clip.id} ${edge}`, frame: clip.start, to: clip.start + clip.duration, ...(clip.sceneId !== undefined ? { part: clip.sceneId } : {}) });
    }
  }
}

/** What is seen and heard in the finished file itself. */
async function ofTheFile(f: Findings, file: string, plan: RenderPlan, doc: Production, signal: AbortSignal): Promise<void> {
  const { fps } = doc.format;
  const partAt = (frame: number) => clipsOf(doc).find(({ clip }) => clip.sceneId !== undefined && frame >= clip.start && frame < clip.start + clip.duration)?.clip.sceneId;
  const place = (from: number, to: number) => ({ key: `${Math.round(from / fps)}`, frame: from, to, ...(partAt(from) !== undefined ? { part: partAt(from)! } : {}) });
  const grid = gridFor(plan.canvas);
  const looks: ReturnType<typeof looksOf> = [];
  let some: GreyFrame[] = [];
  const judge = () => {
    looks.push(...looksOf(some, grid));
    some = [];
  };
  const heard = loudnessOf(file, signal);
  await readGrey(file, grid, (cells) => (some.push({ cells }), some.length >= 20 * fps ? judge() : undefined), { most: plan.durationFrames + 2, timeoutMs: 120_000 + (2_000 * plan.durationFrames) / fps, signal });
  if (some.length > 0) judge();
  for (const s of blankStretches(looks, fps)) {
    const [from, to] = [s.blankFrom, s.blankTo];
    f.add("should", "Nothing to see", `${((to - from) / fps).toFixed(1)} s of ${s.level < 60 ? "black" : s.level > 200 ? "white" : "an empty picture"}; leave it only if it is meant`, place(from, to));
  }
  const { db, everyS } = await heard;
  for (const stretch of silences(db)) f.add("should", "Nothing to hear", `total silence at ${stretch}; leave it only if it is meant`, { key: stretch });
  // How loud the narrator and the film that has the word are, stretch against the one before it.
  const level = (from: number, to: number) => {
    const inside = db.slice(Math.ceil(from / fps / everyS), Math.max(Math.ceil(from / fps / everyS) + 1, Math.floor(to / fps / everyS))).filter((v) => v > -50);
    return inside.length > 0 ? 10 * Math.log10(inside.reduce((sum, v) => sum + 10 ** (v / 10), 0) / inside.length) : null;
  };
  const spoken = clipsOf(doc)
    .filter(({ track, clip }) => (track.kind === "audio" && track.role === "voice") || (track.kind === "video" && track.role === "a-roll" && clip.kind === "video" && clip.audio?.gainDb.some((k) => k.value > -50)))
    .map(({ track, clip }) => ({ film: track.kind === "video", from: clip.start, to: clip.start + clip.duration, db: level(clip.start, clip.start + clip.duration) }))
    .sort((a, b) => a.from - b.from);
  for (let i = 1; i < spoken.length; i++) {
    const [a, b] = [spoken[i - 1], spoken[i]];
    if (a.film === b.film || a.db === null || b.db === null || Math.abs(a.db - b.db) < JUMP_DB) continue;
    f.add("should", "A jump in loudness", `${b.film ? "the film" : "the narrator"} is ${Math.abs(b.db - a.db).toFixed(0)} dB ${b.db > a.db ? "louder" : "softer"} than ${a.film ? "the film" : "the narrator"} just before`, place(b.from, b.to));
  }
}

/** What was found, as an answer to it remembers it. */
export const foundIn = (x: DirectorFinding): string => `${x.about}: ${x.evidence}`.slice(0, 600);
/** The reason a finding was kept with; null when it was not, or when what is found now is something else. */
export const answerTo = (x: DirectorFinding, accepted: DirectorRecord["accepted"]): string | null => accepted.find((a) => a.id === x.id && a.about === foundIn(x))?.reason ?? null;

/** Findings as Claude reads them. */
export function findingsInWords(list: readonly DirectorFinding[], accepted: DirectorRecord["accepted"]): string {
  if (list.length === 0) return "Nothing was found.";
  return list
    .map((x) => `- [${x.id}] ${x.level.toUpperCase()} ${x.about}${x.from === undefined ? "" : ` at ${clock(x.from * MICROSECONDS_PER_SECOND)}${x.to === undefined ? "" : `-${clock(x.to * MICROSECONDS_PER_SECOND)}`}`}${x.part ? ` in ${x.part}` : ""}: ${x.evidence}${answerTo(x, accepted) === null ? "" : ` (you kept it: ${answerTo(x, accepted)})`}`)
    .join("\n");
}

/** What still stands in the way of calling the video finished. */
export const unanswered = (list: readonly DirectorFinding[], accepted: DirectorRecord["accepted"]): DirectorFinding[] => list.filter((x) => x.level === "must" && answerTo(x, accepted) === null);
