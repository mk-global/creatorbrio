/**
 * The director's files (#622), under `data/video-director/<productionId>/`:
 * those of every conversation with Claude (`SessionStore`, the record being
 * `director.json`), and beside them:
 *
 *   parts/<id>.json   how Claude left a part, by what the part was then, and whether that was only its own
 *   pages/<sha>.json  a page Claude read, for checking what it quotes from it
 *   takes/<fp>.json   a narration take that was paid for, before it is registered
 *   voices/<media>.json  whose voice a take is in
 *   work/             the folder the Claude session runs in; always empty
 *
 * Nothing here is part of the production document, so a video opens, edits and
 * exports without it.
 */
import { createHash } from "node:crypto";
import path from "node:path";

import { readJson, writeJson } from "@/lib/claude-session/files";
import { SessionStore } from "@/lib/claude-session/store";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import type { DirectorRecord } from "./types";

const DIGEST = /^[0-9a-f]{64}$/;
const shaOf = (text: string) => createHash("sha256").update(text).digest("hex");
/** So many ways a part was written are told apart when it was changed by hand. */
const PART_VERSIONS = 24;

export class DirectorStore extends SessionStore<DirectorRecord> {
  constructor(dataDir: string) {
    super(path.join(/*turbopackIgnore: true*/ dataDir, "video-director"), "director");
  }

  readPart(productionId: string, digest: string): Promise<unknown> {
    return DIGEST.test(digest) ? readJson(this.dir(productionId, "parts", `${digest}.json`)) : Promise.resolve(null);
  }

  writePart(productionId: string, digest: string, part: unknown): Promise<void> {
    return writeJson(this.dir(productionId, "parts", `${digest}.json`), part);
  }

  /** The ways a part was last written, the newest last. */
  async readVersions(productionId: string, partId: string): Promise<unknown[]> {
    const kept = ID_PATTERN.test(partId) ? await readJson(this.dir(productionId, "parts", "versions", `${partId}.json`)) : null;
    return Array.isArray(kept) ? kept : [];
  }

  async addVersion(productionId: string, partId: string, part: unknown): Promise<void> {
    if (!ID_PATTERN.test(partId)) throw new Error("not a part's id");
    await writeJson(this.dir(productionId, "parts", "versions", `${partId}.json`), [...(await this.readVersions(productionId, partId)), part].slice(-PART_VERSIONS));
  }

  readPage(productionId: string, url: string): Promise<unknown> {
    return readJson(this.dir(productionId, "pages", `${shaOf(url)}.json`));
  }

  writePage(productionId: string, url: string, page: { title: string; text: string }): Promise<void> {
    return writeJson(this.dir(productionId, "pages", `${shaOf(url)}.json`), page);
  }

  readTake(productionId: string, fingerprint: string): Promise<unknown> {
    return readJson(this.dir(productionId, "takes", `${fingerprint}.json`));
  }

  writeTake(productionId: string, fingerprint: string, take: unknown): Promise<void> {
    return writeJson(this.dir(productionId, "takes", `${fingerprint}.json`), take);
  }

  readVoice(productionId: string, mediaId: string): Promise<unknown> {
    return DIGEST.test(mediaId) ? readJson(this.dir(productionId, "voices", `${mediaId}.json`)) : Promise.resolve(null);
  }

  writeVoice(productionId: string, mediaId: string, voice: unknown): Promise<void> {
    return writeJson(this.dir(productionId, "voices", `${mediaId}.json`), voice);
  }
}
