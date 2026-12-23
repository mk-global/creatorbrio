/**
 * What a video is made of (#514): its length, how its sound and its picture
 * are shared, the passages it takes from the film, a few suggestions with a
 * place to go to, and, apart from the numbers, the rights its collections
 * record. It describes; it never says whether a video may be published.
 */
import { Button } from "@/components/ui/button";
import { PICTURE_LABELS } from "@/lib/video-playbook";
import { runningTime } from "@/lib/video/studio/media-labels";
import { frameTime } from "@/lib/video/studio/story";
import type { UsageView } from "@/lib/video/studio/types";
import type { Excerpts, PictureUseKey, SoundKey, UsageNoteKind, UsageReport } from "@/lib/video/usage/types";
import { UsageShares, type ShareRow } from "./UsageShares";

/** The timeline's own colours: film blue, stills pink, sound green, cards violet. */
const SOUND: ReadonlyArray<{ key: SoundKey; label: string; tone: string }> = [
  { key: "narrator", label: "Narrator", tone: "bg-emerald-300" },
  { key: "dialogue", label: "The film's own words", tone: "bg-sky-500" },
  { key: "otherSource", label: "Other sound from the film", tone: "bg-sky-200" },
  { key: "otherSound", label: "Music, effects and your own sound", tone: "bg-amber-300" },
  { key: "none", label: "No speech or other sound", tone: "bg-zinc-300" },
];
const PICTURE: ReadonlyArray<{ key: PictureUseKey; label: string; tone: string }> = [
  { key: "dialogue", label: PICTURE_LABELS.dialogue, tone: "bg-sky-500" },
  { key: "moving", label: "The film, moving without its words", tone: "bg-sky-200" },
  { key: "stills", label: PICTURE_LABELS.stills, tone: "bg-pink-300" },
  { key: "graphics", label: PICTURE_LABELS.graphics, tone: "bg-violet-300" },
  { key: "other", label: PICTURE_LABELS.other, tone: "bg-emerald-300" },
  { key: "unknown", label: "Pictures of unknown origin", tone: "bg-amber-300" },
  { key: "black", label: "Black", tone: "bg-zinc-900" },
];

const NOTES: Record<UsageNoteKind, (names: string) => string> = {
  no_transcript: (names) => `There is no transcript of ${names}, so any words there are counted as other sound from the film.`,
  subtitle_times: (names) => `The words of ${names} are timed from subtitles, which show a line a little longer than it is said.`,
  own_sound: (names) => `Words are not looked for in ${names}, so anything said there counts as without speech.`,
  see_through: (names) => `${names} may be partly transparent, so the film under it is still counted.`,
  unknown_origin: (names) => `Nothing recorded says where ${names} came from.`,
};

interface Props {
  view: UsageView & { usage: { ok: true } };
  /** Shows a frame in the player, with its clip selected when there is one. */
  onGo(frame: number, clipId: string | null): void;
}

export function UsageReportView({ view, onGo }: Props) {
  const { report, rights } = view.usage;
  const { fps, durationFrames: total, targets } = report;
  const sound: ShareRow[] = SOUND.map((r) => ({ ...r, measure: report.sound[r.key], ...(targets && (r.key === "narrator" || r.key === "dialogue") ? { aim: targets.sound[r.key] } : {}) }));
  sound.push({ key: "withoutSpeech", label: "Without speech, in all", measure: report.withoutSpeech, ...(targets ? { aim: targets.sound.withoutSpeech } : {}) });
  const picture: ShareRow[] = PICTURE.filter((r) => (r.key !== "unknown" && r.key !== "black") || report.picture[r.key].frames > 0).map((r) => {
    const aim = r.key === "unknown" || r.key === "black" ? undefined : targets?.pictures?.[r.key];
    return { ...r, measure: report.picture[r.key], ...(aim === undefined ? {} : { aim }) };
  });
  picture.push({ key: "source", label: "From the film, in all", measure: report.sourcePicture });
  const estimated = [...sound, ...picture].some((r) => r.measure.basis === "estimated" && r.measure.frames > 0);

  return (
    <>
      <p className="mt-1 text-xs text-muted-foreground">
        <span className="tabular-nums text-foreground">{runningTime((total / fps) * 1_000_000)}</span> long, measured on revision {view.revision}.{targets && " Aim is what this video's playbook prefers."}
      </p>
      <UsageShares title="Sound" rows={sound} total={total} fps={fps} />
      {report.overlapFrames > 0 && <p className="mt-1.5 text-[11px] text-muted-foreground">The narrator speaks over the film&rsquo;s own words for {Math.max(1, Math.round(report.overlapFrames / fps))} s, counted as the narrator.</p>}
      <UsageShares title="Picture" rows={picture} total={total} fps={fps} />

      {(report.excerpts.count > 0 || report.quotes.count > 0) && (
        <ul className="mt-4 space-y-1.5 text-xs">
          <ExcerptLine one="passage of film on screen" many="passages of film on screen" excerpts={report.excerpts} fps={fps} onGo={onGo} />
          <ExcerptLine one="quotation from the film" many="quotations from the film" excerpts={report.quotes} fps={fps} onGo={onGo} />
        </ul>
      )}

      {report.suggestions.length > 0 && (
        <>
          <h4 className="mt-4 text-xs font-medium">Worth a look</h4>
          <ul className="mt-1.5 space-y-2">
            {report.suggestions.map((s, i) => (
              <li key={i} className="flex flex-wrap items-start justify-end gap-2 rounded-lg border border-border px-3 py-2 text-xs">
                <span className="min-w-0 flex-[1_1_12rem]">
                  {s.text} <span className="text-muted-foreground">{s.action}</span>
                </span>
                <GoTo frame={s.frame} clipId={s.clipId} fps={fps} onGo={onGo} />
              </li>
            ))}
          </ul>
        </>
      )}

      {(estimated || report.notes.length > 0) && (
        <ul className="mt-3 space-y-1 text-[11px] text-muted-foreground">
          {estimated && <li>A time that says &ldquo;about&rdquo; is an estimate.</li>}
          {report.notes.map((n) => (
            <li key={n.kind}>{NOTES[n.kind](named(n.labels))}</li>
          ))}
        </ul>
      )}

      <Rights rights={rights} />
      <p className="mt-3 text-[11px] text-muted-foreground">These are measurements and creative preferences, not a legal check, and they never stop an export.</p>
    </>
  );
}

const named = (labels: readonly string[]) => (labels.length > 3 ? `${labels.slice(0, 2).join(", ")} and ${labels.length - 2} more` : labels.join(", "));

function ExcerptLine({ one, many, excerpts, fps, onGo }: { one: string; many: string; excerpts: Excerpts; fps: UsageReport["fps"]; onGo: Props["onGo"] }) {
  const { count, distinctUs, longest } = excerpts;
  if (!longest) return null;
  const different = distinctUs < 1_000_000 ? "under 1 s" : `${Math.round(distinctUs / 1_000_000)} s`;
  return (
    <li className="flex flex-wrap items-start justify-end gap-2">
      <span className="min-w-0 flex-[1_1_12rem]">
        {count} {count === 1 ? one : many}, from {different} of different footage.{" "}
        <span className="text-muted-foreground">
          {count === 1 ? "It" : "The longest"} runs {secondsOfPassage(longest, fps)}, from {frameTime(longest.startFrame, fps)} to {frameTime(longest.endFrame, fps)}.
        </span>
      </span>
      <GoTo frame={longest.startFrame} clipId={longest.clipId} fps={fps} onGo={onGo} />
    </li>
  );
}

const secondsOfPassage = (p: { startFrame: number; endFrame: number }, fps: number) => `${Math.max(1, Math.round((p.endFrame - p.startFrame) / fps))} s`;

function GoTo({ frame, clipId, fps, onGo }: { frame: number; clipId: string | null; fps: number; onGo: Props["onGo"] }) {
  return (
    <Button type="button" variant="outline" size="sm" className="h-6 shrink-0 px-2 text-[11px] tabular-nums" onClick={() => onGo(frame, clipId)}>
      Go to {frameTime(frame, fps)}
    </Button>
  );
}

function Rights({ rights }: { rights: Props["view"]["usage"]["rights"] }) {
  return (
    <section aria-label="Rights recorded" className="mt-4 border-t border-border pt-3 text-xs">
      <h4 className="font-medium">Rights recorded</h4>
      {!rights.ok ? (
        <p className="mt-1 text-destructive">The rights of this footage could not be read, so it cannot be exported with its credits.</p>
      ) : rights.collections.length === 0 ? (
        <p className="mt-1 text-muted-foreground">None of its media is in a collection, so no collection rights apply to it.</p>
      ) : (
        <>
          {rights.internalOnly && <p className="mt-1">Internal only: not for publishing.</p>}
          <ul className="mt-1 space-y-2">
            {rights.collections.map((c) => (
              <li key={c.id} className="break-words text-muted-foreground">
                <span className="text-foreground">{c.title}</span>: {c.basis === "open-licence" ? `open licence, ${c.licence}` : "used under a copyright exception"}
                {c.use === "internal-only" && ", internal only"}
                {c.credits.map((credit, i) => (
                  <span key={i} className="block text-[11px]">
                    {credit}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
