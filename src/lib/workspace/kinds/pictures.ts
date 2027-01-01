/** Pictures kept for any work. Each is an upload, so a slide shows it by its address; what they show is in `data/workspace/pictures.json`. */
import { readFile, stat } from "node:fs/promises";
import { Reading, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { mutateData, readDataSafe } from "@/lib/data";
import { keepUploadedImage } from "@/lib/keep-upload";
import { readPublic } from "@/lib/source-retrieval";
import { readUpload } from "@/lib/upload-files";
import { one } from "../drawing";
import { named } from "../saving";
import { stampOf } from "../stamps";
import { item, type Desk, type KindOf, type Savable } from "../types";

const FILE = "workspace/pictures.json";
/** Large enough to fill a 1920-pixel canvas and come closer. */
const LONGEST = 2_160;
const MAX_BYTES = 40 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];

export interface KeptPicture {
  /** The upload it is. */
  id: string;
  name: string;
  /** What it shows, and what it is good for. */
  note: string;
  brandId: string | null;
  width: number;
  height: number;
  /** Where it came from, in words: an address, or what it was taken from. */
  source: string;
  at: string;
}

export const listPictures = async (): Promise<KeptPicture[]> => (await readDataSafe<{ items: KeptPicture[] }>(FILE, { items: [] })).items;
const find = async (id: string): Promise<KeptPicture | null> => (await listPictures()).find((p) => p.id === id) ?? null;
const bytesOf = async (id: string): Promise<Buffer | null> => (await readUpload([`${id}.png`]))?.bytes ?? null;

/** The bytes of a picture from the web, a file or anything the workspace has. */
export async function fetchPicture(desk: Desk, kinds: ReadonlyMap<string, KindOf>, from: { address?: string; file?: string; item?: string; at?: string }): Promise<{ bytes: Buffer; source: string }> {
  if (from.address) {
    desk.address(from.address);
    const read = await readPublic(from.address, { types: TYPES, maxBytes: MAX_BYTES, timeoutMs: 30_000 }, desk.signal);
    if (!read.ok || read.file.status !== 200 || read.file.body.length === 0) throw new ToolRefusal(`There is no picture to be had at that address (${read.ok ? (read.file.status !== 200 ? `it answered ${read.file.status}` : `it is ${read.file.contentType || "of no type"}`) : read.reason.replaceAll("_", " ")}).`);
    return { bytes: read.file.body, source: from.address };
  }
  if (from.file) {
    const file = await desk.file(from.file);
    const size = await stat(file).then((s) => (s.isFile() ? s.size : -1), () => -1);
    if (size < 0 || size > MAX_BYTES) throw new ToolRefusal(size < 0 ? `There is no file "${from.file}".` : "That file is too large for a picture.");
    return { bytes: await readFile(file), source: from.file.split("/").pop()! };
  }
  const { kind, own } = named(from.item ?? "", kinds);
  const got = await kind.picture?.(desk, own, from.at ?? null);
  if (!got) throw new ToolRefusal(kind.picture ? `${from.item} has no such picture.` : `A ${kind.kind} is not a picture.`);
  return { bytes: got.bytes, source: `${got.name} (${from.item}${from.at ? `, ${from.at}` : ""})` };
}

interface Content {
  name: string;
  note: string;
  source: string;
  address: string;
  /** Only until it is written. */
  bytes?: Buffer;
}

export const pictures = (kinds: ReadonlyMap<string, KindOf>): KindOf => {
  const save: Savable<Content> = {
    guide: async () => `{ "name": "...", "note": "what it shows and what it is good for", and one of: "address": "https://...", "file": "name.png", or "item": "moment:..." with "at": which of its pictures or what time }
- It is kept at up to ${LONGEST} pixels and gets an address that slides use. JPEG, PNG and WebP. Opening it gives the address.
- A film's picture: "item": "film:..." with "at": "12:34.5", or a moment with the number of one of its pictures. A finished thumbnail or a slide can become a picture too.
- A picture never changes; only its name and note do. Save another one instead.`,
    async state(_desk, id) {
      const p = await find(id);
      return p && { version: "1", name: p.name, brandId: p.brandId, content: { name: p.name, note: p.note, source: p.source, address: `/uploads/${p.id}.png` } };
    },
    async complete(desk, given: Fields, now) {
      const r = new Reading();
      const o = r.object(given, "content", ["name", "note", "address", "file", "item", "at"]);
      const ways = ["address", "file", "item"].filter((k) => o[k] !== undefined);
      if (now) r.problem("content", "cannot change a picture; save another one");
      else if (ways.length !== 1) r.problem("content", "needs one of address, file or item");
      const name = r.text(o, "name", "content", 160);
      const note = r.text(o, "note", "content", 1_000, false);
      const of = (key: string) => (o[key] === undefined ? undefined : r.text(o, key, "content", 2_000));
      const from = { address: of("address"), file: of("file"), item: of("item"), at: of("at") };
      r.done();
      const { bytes, source } = await fetchPicture(desk, kinds, from);
      return { name, note, source, address: "", bytes };
    },
    async write(_desk, id, content, { brandId }) {
      if (id !== null || !content.bytes) throw new ToolRefusal("A picture stays as it is; save another one.");
      const kept = await keepUploadedImage(content.bytes, LONGEST).catch(() => {
        throw new ToolRefusal("Nothing was saved. That is not a picture that can be read.");
      });
      await mutateData<{ items: KeptPicture[] }, void>(FILE, () => ({ items: [] }), ({ items }) => void items.push({ id: kept.id, name: content.name, note: content.note, brandId, width: kept.width, height: kept.height, source: content.source, at: new Date().toISOString() }));
      return kept.id;
    },
  };
  return {
    kind: "picture",
    what: "Pictures kept for any work.",
    stamp: () => stampOf(FILE),
    items: async () => (await listPictures()).map((p) => item("picture", p.id, { name: p.name, note: `${p.note} ${p.width} by ${p.height}`, text: p.source, brandId: p.brandId, at: p.at })),
    async open(_desk, id) {
      const p = await find(id);
      const bytes = p && (await bytesOf(id));
      return p && { name: p.name, text: `address: /uploads/${p.id}.png\n${p.width} by ${p.height} pixels\n${p.note}\nfrom: ${p.source}${bytes ? "" : "\nIts file is not there any more."}`, blocks: bytes ? [await one(bytes)] : [] };
    },
    async look(_desk, id) {
      const bytes = (await find(id)) && (await bytesOf(id));
      return bytes && [await one(bytes)];
    },
    async picture(_desk, id) {
      const p = await find(id);
      const bytes = p && (await bytesOf(id));
      return bytes ? { bytes, name: p.name } : null;
    },
    save,
    // Its file stays: a slide may show it.
    remove: (id) =>
      mutateData<{ items: KeptPicture[] }, boolean>(FILE, () => ({ items: [] }), (kept) => {
        const before = kept.items.length;
        kept.items = kept.items.filter((p) => p.id !== id);
        return kept.items.length < before;
      }),
  };
};
