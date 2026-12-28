/** A stored understanding of a synthetic film (#534), written as a run leaves it. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import { METHOD_VERSION, UNDERSTANDING_EFFORT, UNDERSTANDING_MODEL, understandingIdentity } from "@/lib/video/library/understanding/store";
import type { LibrarySnapshot, Shot } from "@/types/source-library";
import type { Moment, VideoStory } from "@/types/understanding";
import { objectDir } from "./scene-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./source-library-fixture";

/** A moment over the shots `first` to `last`, by their indexes. */
export const storedMoment = (shots: readonly Shot[], at: number, first: number, last: number, more: Partial<Moment> = {}): Moment => ({
  id: `m${String(at).padStart(4, "0")}`,
  startUs: shots[first].startUs,
  endUs: shots[last].endUs,
  firstShotId: shots[first].id,
  lastShotId: shots[last].id,
  newScene: true,
  place: "a bridge",
  seen: "They look at the water.",
  people: [],
  kinds: ["silence"],
  reading: "",
  feeling: "",
  told: "now",
  said: [],
  pictures: [{ atUs: shots[first].startUs, shows: "water", use: [], means: "" }],
  printed: [],
  worth: 3,
  ...more,
});

export const STORY: VideoStory = { synopsis: "Two people part.", people: [], threads: [], links: [], relationships: [], themes: [], statements: [] };

export async function understoodFilm(dataDir: string, mediaId: string, shots: readonly Shot[], moments: Moment[], story: VideoStory = STORY): Promise<void> {
  const inputs = { transcript: SUBTITLES, shots: SHOTS };
  const dir = path.join(objectDir(dataDir, mediaId), "analysis", encodeURIComponent(analyserKey(understandingIdentity(inputs))));
  await mkdir(path.join(dir, "pictures"), { recursive: true });
  await writeFile(path.join(dir, "understanding.json"), JSON.stringify({ method: METHOD_VERSION, model: UNDERSTANDING_MODEL, effort: UNDERSTANDING_EFFORT, inputs, writtenAt: "2026-12-24T00:00:00.000Z", costUsd: 1, told: [], shots, moments, story }));
  await writeFile(path.join(dir, "pictures", "m0001-1.jpg"), "a picture");
}

/** A second film of the fixture's shorts collection, by its media id. */
export const SECOND_FILM = "f".repeat(64);
/** A snapshot whose shorts collection also holds a second film, a copy of the first as it is now, or one with no analysis yet. */
export function withSecondFilm(snapshot: LibrarySnapshot, analysed = true): LibrarySnapshot {
  const copy = structuredClone(snapshot.analyses.find((a) => a.mediaId === FIXTURE_MEDIA.clip)!);
  copy.mediaId = copy.transcript.mediaId = SECOND_FILM;
  if (analysed) snapshot.analyses.push(copy);
  snapshot.collections.find((c) => c.id === FIXTURE_COLLECTIONS.shorts)!.mediaIds.push(SECOND_FILM);
  return snapshot;
}

/** The library fixture with a last scene in its film of so many words that no research call reads all of it (#537). */
export function longSnapshot(snapshot: LibrarySnapshot = fixtureSnapshot()): LibrarySnapshot {
  const film = snapshot.analyses.find((a) => a.mediaId === FIXTURE_MEDIA.clip)!;
  const from = film.durationUs;
  for (let i = 0; i < 16_000; i++) film.transcript.words.push({ id: `wx${i}`, text: i % 10 === 9 ? "murmuring." : "murmuring", startUs: from + i * 1_000, endUs: from + i * 1_000 + 900, kind: "word" });
  for (let i = 0; i < 1_600; i++) film.transcript.utterances.push({ id: `sx${i}`, wordIds: Array.from({ length: 10 }, (_, k) => `wx${i * 10 + k}`) });
  film.durationUs = from + 16_000_000;
  film.shots.push({ id: "shot-long", startUs: from, endUs: film.durationUs });
  film.scenes.push({ id: "scene-long", startUs: from, endUs: film.durationUs, shotIds: ["shot-long"], characters: [], summary: "A crowd murmurs." });
  return snapshot;
}

/** The shots the last take of `crowdSnapshot` is cut into, after the film's own. */
export const CROWD_SHOTS = 100;
/**
 * The film of `longSnapshot` with its last take cut into shots of 16 sentences, so many of them to a scene, and each sentence
 * told apart by a number of its own: many moments, in scenes that no research call reads all of (#579).
 */
export function crowdSnapshot(shotsPerScene: number, snapshot: LibrarySnapshot = longSnapshot()): LibrarySnapshot {
  const film = snapshot.analyses.find((a) => a.mediaId === FIXTURE_MEDIA.clip)!;
  const take = film.shots.pop()!;
  film.scenes.pop();
  const shots = Array.from({ length: CROWD_SHOTS }, (_, i): Shot => ({ id: `crowd-${i}`, startUs: take.startUs + i * 160_000, endUs: take.startUs + (i + 1) * 160_000 }));
  film.shots.push(...shots);
  for (let i = 0; i < CROWD_SHOTS; i += shotsPerScene) {
    const its = shots.slice(i, i + shotsPerScene);
    film.scenes.push({ id: `crowd-scene-${i}`, startUs: its[0].startUs, endUs: its.at(-1)!.endUs, shotIds: its.map((s) => s.id), characters: ["Ada"], summary: `A crowd murmurs, from shot ${i}.` });
  }
  for (const [i, word] of film.transcript.words.filter((w) => w.id.startsWith("wx")).entries()) if (i % 10 === 0) word.text = `Line${i / 10}`;
  return snapshot;
}

/** One moment of each shot of that take, numbered from 1: what is seen, and `more` of it. */
export const crowdMoments = (shots: readonly Shot[], more = ""): Moment[] =>
  Array.from({ length: CROWD_SHOTS }, (_, i) => storedMoment(shots, i + 1, shots.length - CROWD_SHOTS + i, shots.length - CROWD_SHOTS + i, { seen: `The crowd turns for the time numbered ${i + 1}. ${more}`.trim() }));
