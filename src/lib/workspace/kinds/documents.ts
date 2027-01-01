/**
 * Words the workspace keeps: documents, scripts, research and what was learned
 * that is worth knowing next time. One file for each under
 * `data/workspace/documents/`. They are the only kind the workspace owns itself.
 */
import { randomUUID } from "node:crypto";
import { Reading, ToolRefusal, isRecord, type Fields } from "@/lib/claude-session/read";
import { listData, mutateData, readDataSafe, removeData } from "@/lib/data";
import { versionOf } from "../history";
import { stampOf } from "../stamps";
import { item, Stale, type KindOf, type Savable } from "../types";

const FOLDER = "workspace/documents";
const ID = /^doc-[0-9a-f-]{36}$/;
export const DOCUMENT_TYPES = ["document", "script", "research", "knowledge"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
const MAX_TEXT = 400_000;
const MAX_NAME = 160;

export interface WorkspaceDocument {
  format: 1;
  id: string;
  name: string;
  type: DocumentType;
  /** The brand it is for; null for every brand. */
  brandId: string | null;
  text: string;
  createdAt: string;
  updatedAt: string;
}
type Content = Pick<WorkspaceDocument, "name" | "type" | "text">;

const fileOf = (id: string): string | null => (ID.test(id) ? `${FOLDER}/${id}.json` : null);

export async function readDocument(id: string): Promise<WorkspaceDocument | null> {
  const file = fileOf(id);
  return file ? readDataSafe<WorkspaceDocument | null>(file, null) : null;
}

/** Every document that can be read, the newest first; a damaged file hides one. */
export async function listDocuments(): Promise<WorkspaceDocument[]> {
  const read = await Promise.all((await listData(FOLDER)).map((file) => readDataSafe<WorkspaceDocument | null>(file, null).catch(() => (console.error("[workspace] document_unreadable", { file }), null))));
  return read.filter((d) => d !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const contentOf = ({ name, type, text }: WorkspaceDocument): Content => ({ name, type, text });

/** Every `{ old, new }` in a text, where `old` is there exactly once. */
function edited(text: string, edits: readonly unknown[]): string {
  return edits.reduce<string>((now, edit, i) => {
    if (!isRecord(edit) || typeof edit.old !== "string" || edit.old === "" || typeof edit.new !== "string") throw new ToolRefusal(`Nothing was saved. edits[${i}] needs "old" and "new".`);
    const at = now.indexOf(edit.old);
    if (at < 0 || now.indexOf(edit.old, at + 1) >= 0) throw new ToolRefusal(`Nothing was saved. The "old" of edits[${i}] is ${at < 0 ? "not in the text" : "in the text more than once"}; copy more of what is around it.`);
    return now.slice(0, at) + edit.new + now.slice(at + edit.old.length);
  }, text);
}

const save: Savable<Content> = {
  guide: async () => `{ "name": "...", "type": "document" | "script" | "research" | "knowledge", "text": "Markdown" }
- "script": words to be spoken or filmed. "research": what was found, with its sources as links. "knowledge": something learned that should be known next time, such as what this person likes or how something works here; keep each short, name it by what it says, and bring an existing one up to date rather than adding another.
- To change one, give only the fields that change. For a long text give "edits": [ { "old": "exact words that are there once", "new": "..." } ] instead of "text".
- Name a brand when it holds for one brand only.`,
  async state(_desk, id) {
    const doc = await readDocument(id);
    return doc && { version: versionOf(contentOf(doc)), name: doc.name, brandId: doc.brandId, content: contentOf(doc) };
  },
  async complete(_desk, given: Fields, now) {
    const r = new Reading();
    const o = r.object(given, "content", ["name", "type", "text", "edits"]);
    const name = o.name === undefined && now ? now.content.name : r.text(o, "name", "content", MAX_NAME);
    const type = r.oneOf(o, "type", "content", DOCUMENT_TYPES) ?? now?.content.type ?? "document";
    const edits = r.list(o, "edits", "content", 100);
    if (edits.length > 0 && !now) r.problem("content.edits", "only change a document that is there; give the text");
    if (o.text === undefined && !now) r.problem("content.text", "is missing");
    if (o.text !== undefined && typeof o.text !== "string") r.problem("content.text", "must be text");
    r.done();
    const text = edited(typeof o.text === "string" ? o.text.replace(/\r\n?/g, "\n") : (now?.content.text ?? ""), edits);
    if (text.trim() === "" || text.length > MAX_TEXT) throw new ToolRefusal(`Nothing was saved. The text must have from 1 to ${MAX_TEXT} characters.`);
    return { name, type, text };
  },
  async write(_desk, id, content, { expected, brandId }) {
    const at = new Date().toISOString();
    if (id === null) {
      const made: WorkspaceDocument = { format: 1, id: `doc-${randomUUID()}`, ...content, brandId, createdAt: at, updatedAt: at };
      await mutateData<WorkspaceDocument, void>(fileOf(made.id)!, () => made, () => undefined);
      return made.id;
    }
    await mutateData<WorkspaceDocument | Record<string, never>, void>(fileOf(id)!, () => ({}), (doc) => {
      if (!("id" in doc) || versionOf(contentOf(doc as WorkspaceDocument)) !== expected) throw new Stale();
      Object.assign(doc, content, { updatedAt: at });
    });
    return id;
  },
};

export const documents: KindOf = {
  kind: "document",
  what: "Words: documents, scripts, research, and knowledge worth having next time.",
  stamp: () => stampOf(`${FOLDER}/`),
  items: async () => (await listDocuments()).map((d) => item("document", d.id, { name: d.name, note: `${d.type}: ${d.text.slice(0, 300)}`, text: d.text, brandId: d.brandId, at: d.updatedAt })),
  async open(_desk, id) {
    const doc = await readDocument(id);
    return doc && { name: doc.name, text: `type: ${doc.type}\n\n${doc.text}` };
  },
  save,
  remove: async (id) => (fileOf(id) ? removeData(fileOf(id)!) : false),
};
