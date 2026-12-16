/**
 * Collections in the media registry (#432, B2 of #398): the two collection
 * bases and a record's `collection`, and the one atomic rewrite that puts a
 * media in a collection. Records are written as a published import leaves
 * them, so none of this needs FFmpeg.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CollectFailure, MediaRegistry, type MediaRecord } from "@/lib/video/media/registry";
import { registerMedia } from "./helpers/media-fixtures";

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
const ALPHA = { id: "alpha", rights: { basis: "open-licence", licence: "CC BY 4.0" } } as const;
const BETA = { id: "beta", rights: { basis: "third-party-exception", licence: null } } as const;

async function failure<T extends Error>(promise: Promise<unknown>, kind: new (...args: never[]) => T): Promise<T> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

describe("a record with a collection basis and a collection", () => {
  it("reads each new basis, decided by a person about a local file, with its collection", async () => {
    await write(id(1), v2(id(1), { provenance: { origin: { kind: "local-file" }, rights: rights("open-licence") }, collection: { id: "alpha", at: AT } }));
    await write(id(2), v2(id(2), { provenance: { origin: { kind: "local-file" }, rights: rights("third-party-exception", { licence: null }) }, collection: { id: "beta-2", at: AT } }));
    const media = registry();
    expect((await media.get(id(1)))?.collection).toEqual({ id: "alpha", at: AT });
    expect((await media.get(id(1)))?.provenance.rights.basis).toBe("open-licence");
    expect((await media.get(id(2)))?.collection).toEqual({ id: "beta-2", at: AT });
    expect((await media.get(id(2)))?.provenance.rights.basis).toBe("third-party-exception");
  });

  it("stays readable by a restricted status, which the rights policy may later set", async () => {
    await write(id(1), v2(id(1), { provenance: { origin: { kind: "local-file" }, rights: rights("open-licence", { status: "restricted" }) }, collection: { id: "alpha", at: AT } }));
    expect((await registry().get(id(1)))?.provenance.rights.status).toBe("restricted");
  });

  it("refuses a collection basis another decider or a generated origin holds", async () => {
    const generated = { ...GENERATED, rights: rights("open-licence", { decidedBy: "generator-declaration" }) };
    const cases: Record<string, unknown>[] = [
      { origin: { kind: "local-file" }, rights: rights("open-licence", { decidedBy: "generator-declaration" }) },
      { origin: { kind: "local-file" }, rights: rights("third-party-exception", { status: "unknown", decidedBy: "none" }) },
      generated,
      { origin: GENERATED.origin, rights: rights("third-party-exception") },
    ];
    for (const [i, provenance] of cases.entries()) {
      await write(id(i), v2(id(i), { provenance }));
      expect(await registry().get(id(i)), `case ${i}`).toBeNull();
    }
  });

  it("refuses a basis that is not one of the registry's", async () => {
    await write(id(1), v2(id(1), { provenance: { origin: { kind: "local-file" }, rights: rights("public-domain") } }));
    expect(await registry().get(id(1))).toBeNull();
  });

  it("refuses a malformed collection, as it refuses other malformed fields", async () => {
    const cases: unknown[] = [
      null,
      "alpha",
      [],
      {},
      { id: "alpha" },
      { at: AT },
      { id: "Alpha", at: AT },
      { id: "a--b", at: AT },
      { id: "-a", at: AT },
      { id: "a".repeat(65), at: AT },
      { id: 1, at: AT },
      { id: "alpha", at: "yesterday" },
      { id: "alpha", at: "2026-12-17" },
      { id: "alpha", at: "2026-13-45T10:00:00.000Z" },
      { id: "alpha", at: 1765965600000 },
      { id: "alpha", at: AT, by: "someone" },
    ];
    for (const [i, collection] of cases.entries()) {
      await write(id(i), v2(id(i), { collection }));
      expect(await registry().get(id(i)), JSON.stringify(collection)).toBeNull();
    }
    // The 64-character id the contract allows reads.
    await write(id(99), v2(id(99), { collection: { id: "a".repeat(64), at: AT } }));
    expect((await registry().get(id(99)))?.collection?.id).toBe("a".repeat(64));
  });

  it("reads version 1 and version 2 records without a collection as they always were", async () => {
    await registerMedia(dataDir, [{ mediaId: id(1), kind: "video" }]);
    await write(id(2), v2(id(2)));
    const media = registry();
    const first = (await media.get(id(1)))!;
    const second = (await media.get(id(2)))!;
    expect(first.provenance).toEqual({ origin: { kind: "local-file" }, rights: LOCAL_RIGHTS });
    expect(second).toEqual(v2(id(2)));
    expect("collection" in first || "collection" in second).toBe(false);
  });
});

describe("putting a media in a collection", () => {
  it("rewrites its record once with the collection and the collection's rights, and nothing else", async () => {
    await write(id(1), v2(id(1)));
    const before = JSON.parse(await readFile(recordFile(id(1)), "utf-8"));
    const media = registry(() => AT);
    const { record, assigned } = await media.assignToCollection(id(1), ALPHA);
    expect(assigned).toBe(true);
    expect(record.collection).toEqual({ id: "alpha", at: AT });
    expect(record.provenance).toEqual({ origin: { kind: "local-file" }, rights: rights("open-licence") });
    const stored = JSON.parse(await readFile(recordFile(id(1)), "utf-8"));
    expect(stored).toEqual({ ...before, provenance: { origin: { kind: "local-file" }, rights: rights("open-licence") }, collection: { id: "alpha", at: AT } });
    // The rewrite goes through a file beside the record, which is renamed over it: none is left.
    expect((await readdir(objectDir(id(1)))).sort()).toEqual(["collection-claim.json", "record.json"]);
    expect(await media.get(id(1))).toEqual(record);
  });

  it("records a copyright exception's basis with no licence", async () => {
    await write(id(1), v2(id(1)));
    const { record } = await registry(() => AT).assignToCollection(id(1), BETA);
    expect(record.provenance.rights).toEqual({ status: "usable", basis: "third-party-exception", licence: null, attribution: null, decidedBy: "person" });
  });

  it("writes a version 1 record as version 2, and leaves other media as they were", async () => {
    await registerMedia(dataDir, [
      { mediaId: id(1), kind: "video" },
      { mediaId: id(2), kind: "video" },
    ]);
    const other = await readFile(recordFile(id(2)), "utf-8");
    const media = registry(() => AT);
    const { record } = await media.assignToCollection(id(1), ALPHA);
    expect(record.version).toBe(2);
    expect(JSON.parse(await readFile(recordFile(id(1)), "utf-8")).version).toBe(2);
    expect(await readFile(recordFile(id(2)), "utf-8")).toBe(other);
    const untouched = (await media.get(id(2)))!;
    expect(untouched.provenance).toEqual({ origin: { kind: "local-file" }, rights: LOCAL_RIGHTS });
    expect(untouched.collection).toBeUndefined();
    expect([...(await media.ledger()).keys()].sort()).toEqual([id(1), id(2)].sort());
  });

  it("is idempotent for the same collection and writes nothing the second time", async () => {
    await write(id(1), v2(id(1)));
    const media = registry(ticking());
    const first = await media.assignToCollection(id(1), ALPHA);
    const bytes = await readFile(recordFile(id(1)), "utf-8");
    const { mtimeMs } = await stat(recordFile(id(1)));
    const again = await media.assignToCollection(id(1), ALPHA);
    expect(again).toEqual({ record: first.record, assigned: false });
    expect(await readFile(recordFile(id(1)), "utf-8")).toBe(bytes);
    expect((await stat(recordFile(id(1)))).mtimeMs).toBe(mtimeMs);
  });

  it("refuses another collection and names the one that holds the media", async () => {
    await write(id(1), v2(id(1)));
    const media = registry(() => AT);
    await media.assignToCollection(id(1), ALPHA);
    const bytes = await readFile(recordFile(id(1)), "utf-8");
    const refused = await failure(media.assignToCollection(id(1), BETA), CollectFailure);
    expect([refused.code, refused.collectionId]).toEqual(["media_in_other_collection", "alpha"]);
    expect(await readFile(recordFile(id(1)), "utf-8")).toBe(bytes);
  });

  it("refuses generated media, an unknown media and a malformed id", async () => {
    await write(id(1), v2(id(1), { provenance: GENERATED }));
    const media = registry();
    expect((await failure(media.assignToCollection(id(1), ALPHA), CollectFailure)).code).toBe("not_importable_media");
    expect((await failure(media.assignToCollection(id(2), ALPHA), CollectFailure)).code).toBe("media_not_found");
    expect((await failure(media.assignToCollection("../objects", ALPHA), CollectFailure)).code).toBe("media_not_found");
    expect((await media.get(id(1)))?.collection).toBeUndefined();
    expect(await readdir(objectDir(id(1)))).toEqual(["record.json"]);
  });

  it("refuses a collection that is not one the contract allows, before touching the media", async () => {
    await write(id(1), v2(id(1)));
    const media = registry();
    for (const bad of [{ ...ALPHA, id: "Alpha" }, { ...ALPHA, rights: { basis: "person-supplied", licence: null } }, { ...ALPHA, rights: { basis: "open-licence", licence: "" } }]) {
      await expect(media.assignToCollection(id(1), bad as never)).rejects.toThrow(TypeError);
    }
    expect(await readdir(objectDir(id(1)))).toEqual(["record.json"]);
  });

  it("lets exactly one of two collections win a media, whichever registry asks", async () => {
    for (let round = 0; round < 25; round++) {
      const media = id(100 + round);
      await write(media, v2(media));
      // Two registries over one folder stand for two processes.
      const [first, second] = [registry(ticking()), registry(ticking())];
      const results = await Promise.allSettled([first.assignToCollection(media, ALPHA), second.assignToCollection(media, BETA)]);
      const won = results.filter((r) => r.status === "fulfilled");
      const lost = results.filter((r) => r.status === "rejected");
      expect(won, `round ${round}`).toHaveLength(1);
      expect(lost).toHaveLength(1);
      // The loser sees the winner's record, or its claim before the record is rewritten, and either way names the winner's collection.
      const refused = (lost[0] as PromiseRejectedResult).reason as CollectFailure;
      expect(["media_in_other_collection", "media_reserved"]).toContain(refused.code);
      const winner = (won[0] as PromiseFulfilledResult<{ record: MediaRecord }>).value.record;
      expect(refused.collectionId, `round ${round}`).toBe(winner.collection?.id);
      expect((await registry().get(media))?.collection).toEqual(winner.collection);
    }
  });

  it("settles two requests for the same collection on one record", async () => {
    for (let round = 0; round < 25; round++) {
      const media = id(200 + round);
      await write(media, v2(media));
      const [first, second] = [registry(ticking()), registry(ticking(Date.parse(OTHER_AT)))];
      const [a, b] = await Promise.all([first.assignToCollection(media, ALPHA), second.assignToCollection(media, ALPHA)]);
      expect(a.record.collection).toEqual(b.record.collection);
      const stored = JSON.parse(await readFile(recordFile(media), "utf-8"));
      expect(stored.collection).toEqual(a.record.collection);
      expect(await registry().get(media)).toEqual(a.record);
    }
  });

  it("finishes an assignment a crash interrupted after its claim, for the same collection only", async () => {
    await write(id(1), v2(id(1)));
    await writeFile(path.join(objectDir(id(1)), "collection-claim.json"), JSON.stringify({ collection: "alpha", at: OTHER_AT }));
    const media = registry(() => AT);
    const refused = await failure(media.assignToCollection(id(1), BETA), CollectFailure);
    expect([refused.code, refused.collectionId]).toEqual(["media_reserved", "alpha"]);
    expect((await media.get(id(1)))?.collection).toBeUndefined();
    const { record, assigned } = await media.assignToCollection(id(1), ALPHA);
    expect(assigned).toBe(true);
    // The claim's time is the assignment's, so a repeat after the crash and the first attempt agree.
    expect(record.collection).toEqual({ id: "alpha", at: OTHER_AT });
  });

  describe("when the collection that holds the claim lands between the first read and the claim", () => {
    // The clock is read once, after the first read of the record and before the claim is made: the moment another assignment can land in.
    const landing = (mediaId: string, rewritten: boolean) =>
      registry(() => {
        writeFileSync(path.join(objectDir(mediaId), "collection-claim.json"), JSON.stringify({ collection: "alpha", at: AT }));
        if (rewritten) {
          const record = v2(mediaId, { provenance: { origin: { kind: "local-file" }, rights: rights("open-licence") }, collection: { id: "alpha", at: AT } });
          writeFileSync(recordFile(mediaId), JSON.stringify(record));
        }
        return OTHER_AT;
      });

    it("refuses as held by the collection once its record names it, not as reserved", async () => {
      await write(id(1), v2(id(1)));
      const refused = await failure(landing(id(1), true).assignToCollection(id(1), BETA), CollectFailure);
      expect([refused.code, refused.collectionId]).toEqual(["media_in_other_collection", "alpha"]);
      expect((await registry().get(id(1)))?.collection).toEqual({ id: "alpha", at: AT });
    });

    it("refuses as reserved while only its claim is there", async () => {
      await write(id(1), v2(id(1)));
      const refused = await failure(landing(id(1), false).assignToCollection(id(1), BETA), CollectFailure);
      expect([refused.code, refused.collectionId]).toEqual(["media_reserved", "alpha"]);
      expect((await registry().get(id(1)))?.collection).toBeUndefined();
    });
  });

  it("fails closed when a claim cannot be read", async () => {
    await write(id(1), v2(id(1)));
    await writeFile(path.join(objectDir(id(1)), "collection-claim.json"), "not json");
    await expect(registry().assignToCollection(id(1), ALPHA)).rejects.toThrow("claim is unreadable");
    expect((await registry().get(id(1)))?.collection).toBeUndefined();
  });

  it("is seen by a registry that read the records before, in this process or another", async () => {
    await write(id(1), v2(id(1)));
    const reader = registry();
    expect((await reader.get(id(1)))?.collection).toBeUndefined();
    expect((await reader.list())[0].collection).toBeUndefined();
    await registry(() => AT).assignToCollection(id(1), ALPHA);
    expect((await reader.get(id(1)))?.collection).toEqual({ id: "alpha", at: AT });
    // And a second assignment, moments after the first, is seen too.
    await write(id(2), v2(id(2)));
    expect((await reader.get(id(2)))?.collection).toBeUndefined();
    await registry(() => AT).assignToCollection(id(2), BETA);
    expect((await reader.get(id(2)))?.collection).toEqual({ id: "beta", at: AT });
  });
});
