/**
 * Whose turn each word of a film is said in (#602), for its captions: two
 * people are never read in one. The library's watched moments say who speaks;
 * where nobody is sure of it, every sentence of the transcript is a turn of
 * its own, which joins nothing rather than the wrong two. A word is told by which
 * it is before when it is said: the film's own subtitles may have moved it a
 * little out of the times its speaker was given. Pure.
 */
import { isTitle } from "@/lib/video/production/spoken-phrases";
import type { TakeWord } from "@/lib/video/production/narration";
import type { MediaAnalysis } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";

export function withTurns(words: readonly TakeWord[], analysis: Pick<MediaAnalysis, "transcript"> & Partial<Pick<MediaAnalysis, "analysers">>, watched: (Pick<MediaUnderstanding, "moments"> & Partial<Pick<MediaUnderstanding, "transcript">>) | undefined): TakeWord[] {
  const { transcript } = analysis;
  const sentence = new Map(transcript.utterances.flatMap((u) => u.wordIds.map((id) => [id, u.id] as const)));
  /** The transcript's word a caption's is, or is a part of: a correction may put two in the place of one. */
  const idOf = (us: number) => transcript.words.findLast((w) => w.startUs <= us && (us < w.endUs || w.startUs === us))?.id;
  const said = (watched?.moments ?? []).flatMap((m) => m.said.filter((s) => s.sure && s.by !== null));
  // Another transcript's ids may name other words.
  const [mine, theirs] = [analysis.analysers?.transcript, watched?.transcript];
  const same = mine !== undefined && mine.id === theirs?.id && mine.version === theirs.version;
  const speaker = new Map((same ? said : []).flatMap((s) => s.wordIds.map((id) => [id, s.by] as const)));
  let before: { text: string; turn: string } | null = null;
  return words.map((w) => {
    const id = idOf(w.startUs);
    const by = (id && speaker.get(id)) || said.find((s) => s.startUs <= w.startUs && w.startUs < s.endUs)?.by;
    // A transcript may end a sentence at "Dr.", which is nobody's last word.
    const turn = by ? `by ${by}` : before && isTitle(before.text) ? before.turn : (id ? (sentence.get(id) ?? id) : `at ${w.startUs}`);
    before = { text: w.text, turn };
    return { ...w, turn };
  });
}
