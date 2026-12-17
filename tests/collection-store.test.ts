/**
 * The collection store (#420, B2 of #398): collections created once with their
 * rights fixed, their media derived from the records that name them, and the
 * library's snapshot over what they hold. Records are written as a published
 * import leaves them, so none of this needs FFmpeg.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { CollectionFailure, CollectionStore, MAX_CREDITS, refusesCollectionText } from "@/lib/video/media/collections";
import { CollectFailure, MediaRegistry } from "@/lib/video/media/registry";
import { isSafePronunciationText } from "@/lib/video/production/shape-narration";
import { registerMedia } from "./helpers/media-fixtures";
import { fixtureSnapshot } from "./helpers/source-library-fixture";

let dataDir: string;
let work: string;

beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-collections-")));
  dataDir = path.join(work, "data");
  await mkdir(dataDir, { recursive: true });
});
afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

const id = (n: number) => createHash("sha256").update(`synthetic media ${n}`).digest("hex");
const char = (code: number) => String.fromCodePoint(code);
const AT = "2026-12-17T10:00:00.000Z";
const OTHER_AT = "2026-12-18T10:00:00.000Z";

/** A clock that moves one second on every reading, so assignments have an order. */
function ticking(start = Date.parse(AT)): () => string {
  let n = 0;
  return () => new Date(start + 1000 * n++).toISOString();
}

const registry = (now?: () => string) => new MediaRegistry({ dataDir, ...(now ? { now } : {}) });
const recordFile = (mediaId: string) => path.join(dataDir, "video-media", "objects", mediaId, "record.json");
const objectDir = (mediaId: string) => path.join(dataDir, "video-media", "objects", mediaId);

const LOCAL_RIGHTS = { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" };
const GENERATED = {
  origin: { kind: "generated", generator: "creatorbrio.brand-background", generatorVersion: "1", model: null, inputSha256: "c".repeat(64) },
  rights: { status: "usable", basis: "brand-material", licence: null, attribution: null, decidedBy: "generator-declaration" },
};

/** A version 2 local-file record as a published import writes it. */
function v2(mediaId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    mediaId,
    kind: "video",
    originalName: "film.mkv",
    extension: ".mkv",
    sizeBytes: 1,
    importedAt: "2026-12-01T00:00:00.000Z",
    facts: { kind: "video", container: "fixture", durationUs: 24_000_000 },
    provenance: { origin: { kind: "local-file" }, rights: LOCAL_RIGHTS },
    ...over,
  };
}

async function write(mediaId: string, record: Record<string, unknown>): Promise<void> {
  await mkdir(objectDir(mediaId), { recursive: true });
  await writeFile(recordFile(mediaId), JSON.stringify(record));
}

const rights = (basis: string, over: Record<string, unknown> = {}) => ({ status: "usable", basis, licence: "CC BY 4.0", attribution: null, decidedBy: "person", ...over });

async function failure<T extends Error>(promise: Promise<unknown>, kind: new (...args: never[]) => T): Promise<T> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

const RIGHTS = { basis: "open-licence", licence: "CC BY 4.0", credits: ["Film by A. Writer", "Music by B. Composer"], use: "publishable", note: null };
const NEW = { id: "alpha", title: "Alpha, a short film", rights: RIGHTS };
const store = (now = () => AT) => new CollectionStore(registry(), { now });
const collectionFile = (collection: string) => path.join(dataDir, "video-media", "collections", `${collection}.json`);

async function refusedCode(input: unknown, collections = store()): Promise<string> {
  return (await failure(collections.create(input), CollectionFailure)).code;
}

describe("the collection store", () => {
  it("records a collection with the decision's maker and times set by the server", async () => {
    const created = await store().create({ ...NEW, createdAt: "1999-01-01T00:00:00.000Z", mediaIds: [id(1)], rights: { ...RIGHTS, decidedBy: "agent", decidedAt: "1999-01-01T00:00:00.000Z" } });
    expect(created).toEqual({
      id: "alpha",
      title: "Alpha, a short film",
      rights: { ...RIGHTS, decidedBy: "person", decidedAt: AT },
      mediaIds: [],
      createdAt: AT,
    });
    expect(JSON.parse(await readFile(collectionFile("alpha"), "utf-8"))).toEqual({ id: "alpha", title: "Alpha, a short film", rights: { ...RIGHTS, decidedBy: "person", decidedAt: AT }, createdAt: AT });
    expect(await store().get("alpha")).toEqual(created);
    expect(await store().list()).toEqual([created]);
  });

  it("keeps credits, a note and a licence exactly as written, in any script", async () => {
    const credits = [
      "Foto: Мария Иванова",
      "撮影: 山田太郎 / 監督: 佐藤花子",
      "🎬 Studio ⭐ - “Quoted”  with  double  spaces",
      `فیلم${char(0x200c)}ساز and a family ${char(0x1f469)}${char(0x200d)}${char(0x1f469)}${char(0x200d)}${char(0x1f467)}`,
      "  leading and trailing space kept  ",
      `soft${char(0xad)}hyphen`,
      `e${char(0x301)} composed as two code points`,
    ];
    const note = "Line one\nLine two\n\nAfter a blank line, with 日本語 and 🎵";
    const created = await store().create({ ...NEW, rights: { ...RIGHTS, credits, note, use: "internal-only" } });
    expect(created.rights.credits).toEqual(credits);
    const stored = await readFile(collectionFile("alpha"));
    for (const text of [...credits, note]) expect(stored.includes(Buffer.from(text, "utf-8")) || stored.includes(Buffer.from(JSON.stringify(text).slice(1, -1), "utf-8")), text).toBe(true);
    const read = (await store().get("alpha"))!;
    expect(read.rights.credits).toEqual(credits);
    expect(read.rights.note).toBe(note);
    expect(read.rights.credits.map((c) => Buffer.from(c).toString("hex"))).toEqual(credits.map((c) => Buffer.from(c).toString("hex")));
  });

  it("takes a licence-free copyright exception, and an optional licence and note as null", async () => {
    const { licence, note, ...bare } = RIGHTS;
    void licence;
    void note;
    const created = await store().create({ id: "exception", title: "Exception", rights: { ...bare, basis: "third-party-exception" } });
    expect(created.rights).toMatchObject({ basis: "third-party-exception", licence: null, note: null });
  });

  it("refuses an id that exists and never overwrites it, whatever its file holds", async () => {
    await store().create(NEW);
    const bytes = await readFile(collectionFile("alpha"), "utf-8");
    expect(await refusedCode({ ...NEW, title: "Other", rights: { ...RIGHTS, credits: ["Someone else"] } }, store(() => OTHER_AT))).toBe("collection_exists");
    expect(await readFile(collectionFile("alpha"), "utf-8")).toBe(bytes);
    await writeFile(collectionFile("damaged"), "not json");
    expect(await refusedCode({ ...NEW, id: "damaged" })).toBe("collection_exists");
    expect(await readFile(collectionFile("damaged"), "utf-8")).toBe("not json");
    expect((await readdir(path.dirname(collectionFile("alpha")))).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("creates a collection once when it is asked for twice at the same time", async () => {
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => store().create({ ...NEW, title: `Attempt ${i}` })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) expect(((r as PromiseRejectedResult).reason as CollectionFailure).code).toBe("collection_exists");
    const winner = (results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ title: string }>).value;
    expect((await store().get("alpha"))?.title).toBe(winner.title);
  });

  it("refuses an id the contract does not allow", async () => {
    for (const bad of ["", "Alpha", "a--b", "-a", "a-", "a_b", "a b", "a/b", "../alpha", "a.b", "a".repeat(65), 5, null, undefined]) {
      expect(await refusedCode({ ...NEW, id: bad }), String(bad)).toBe("invalid_id");
    }
    expect((await store().create({ ...NEW, id: "a".repeat(64) })).id).toBe("a".repeat(64));
  });

  it("refuses a title that is empty, blank, too long, not text or holds hidden characters", async () => {
    const bad = ["", "   ", "a".repeat(201), 5, null, "two\nlines", `a${char(0x200b)}b`, `a${char(0x202e)}b`, `a${char(0x2028)}b`, `a${char(0xd800)}b`];
    for (const title of bad) expect(await refusedCode({ ...NEW, title }), String(title)).toBe("invalid_title");
    expect((await store().create({ ...NEW, title: "t".repeat(200) })).title).toHaveLength(200);
  });

  it("refuses rights that are not an object", async () => {
    for (const bad of [null, undefined, "open-licence", [], 5]) expect(await refusedCode({ ...NEW, rights: bad })).toBe("invalid_rights");
    expect(await refusedCode(null)).toBe("invalid_id");
  });

  it("refuses a basis, use, licence, credits or note that is wrong, and writes nothing", async () => {
    const hidden = [0x00, 0x09, 0x0a, 0x0d, 0x1b, 0x7f, 0x85, 0x061c, 0x180e, 0x200b, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x2069, 0x206f, 0xfeff, 0xfff9, 0xfffb, 0xd800, 0xdfff];
    const cases: [string, Record<string, unknown>][] = [
      ["invalid_basis", { basis: "public-domain" }],
      ["invalid_basis", { basis: "person-supplied" }],
      ["invalid_basis", { basis: undefined }],
      ["invalid_use", { use: "private" }],
      ["invalid_use", { use: undefined }],
      ["invalid_licence", { licence: "" }],
      ["invalid_licence", { licence: "   " }],
      ["invalid_licence", { licence: "L".repeat(201) }],
      ["invalid_licence", { licence: 5 }],
      ["invalid_licence", { licence: null }],
      ["invalid_credits", { credits: [] }],
      ["invalid_credits", { credits: "Film by A. Writer" }],
      ["invalid_credits", { credits: Array.from({ length: MAX_CREDITS + 1 }, (_, i) => `Credit ${i}`) }],
      ["invalid_credits", { credits: [""] }],
      ["invalid_credits", { credits: ["fine", "   "] }],
      ["invalid_credits", { credits: ["c".repeat(501)] }],
      ["invalid_credits", { credits: ["fine", 5] }],
      ["invalid_note", { note: "" }],
      ["invalid_note", { note: "n".repeat(2001) }],
      ["invalid_note", { note: 5 }],
      ["invalid_note", { note: false }],
      ...hidden.flatMap((code): [string, Record<string, unknown>][] => [
        ["invalid_credits", { credits: [`a${char(code)}b`] }],
        ["invalid_licence", { licence: `a${char(code)}b` }],
        ...(code === 0x0a ? [] : ([["invalid_note", { note: `a${char(code)}b` }]] as [string, Record<string, unknown>][])),
      ]),
    ];
    for (const [code, over] of cases) {
      expect(await refusedCode({ ...NEW, rights: { ...RIGHTS, ...over } }), `${code} ${JSON.stringify(over).slice(0, 60)}`).toBe(code);
    }
    // A copyright exception needs no licence, but an open licence names its own.
    expect(await refusedCode({ ...NEW, rights: { ...RIGHTS, licence: undefined } })).toBe("invalid_licence");
    await expect(readdir(path.dirname(collectionFile("alpha")))).rejects.toThrow();
    // At the limits, text is accepted.
    const edge = await store().create({ ...NEW, rights: { ...RIGHTS, licence: "L".repeat(200), credits: Array.from({ length: MAX_CREDITS }, () => "c".repeat(500)), note: "n".repeat(2000) } });
    expect([edge.rights.credits.length, edge.rights.note?.length]).toEqual([MAX_CREDITS, 2000]);
  });

  it("ignores files that are not valid collections, and reads none of them", async () => {
    await store().create(NEW);
    const dir = path.dirname(collectionFile("alpha"));
    const valid = JSON.parse(await readFile(collectionFile("alpha"), "utf-8"));
    const files: Record<string, string> = {
      "garbage.json": "{{",
      "mismatch.json": JSON.stringify({ ...valid, id: "other" }),
      "agent.json": JSON.stringify({ ...valid, id: "agent", rights: { ...valid.rights, decidedBy: "agent" } }),
      "no-licence.json": JSON.stringify({ ...valid, id: "no-licence", rights: { ...valid.rights, licence: null } }),
      "extra.json": JSON.stringify({ ...valid, id: "extra", mediaIds: [id(1)] }),
      "no-time.json": JSON.stringify({ ...valid, id: "no-time", createdAt: "soon" }),
      "Upper.json": JSON.stringify({ ...valid, id: "Upper" }),
      "alpha.json.1234.tmp": JSON.stringify(valid),
      "notes.txt": "hello",
    };
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
    expect((await store().list()).map((c) => c.id)).toEqual(["alpha"]);
    for (const name of ["garbage", "mismatch", "agent", "no-licence", "extra", "no-time", "Upper", "../alpha"]) expect(await store().get(name), name).toBeNull();
  });

  it("lists collections oldest first, then by id", async () => {
    await store(() => OTHER_AT).create({ ...NEW, id: "late" });
    await store().create({ ...NEW, id: "early-b" });
    await store().create({ ...NEW, id: "early-a" });
    expect((await store().list()).map((c) => c.id)).toEqual(["early-a", "early-b", "late"]);
  });

  it("derives a collection's media from the records, in the order they were put in", async () => {
    for (const n of [1, 2, 3, 4]) await write(id(n), v2(id(n)));
    const media = registry(ticking());
    const collections = new CollectionStore(media, { now: () => AT });
    await collections.create(NEW);
    await collections.create({ ...NEW, id: "beta", rights: { ...RIGHTS, basis: "third-party-exception", licence: null } });
    // Put in 3, then 1, then 2: the order of putting, not of ids.
    for (const n of [3, 1, 2]) await collections.addMedia("alpha", id(n));
    await collections.addMedia("beta", id(4));
    expect((await collections.get("alpha"))?.mediaIds).toEqual([id(3), id(1), id(2)]);
    expect((await collections.get("beta"))?.mediaIds).toEqual([id(4)]);
    expect((await collections.list()).map((c) => [c.id, c.mediaIds.length])).toEqual([["alpha", 3], ["beta", 1]]);
  });

  it("orders media put in at the same moment by id, and ignores a record naming no collection", async () => {
    const media = registry(() => AT);
    const collections = new CollectionStore(media, { now: () => AT });
    await collections.create(NEW);
    const ids = [id(5), id(6), id(7)].sort();
    for (const mediaId of [ids[2], ids[0], ids[1]]) {
      await write(mediaId, v2(mediaId));
      await collections.addMedia("alpha", mediaId);
    }
    await write(id(8), v2(id(8), { collection: { id: "gone", at: AT }, provenance: { origin: { kind: "local-file" }, rights: rights("open-licence") } }));
    expect((await collections.get("alpha"))?.mediaIds).toEqual(ids);
    expect(await collections.get("gone")).toBeNull();
    expect((await collections.list()).map((c) => c.id)).toEqual(["alpha"]);
  });

  it("puts a media in a collection with that collection's basis, and refuses what cannot be", async () => {
    await write(id(1), v2(id(1)));
    await write(id(2), v2(id(2), { provenance: GENERATED }));
    const collections = store();
    await collections.create(NEW);
    await collections.create({ ...NEW, id: "beta", rights: { ...RIGHTS, basis: "third-party-exception", licence: null, use: "internal-only", note: "No derivatives" } });
    const { record } = await collections.addMedia("alpha", id(1));
    expect(record.provenance.rights).toEqual(rights("open-licence"));
    expect((await failure(collections.addMedia("beta", id(1)), CollectFailure)).code).toBe("media_in_other_collection");
    expect((await failure(collections.addMedia("beta", id(2)), CollectFailure)).code).toBe("not_importable_media");
    expect((await failure(collections.addMedia("beta", id(3)), CollectFailure)).code).toBe("media_not_found");
    expect((await failure(collections.addMedia("nowhere", id(1)), CollectionFailure)).code).toBe("collection_not_found");
    expect((await collections.addMedia("alpha", id(1))).assigned).toBe(false);
  });
});

/**
 * The characters a collection's text refuses on their own, written out as the documentation states them
 * (`docs/architecture/video-source-library.md#collections`), independently of the patterns in the store.
 */
const REFUSED_RANGES: [number, number][] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xd800, 0xdfff],
];
/** The tag block, refused outside a subdivision flag (#438). */
const TAG_BLOCK: [number, number] = [0xe0000, 0xe007f];
const inTagBlock = (code: number) => code >= TAG_BLOCK[0] && code <= TAG_BLOCK[1];
const isRefusedByDocs = (code: number) => inTagBlock(code) || REFUSED_RANGES.some(([from, to]) => code >= from && code <= to);
const hex = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
/** Every code point, unpaired surrogates included. */
const ALL_CODE_POINTS = Array.from({ length: 0x110000 }, (_, i) => i);
/** Every code point the store is asked about through a request: the Basic Multilingual Plane, the tag block and every supplementary format character. */
const STORE_CODE_POINTS = ALL_CODE_POINTS.filter((code) => code < 0x10000 || inTagBlock(code) || /\p{Cf}/u.test(char(code)));
const among = (code: number) => `a${char(code)}b`;
const BLACK_FLAG = char(0x1f3f4);
const CANCEL_TAG = char(0xe007f);
/** Text written in tag characters: each ASCII character moved into the tag block. */
const tags = (text: string) => [...text].map((c) => char(0xe0000 + c.charCodeAt(0))).join("");
/** A subdivision flag sequence: the black flag, the tag characters of an id, then the cancel tag. Only "gbeng", "gbsct" and "gbwls" are flags. */
const flag = (subdivision: string) => `${BLACK_FLAG}${tags(subdivision)}${CANCEL_TAG}`;
const [ENGLAND, SCOTLAND, WALES] = [flag("gbeng"), flag("gbsct"), flag("gbwls")];
const RGI_IDS = ["gbeng", "gbsct", "gbwls"];
/** What creating a collection with these rights answers: the failure's code, or "created". */
const answerFor = (over: Record<string, unknown>, collection = NEW.id) =>
  store()
    .create({ ...NEW, id: collection, rights: { ...RIGHTS, ...over } })
    .then(() => "created", (e: unknown) => (e as CollectionFailure).code);

/** Whether the store refuses a title, reaching no disk: a title it accepts goes on to the rights, which are left empty and refused. */
async function titleRefused(collections: CollectionStore, title: string): Promise<boolean> {
  try {
    await collections.create({ id: "probe", title, rights: {} });
  } catch (error) {
    if (error instanceof CollectionFailure && error.code === "invalid_title") return true;
    if (error instanceof CollectionFailure && error.code === "invalid_basis") return false;
    throw error;
  }
  throw new Error("a collection with empty rights was created");
}

describe("the characters a collection's text refuses", () => {
  it("are the ones a pronunciation refuses for every code point outside the tag block", () => {
    const differing = ALL_CODE_POINTS.filter((code) => !inTagBlock(code) && refusesCollectionText(among(code)) !== !isSafePronunciationText(among(code), 10));
    expect(differing.map(hex)).toEqual([]);
  });

  it("are exactly the ones the documentation lists, for every code point", () => {
    expect(ALL_CODE_POINTS.filter((code) => refusesCollectionText(among(code)) !== isRefusedByDocs(code)).map(hex)).toEqual([]);
  });

  it("are what the store refuses in a title, for the Basic Multilingual Plane, the tag block and every supplementary format character", async () => {
    const collections = store();
    const wrong: string[] = [];
    for (const code of STORE_CODE_POINTS) if ((await titleRefused(collections, among(code))) !== isRefusedByDocs(code)) wrong.push(hex(code));
    expect(wrong).toEqual([]);
  }, 30_000);

  it("are refused in every text a person states, a note's line feed excepted", async () => {
    const wrong: string[] = [];
    for (const code of STORE_CODE_POINTS.filter(isRefusedByDocs)) {
      const probes: [string, Record<string, unknown>][] = [
        ["invalid_licence", { licence: among(code) }],
        ["invalid_credits", { credits: [among(code)] }],
        ...(code === 0x0a ? [] : ([["invalid_note", { note: among(code) }]] as [string, Record<string, unknown>][])),
      ];
      for (const [expected, over] of probes) {
        const got = await store()
          .create({ ...NEW, rights: { ...RIGHTS, ...over } })
          .then(() => "created", (e: unknown) => (e as CollectionFailure).code);
        if (got !== expected) wrong.push(`${hex(code)} ${expected}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 30_000);

  it("allow tag characters only inside England's, Scotland's and Wales's flags (#438)", async () => {
    const kept = [ENGLAND, SCOTLAND, WALES, `Filmed in ${WALES} and ${ENGLAND}.`, `${ENGLAND}${SCOTLAND}${WALES}`, `${ENGLAND}${ENGLAND}`, BLACK_FLAG];
    const refused: [string, string][] = [
      ["the language tag", `a${char(0xe0001)}b`],
      ["a language tag sequence", `${char(0xe0001)}${tags("en")}`],
      ["hidden ASCII after a word", `Credit${tags("hidden")}`],
      ["a flag's tags after a letter, not the black flag", `a${tags("gbeng")}${CANCEL_TAG}`],
      ["no cancel tag", `${BLACK_FLAG}${tags("gbeng")}`],
      ["a cancel tag with no subdivision id", `${BLACK_FLAG}${CANCEL_TAG}`],
      ["a region with no subdivision", flag("gb")],
      ["a well-formed id that is no RGI flag", flag("ustx")],
      ["a made-up id of six characters", flag("zzzzzz")],
      ["a made-up region and number", flag("us001")],
      ["a made-up region and four digits", flag("ab1234")],
      ["a bare three-digit region", flag("001")],
      ["England's id with a character more", flag("gbengx")],
      ["England's id with a character less", flag("gben")],
      ["a subdivision of five characters", flag("gbengla")],
      ["tag capitals", flag("GBENG")],
      ["tag capitals in Wales's id", flag("gbWLS")],
      ["a variation selector between the flag and its tags", `${BLACK_FLAG}${char(0xfe0f)}${tags("gbeng")}${CANCEL_TAG}`],
      ["a stray tag after a whole flag", `${ENGLAND}${char(0xe0067)}`],
      ["a stray cancel tag after a whole flag", `${WALES}${CANCEL_TAG}`],
      ["a tag space inside the id", flag("gb eng")],
      ["a cancel tag alone", CANCEL_TAG],
      ["a flag broken open by a whole flag", `${BLACK_FLAG}${tags("gb")}${SCOTLAND}${tags("ct")}${CANCEL_TAG}`],
    ];
    expect(kept.filter((text) => refusesCollectionText(text))).toEqual([]);
    expect(refused.filter(([, text]) => !refusesCollectionText(text)).map(([why]) => why)).toEqual([]);
    const hidden = `Credit${tags("hidden")}`;
    expect(await store().create({ ...NEW, title: hidden }).then(() => "created", (e: unknown) => (e as CollectionFailure).code)).toBe("invalid_title");
    expect(await answerFor({ licence: hidden })).toBe("invalid_licence");
    expect(await answerFor({ credits: [hidden] })).toBe("invalid_credits");
    expect(await answerFor({ credits: [ENGLAND, flag("ustx")] })).toBe("invalid_credits");
    expect(await answerFor({ note: `${ENGLAND}\n${flag("zzzzzz")}` })).toBe("invalid_note");
    const credits = [`Filmed in ${WALES} and ${ENGLAND}.`, `${SCOTLAND} Edinburgh unit`];
    await store().create({ ...NEW, title: `Alpha ${ENGLAND}`, rights: { ...RIGHTS, credits, note: `${WALES}\nshot on location` } });
    expect(await store().get("alpha")).toMatchObject({ title: `Alpha ${ENGLAND}`, rights: { credits, note: `${WALES}\nshot on location` } });
  });

  it("keep exactly England, Scotland and Wales out of every subdivision id of the shape a flag could have (#438)", () => {
    const alphanumeric = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
    const suffixes = alphanumeric.flatMap((a) => [a, ...alphanumeric.flatMap((b) => [a + b, ...alphanumeric.map((c) => a + b + c)])]);
    const kept = ["gb", "us", "zz", "ab", "001", "gx"].flatMap((region) => suffixes.map((suffix) => region + suffix)).filter((id) => !refusesCollectionText(flag(id)));
    expect(kept.sort()).toEqual(RGI_IDS);
  });

  it("check a note one line at a time, so a line feed never joins the pieces of a broken sequence (#438)", async () => {
    const broken: [string, string][] = [
      ["a line feed after the black flag", `${BLACK_FLAG}\n${tags("gbeng")}${CANCEL_TAG}`],
      ["a line feed inside the tags", `${BLACK_FLAG}${tags("gb")}\n${tags("eng")}${CANCEL_TAG}`],
      ["a line feed before the cancel tag", `${BLACK_FLAG}${tags("gbeng")}\n${CANCEL_TAG}`],
      ["a line feed between two lone surrogates", "a\ud800\n\udc00b"],
    ];
    const answers: [string, string][] = [];
    for (const [n, [why, note]] of broken.entries()) answers.push([why, await answerFor({ note }, `line-feed-${n}`)]);
    expect(answers).toEqual(broken.map(([why]) => [why, "invalid_note"]));
    const note = `${ENGLAND}\n${SCOTLAND}\n\nFilmed in ${WALES}\n${BLACK_FLAG} alone`;
    await store().create({ ...NEW, rights: { ...RIGHTS, note } });
    expect((await store().get("alpha"))?.rights.note).toBe(note);
  });

  it("keep multilingual credits exactly as their authors wrote them", async () => {
    const credits = [
      "می\u200cخواهم با تشکر از همه", // Persian with the zero-width non-joiner
      "क्\u200dष निर्देशक", // Devanagari with the zero-width joiner
      "\u{1f468}\u200d\u{1f469}\u200d\u{1f467} family", // an emoji sequence joined by the zero-width joiner
      "شكرا جزيلا للمخرج", // Arabic, right to left
      "תודה למפיק", // Hebrew, right to left
      "Cafe\u0301 de Flore", // a combining acute accent, not normalised
      "東京の撮影チーム", // Japanese
      "感谢北京团队", // Chinese
      "ขอบคุณทีมงาน", // Thai
      "co\u00adoperation", // a soft hyphen
      "\u0600\u0661\u0662 and \u{1d173}", // the Arabic number sign and a musical format character
    ];
    await store().create({ ...NEW, title: "Ταινία, μια μικρή", rights: { ...RIGHTS, licence: "CC BY 4.0", credits } });
    const read = await store().get("alpha");
    expect(read?.title).toBe("Ταινία, μια μικρή");
    expect(read?.rights.credits).toEqual(credits);
    expect(read?.rights.credits.map((c) => c.length)).toEqual(credits.map((c) => c.length));
  });

  it("make a stored collection with a stray tag character unreadable, as any malformed file is", async () => {
    await store().create(NEW);
    const file = collectionFile("alpha");
    const stored = JSON.parse(await readFile(file, "utf-8"));
    await writeFile(file, JSON.stringify({ ...stored, rights: { ...stored.rights, credits: [`Film${char(0xe0041)}`] } }));
    expect(await store().get("alpha")).toBeNull();
    expect(await store().list()).toEqual([]);
  });
});

describe("a licence recorded under a copyright exception (#438)", () => {
  it("is kept as information beside the basis, and is not required", async () => {
    const withLicence = await store().create({ ...NEW, rights: { ...RIGHTS, basis: "third-party-exception", licence: "All rights reserved by its owner" } });
    expect(withLicence.rights).toMatchObject({ basis: "third-party-exception", licence: "All rights reserved by its owner" });
    const without = await store().create({ ...NEW, id: "beta", rights: { ...RIGHTS, basis: "third-party-exception", licence: null } });
    expect(without.rights).toMatchObject({ basis: "third-party-exception", licence: null });
  });

  it("is required under an open licence, the one basis it is what the use relies on", async () => {
    expect(await store().create({ ...NEW, rights: { ...RIGHTS, licence: null } }).then(() => "created", (e: unknown) => (e as CollectionFailure).code)).toBe("invalid_licence");
  });
});

/** Publishes an analysis the way the analysers do, so a media has a transcript and shots. */
async function publishAnalysis(mediaId: string, analysis: { transcript: unknown; shots: unknown }): Promise<void> {
  const place = (identity: { id: string; version: string }) => path.join(objectDir(mediaId), "analysis", encodeURIComponent(analyserKey(identity)));
  await mkdir(place(SUBTITLES), { recursive: true });
  await mkdir(place(SHOTS), { recursive: true });
  await writeFile(path.join(place(SUBTITLES), TRANSCRIPT_FILE), JSON.stringify({ stream: null, transcript: analysis.transcript, none: null }));
  await writeFile(path.join(place(SHOTS), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: analysis.shots }));
}

describe("the library over the collections people created", () => {
  it("reads each collection's media with their analyses into a snapshot the library accepts, and leaves other media out", async () => {
    const [inside, outside, silent] = [id(1), id(2), id(3)];
    await registerMedia(dataDir, [
      { mediaId: inside, kind: "video", durationUs: 24_000_000 },
      { mediaId: outside, kind: "video", durationUs: 24_000_000 },
      { mediaId: silent, kind: "video", durationUs: 24_000_000 },
    ]);
    const analyses = fixtureSnapshot(inside).analyses[0];
    await publishAnalysis(inside, analyses);
    await publishAnalysis(outside, { ...analyses, transcript: { ...(analyses.transcript as object), mediaId: outside } });

    const media = registry(ticking());
    const collections = new CollectionStore(media, { now: () => AT });
    await collections.create({ ...NEW, rights: { ...RIGHTS, credits: ["Synthetic clip, no real film"] } });
    await collections.addMedia("alpha", inside);
    await collections.addMedia("alpha", silent);

    const snapshot = await readStoredLibrarySnapshot(media);
    expect(snapshot.collections).toHaveLength(1);
    expect(snapshot.collections[0]).toMatchObject({ id: "alpha", mediaIds: [inside, silent], rights: { basis: "open-licence", decidedBy: "person", decidedAt: AT } });
    // The collected media with no analysis yet is absent, and the media in no collection is left out.
    expect(snapshot.analyses.map((a) => a.mediaId)).toEqual([inside]);

    const library = createSourceLibrary(snapshot);
    expect(library.collections().map((c) => c.id)).toEqual(["alpha"]);
    expect(library.collectionOf(inside)?.id).toBe("alpha");
    expect(library.collectionOf(outside)).toBeNull();
    expect(library.analysis(outside)).toBeNull();
    expect(library.analysis(inside)?.shots).toHaveLength(analyses.shots.length);
  });

  it("is an empty library before any collection exists", async () => {
    await registerMedia(dataDir, [{ mediaId: id(1), kind: "video" }]);
    expect(await readStoredLibrarySnapshot(registry())).toEqual({ collections: [], analyses: [] });
    expect(createSourceLibrary(await readStoredLibrarySnapshot(registry())).collections()).toEqual([]);
  });
});
