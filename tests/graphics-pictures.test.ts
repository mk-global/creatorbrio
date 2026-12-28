/**
 * Which pictures of the film a motion graphic may show (#589): only one that
 * cannot be of anybody else, of a person the lines name. Synthetic people.
 */
import { describe, expect, it } from "vitest";

import { picturesIn, picturesOffered } from "@/lib/video/autopilot/graphics-pictures";
import { NO_PLACEMENT } from "@/lib/video/motion/design";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MediaUnderstanding, Moment } from "@/types/understanding";
import { storedMoment } from "./helpers/understanding-fixtures";

const S = 1_000_000;
const SHOTS = Array.from({ length: 30 }, (_, i) => ({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4 * S, endUs: (i + 1) * 4 * S }));
type Seen = Partial<Moment> & { who?: string[]; shows?: string };
const film = (mediaId: string, ...moments: Seen[]): Pick<MediaUnderstanding, "mediaId" | "moments"> => ({
  mediaId,
  moments: moments.map(({ who = ["Ada Voss"], shows = "Ada, close, looks down", ...rest }, i) =>
    storedMoment(SHOTS, i + 1, i, i, { people: who.map((name) => ({ who: name, basis: "named" as const })), told: "now", kinds: ["reaction"], pictures: [{ atUs: (i * 4 + 2) * S, shows, use: ["reaction"], means: "" }], ...rest } as Partial<Moment>)
  ),
});
const offered = (lines: string, ...films: ReturnType<typeof film>[]) => picturesOffered([lines], films).map((p) => [p.label, p.who, p.value.mediaId, p.value.frameUs! / S]);

describe("the pictures a graphic may be given", () => {
  it("are of a person alone in the moment, named in the picture's own note, in the story's present and with nothing printed over it", () => {
    expect(offered("Ada never says it.", film("a", {}))).toEqual([["P1", "Ada Voss", "a", 2]]);
    const [moment] = film("a", {}).moments;
    const not: Seen[] = [
      { who: ["Ada Voss", "Ben Hale"] },
      { people: [{ who: "Ada Voss", basis: "unknown" }] } as Seen,
      { shows: "A hand on a door" },
      { told: "dreamed" } as Seen,
      { kinds: ["titles"] } as Seen,
      { pictures: [{ ...moment.pictures[0], use: ["cutaway"] }] } as Seen,
      { printed: [{ text: "Signal", startUs: S, endUs: 3 * S }] } as unknown as Seen,
    ];
    for (const seen of not) expect(offered("Ada never says it.", film("a", seen)), JSON.stringify(seen)).toEqual([]);
  });

  it("are of whom the lines name: a shared name is that of the one seen most, and a description is nobody's name", () => {
    const ada = film("a", {}, {});
    const other = film("b", { who: ["Ada Lind"], shows: "Ada Lind smiles" });
    const voss = film("c", { who: ["Carl Voss"], shows: "Carl at the door" });
    const described = film("d", { who: ["Ada's sister"], shows: "Ada's sister waits" }, { who: ["The pilot"], shows: "The pilot waits" }, { who: ["Eva Brandt (not her name)"], shows: "Eva waits" });
    const people = (lines: string) => [...new Set(offered(lines, ada, other, voss, described).map(([, who]) => who))];
    expect(people("Ada knew. The pilot knew. Eva knew.")).toEqual(["Ada Voss"]);
    expect(people("Voss knew.")).toEqual(["Ada Voss"]);
    expect(people("Ada Lind knew, and Carl did too.")).toEqual(["Ada Lind", "Ada Voss", "Carl Voss"]);
    expect(people("Nobody knew.")).toEqual([]);
  });

  it("are never of a namesake: somebody known by one name in a few films is only taken from the one the lines are shown with", () => {
    const jack = (id: string, worth = 1) => film(id, { who: ["Jack"], shows: "Jack at a window", worth } as Seen);
    const others = Array.from({ length: 12 }, (_, i) => film(`other-${i}`, { who: ["Cleo"], shows: "Cleo waits" }));
    const from = (shown: string[], ...films: ReturnType<typeof film>[]) => picturesOffered(["Jack lies."], films, new Set(shown)).map((p) => p.value.mediaId);
    const two = [jack("a"), jack("b", 3), ...others];
    expect([from([], ...two), from(["a", "other-1"], ...two), from(["a", "b"], ...two)]).toEqual([[], ["a"], []]);
    expect(from([], jack("a"), ...others)).toEqual(["a"]);
    // One who recurs is one person.
    expect(from([], ...["a", "b", "c", "d"].map((id) => jack(id)), ...others)).toHaveLength(4);
  });

  it("are the weightiest first, from another film where there is one, four of a person and sixteen in all", () => {
    const films = [film("a", { worth: 3 }, { worth: 2 }), film("b", { worth: 1 })];
    expect(offered("Ada knew.", ...films).map(([, , id, at]) => [id, at])).toEqual([["a", 2], ["b", 2], ["a", 6]]);
    expect(offered("Ada knew.", film("a", ...Array.from({ length: 9 }, () => ({}))))).toHaveLength(4);
    const names = ["Ada", "Ben", "Cleo", "Dora", "Emil", "Finn"];
    const crowd = names.flatMap((name) => Array.from({ length: 4 }, () => ({ who: [name], shows: `${name} looks up` })));
    const all = offered(`${names.join(", ")} knew.`, film("a", ...crowd));
    expect([all.length, new Set(all.map(([, who]) => who)).size, all.map(([label]) => label).at(-1)]).toEqual([16, 6, "P16"]);
  });
});

describe("what the reader that checks is told of a picture", () => {
  const { design } = STARTERS.find((s) => s.id === "starter-character-intro")!;
  const shows = (photo: { mediaId: string; frameUs?: number } | null, ...films: ReturnType<typeof film>[]) => picturesIn({ design, values: { name: "Ada", photo }, style: {}, speed: 1, place: NO_PLACEMENT } as never, films);

  it("is who is in it and what it shows, everybody where there are several, and that it is not known who", () => {
    expect(shows({ mediaId: "a", frameUs: 2 * S }, film("a", {}))).toEqual([{ input: "Photograph", who: "Ada Voss, alone", shows: "Ada, close, looks down" }]);
    expect(shows({ mediaId: "a", frameUs: 2 * S }, film("a", { who: ["Ada Voss", "Ben Hale"] }))[0].who).toBe("Ada Voss, Ben Hale");
    expect(shows({ mediaId: "b" }, film("a", {}))).toEqual([{ input: "Photograph", who: "not known who", shows: "" }]);
    expect(shows(null, film("a", {}))).toEqual([]);
  });
});
