/**
 * What Claude can do with the workspace (#630): find, open, look, save, look
 * back, go back, check, read a page, and learn how something is written. The
 * same tools serve a conversation in CreatorBrio and the person's own Claude.
 * They do and measure; what to make, and whether it is good, is Claude's.
 */
import { getBrandById } from "@/lib/brand";
import { brandDisplayName } from "@/lib/brand-display";
import { clock, isRecord, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { ANSWER_CHARS, inputOf, said, text, wordList, words, type Answer, type Tool } from "@/lib/claude-session/tool";
import { readCollectionLibrary } from "@/lib/video/library/read-collection";
import { CollectionStore } from "@/lib/video/media/collections";
import { entriesOf } from "./history";
import { workspaceIndex, type Found } from "./index-of";
import { WORKSPACE } from "./kinds";
import { brands } from "./kinds/brands";
import { titleOf } from "./kinds/films";
import { readPage } from "./page";
import { whereIs } from "./places";
import { history, named, restore, save, type Saved } from "./saving";
import { idOf, KINDS, partsOf, type Desk, type Kind, type KindOf } from "./types";

type WorkspaceTool = Tool<Desk>;

const LIMIT = 10;
const MOST = 50;
const SAID = 20;

const optional = (v: unknown, name: string, most: number): string => {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string" || v.length > most) throw new ToolRefusal(`"${name}" must be text of at most ${most} characters.`);
  return v.trim();
};
const needed = (v: unknown, name: string, most: number): string => {
  const given = optional(v, name, most);
  if (!given) throw new ToolRefusal(`"${name}" is missing.`);
  return given;
};
const list = (v: unknown, name: string, most: number): string[] => {
  if (v === undefined || v === null) return [];
  const given = (typeof v === "string" ? [v] : v) as unknown;
  if (!Array.isArray(given) || given.length > most || !given.every((x) => (typeof x === "string" && x.length <= 300) || typeof x === "number")) throw new ToolRefusal(`"${name}" must be a list of at most ${most} short texts.`);
  return given.map((x) => String(x).trim()).filter(Boolean);
};
const kindOf = (v: unknown): KindOf => {
  const kind = WORKSPACE.get(needed(v, "kind", 40));
  if (!kind) throw new ToolRefusal(`There is no such kind. There are: ${KINDS.join(", ")}.`);
  return kind;
};
/** An object, also when it came as its JSON. */
const contentOf = (v: unknown): Fields => {
  let given = v;
  if (typeof v === "string") {
    try {
      given = JSON.parse(v);
    } catch {
      // It is refused below.
    }
  }
  if (!isRecord(given)) throw new ToolRefusal('"content" must be an object. Ask guide how this kind is written.');
  return given;
};
/** The brand that was named: an id, "none" for every brand, or nothing said. */
async function brandOf(v: unknown): Promise<string | null | undefined> {
  const named = optional(v, "brand", 100).replace(/^brand:/, "");
  if (!named) return undefined;
  if (named === "none") return null;
  if (!(await getBrandById(named))) throw new ToolRefusal(`There is no brand "${named}". Find them with kinds ["brand"].`);
  return named;
}

const GROUPS: Record<Found["group"], string> = { own: "WORK", library: "LIBRARY (to learn from and begin with)", footage: "FOOTAGE" };
const day = (at: string | null): string => (at ? ` · ${at.slice(0, 10)}` : "");

/** Where people in the footage say these words, in order. */
async function spoken({ ctx }: Desk, phrase: string): Promise<string[]> {
  const names = new Map((await ctx.media.list()).map((r) => [r.mediaId, titleOf(r)]));
  const lines: string[] = [];
  for (const collection of await new CollectionStore(ctx.media).list()) {
    const library = await readCollectionLibrary(ctx.media, collection.id);
    for (const hit of library.searchText(phrase, { collectionId: collection.id, limit: SAID - lines.length })) {
      const sentence = library.contextOf(hit.anchor, { sentences: 1 });
      const around = sentence ? [...sentence.before, ...sentence.at, ...sentence.after].map((s) => s.text).join(" ") : hit.text;
      lines.push(`- film:${hit.mediaId} "${names.get(hit.mediaId) ?? ""}" at ${clock(hit.range.inUs)}: ${around}`);
    }
    if (lines.length >= SAID) break;
  }
  return lines;
}

const find: WorkspaceTool = {
  name: "find",
  description: `Search everything CreatorBrio keeps for this person: their work, what they keep to learn from, and their footage with what happens in it. Search before making something, so that what is there is used and nothing is made twice; try other words when the first find little. Without a query it shows what was worked on last. Kinds: ${KINDS.join(", ")}.`,
  input: inputOf({
    query: words("What to look for, in ordinary words."),
    kinds: { type: "array", items: { type: "string", enum: [...KINDS] }, description: "Only these kinds." },
    brand: words("Only what belongs to this brand's id, or to every brand."),
    said: words("Exact words somebody says in the footage; finds where."),
    limit: { type: "number", description: `How many of each group, at most ${MOST}; usually ${LIMIT}.` },
  }),
  doing: (a) => `Searching ${said(a.said) ? `for where "${said(a.said, 60)}" is said` : said(a.query) ? `for "${said(a.query, 60)}"` : "what is there"}`,
  async run(desk, a) {
    const query = optional(a.query, "query", 500);
    const phrase = optional(a.said, "said", 300);
    const kinds = list(a.kinds, "kinds", KINDS.length).map((k) => kindOf(k).kind);
    const limit = Math.min(MOST, Math.max(1, typeof a.limit === "number" && Number.isFinite(a.limit) ? Math.round(a.limit) : LIMIT));
    const lines: string[] = [];
    if (phrase) {
      const hits = await spoken(desk, phrase);
      lines.push("SAID", ...(hits.length > 0 ? hits : ["Nobody says exactly this in footage that can be read now."]), "");
    }
    if (!phrase || query || kinds.length > 0) {
      const found = await workspaceIndex().find(desk.ctx, query, { kinds, brandId: (await brandOf(a.brand)) ?? null, limit });
      for (const { group, items, of } of found) {
        if (of === 0) continue;
        lines.push(`${GROUPS[group]}${of > items.length ? `, ${items.length} of ${of}` : ""}`, ...items.map((i) => `- ${i.id} "${i.name}"${day(i.at)}${i.note ? `: ${i.note}` : ""}`), "");
      }
    }
    const unread = phrase && !query && kinds.length === 0 ? [] : workspaceIndex().unread(kinds);
    const note = unread.length > 0 ? `COULD NOT BE READ just now, so what is missing may be there all the same: ${unread.join(", ")}.` : "";
    return [lines.join("\n").trim() || (note ? "" : "Nothing matches. Try other words, or fewer."), note].filter(Boolean).join("\n\n");
  },
};

const open: WorkspaceTool = {
  name: "open",
  description: "Read something whole by its id: a carousel's slides, a document, a film with its moments, a brand, a design. Also answers the version that a save needs.",
  input: inputOf({ id: words("Its id, as find gives it."), from: { type: "number", description: "Where to read on, for what is longer than one answer." } }, ["id"]),
  doing: (a) => `Opening ${said(a.id, 20).split(":")[0].replaceAll("_", " ")}`,
  async run(desk, a) {
    const { kind, own } = named(needed(a.id, "id", 400), WORKSPACE);
    const id = idOf(kind.kind, own);
    // Its version first: what changes while it is read makes the save stale, never silent.
    const state = await kind.save?.state(desk, own);
    const opened = await kind.open(desk, own);
    if (!opened) throw new ToolRefusal(`There is no ${id} any more.`);
    const from = typeof a.from === "number" && a.from > 0 ? Math.floor(a.from) : 0;
    const part = opened.text.slice(from, from + ANSWER_CHARS);
    const made = from === 0 ? (await entriesOf(id)).at(-1) : undefined;
    const head = [
      `${id} "${opened.name}"`,
      ...(state ? [`version ${state.version} (the base for a save)${state.brandId ? `, brand:${state.brandId} (guide with it gives its rules and lessons)` : ", for every brand"}`] : []),
      ...(made?.from.length ? [`made from ${made.from.join(", ")}`] : []),
    ];
    const rest = opened.text.length - from - part.length;
    const body = `${head.join("\n")}\n\n${part}${rest > 0 ? `\n\n[${rest} characters more: open it with from ${from + part.length}]` : ""}`;
    return opened.blocks?.length && from === 0 ? [text(body), ...opened.blocks] : body;
  },
};

const look: WorkspaceTool = {
  name: "look",
  description: `See something as the person sees it: slides, a thumbnail, a picture, a graphic at its moments, frames of a film. Look at what you made before you call it done.`,
  input: inputOf({ id: words("Its id."), at: wordList('Only these: slides by number ["1", "3"], a graphic by seconds ["0.5"], a film or moment by time ["12:34.5"].') }, ["id"]),
  doing: (a) => `Looking at ${said(a.id, 20).split(":")[0].replaceAll("_", " ")}`,
  async run(desk, a) {
    const { kind, own } = named(needed(a.id, "id", 400), WORKSPACE);
    if (!kind.look) throw new ToolRefusal(`A ${kind.kind} has nothing to look at; open it.`);
    const blocks = await kind.look(desk, own, { at: list(a.at, "at", 24) });
    if (!blocks || blocks.length === 0) throw new ToolRefusal(`There is no ${idOf(kind.kind, own)} to look at.`);
    return blocks;
  },
};

/** Which brand a saved thing came under: some always have one, whatever was asked for. */
async function under(brandId: string | null): Promise<string> {
  const brand = brandId === null ? null : await getBrandById(brandId);
  return brandId === null ? "for every brand" : `under brand:${brandId}${brand ? ` "${brandDisplayName(brand)}"` : ""}`;
}

const told = async (desk: Desk, kind: KindOf, { id, version, state, same }: Saved): Promise<string> => {
  const findings = (await kind.save?.findings?.(desk, state.content).catch(() => [])) ?? [];
  return [same ? `${id} was like this already; nothing changed.` : `Saved ${id} "${state.name}", version ${version}. It is ${await under(state.brandId)}; the person finds it in CreatorBrio under ${whereIs(kind.kind)}.`, ...(findings.length > 0 ? ["Measured in it:", ...findings] : [])].join("\n");
};

const saveTool: WorkspaceTool = {
  name: "save",
  description:
    "Keep new work, or change what is there; the person finds it in CreatorBrio. Every save is a version that can be gone back to. For something new give its kind; to change something give its id, the version you opened as base, and only the content that changes. Ask guide first how a kind is written. If it was changed since you opened it nothing is saved and you get what it is now.",
  changes: true,
  input: inputOf(
    {
      kind: { type: "string", enum: [...WORKSPACE.values()].filter((k) => k.save).map((k) => k.kind), description: "For something new." },
      id: words("To change something: its id."),
      base: words("To change something: the version you opened."),
      content: { type: "object", description: "What it is, as guide says for its kind." },
      reason: words("In a few words, what this version is or why it changed."),
      made_from: wordList("Ids or addresses of what it was made from, so that this can be seen later."),
      brand: words('For something new: the brand\'s id it is for, or "none" for every brand. Usually the brand being worked for.'),
    },
    ["content", "reason"]
  ),
  doing: (a) => `Saving: ${said(a.reason, 90) || "its work"}`,
  async run(desk, a) {
    const reason = needed(a.reason, "reason", 400);
    const from = list(a.made_from, "made_from", 50);
    const content = contentOf(a.content);
    if ((a.id === undefined) === (a.kind === undefined)) throw new ToolRefusal('Give a "kind" for something new, or an "id" to change what is there.');
    if (a.id !== undefined) {
      const { kind, own } = named(needed(a.id, "id", 400), WORKSPACE);
      if (a.brand !== undefined) throw new ToolRefusal('The brand of something is chosen when it is made; leave "brand" out.');
      return told(desk, kind, await save(desk, kind, own, content, { base: optional(a.base, "base", 80) || null, reason, from, brandId: null }));
    }
    const kind = kindOf(a.kind);
    const brand = await brandOf(a.brand);
    return told(desk, kind, await save(desk, kind, null, content, { base: null, reason, from, brandId: brand === undefined ? desk.brandId : brand }));
  },
};

const historyTool: WorkspaceTool = {
  name: "history",
  description: "The versions of something: who made each, when, why and from what.",
  input: inputOf({ id: words("Its id.") }, ["id"]),
  doing: () => "Looking at earlier versions",
  async run(desk, a) {
    const { kind, own } = named(needed(a.id, "id", 400), WORKSPACE);
    const { now, entries } = await history(desk, kind, own);
    return [`${idOf(kind.kind, own)} "${now.name}" is at version ${now.version}.`, ...entries.map((e) => `- ${e.version}${e.at ? ` ${e.at.slice(0, 16).replace("T", " ")}` : ""}${e.by ? `, ${e.by === "you" ? "the person" : e.by}` : ""}${e.reason ? `: ${e.reason}` : ""}${e.from.length > 0 ? ` (from ${e.from.join(", ")})` : ""}`)].join("\n");
  },
};

const restoreTool: WorkspaceTool = {
  name: "restore",
  description: "Make an earlier version the present one. What is there now stays in the history.",
  changes: true,
  input: inputOf({ id: words("Its id."), version: words("The version, as history gives it."), reason: words("Why.") }, ["id", "version"]),
  doing: () => "Going back to an earlier version",
  async run(desk, a) {
    const { kind, own } = named(needed(a.id, "id", 400), WORKSPACE);
    return told(desk, kind, await restore(desk, kind, own, needed(a.version, "version", 80), optional(a.reason, "reason", 400)));
  },
};

const check: WorkspaceTool = {
  name: "check",
  description: "Try a content without saving it: whether it can be used, what is measured in it, and how it looks.",
  input: inputOf({ kind: words("For something new."), id: words("Or what it would change."), content: { type: "object", description: "As for save." }, at: wordList("Only these parts, as for look.") }, ["content"]),
  doing: () => "Trying something out",
  async run(desk, a) {
    if ((a.id === undefined) === (a.kind === undefined)) throw new ToolRefusal('Give a "kind" or an "id".');
    const { kind, own } = a.id !== undefined ? named(needed(a.id, "id", 400), WORKSPACE) : { kind: kindOf(a.kind), own: null };
    if (!kind.save) throw new ToolRefusal(`A ${kind.kind} cannot be saved from here; it can only be read.`);
    const now = own === null ? null : await kind.save.state(desk, own);
    if (own !== null && !now) throw new ToolRefusal(`There is no ${idOf(kind.kind, own)} any more.`);
    const content = await kind.save.complete(desk, contentOf(a.content), now, own);
    const findings = (await kind.save.findings?.(desk, content)) ?? [];
    const answer = [text(["It can be saved as it is; nothing was saved yet.", ...(findings.length > 0 ? ["Measured in it:", ...findings] : [])].join("\n"))];
    return kind.draw ? [...answer, ...(await kind.draw(desk, content, { at: list(a.at, "at", 24) }))] : answer;
  },
};

const readPageTool: WorkspaceTool = {
  name: "read_page",
  description: "Read a public page or picture on the web by its address, on any site. When a page shows programs little, you get what it says of itself and its preview picture, and are told so.",
  input: inputOf({ address: words("The whole address."), links: { type: "boolean", description: "Also where the page links to." } }, ["address"]),
  doing: (a) => {
    const address = said(a.address, 2_000);
    return `Reading ${URL.canParse(address) ? new URL(address).hostname : "a page"}`;
  },
  async run(desk, a): Promise<Answer> {
    const address = needed(a.address, "address", 2_000);
    desk.address(address);
    return readPage(address, { links: a.links === true, found: (addresses) => desk.found?.(addresses) }, desk.signal);
  },
};

const guide: WorkspaceTool = {
  name: "guide",
  description: "What kinds of things there are and how many, or, with a kind, how its content is written for save, with all that is settled for the brand it is for: its colours, type, rules and lessons.",
  input: inputOf({ kind: { type: "string", enum: [...KINDS] }, brand: words("The brand it will be for, when it is not the one being worked for.") }),
  doing: () => null,
  async run(desk, a) {
    if (a.kind === undefined) {
      const counts = await workspaceIndex().counts(desk.ctx);
      const unread = workspaceIndex().unread([]);
      return [...WORKSPACE.values()].map((k) => `- ${k.kind} (${unread.includes(k.kind) ? "could not be read just now" : (counts.get(k.kind as Kind) ?? 0)})${k.save ? ", can be saved" : ""}: ${k.what}`).join("\n");
    }
    const kind = kindOf(a.kind);
    if (!kind.save) return `${kind.what} It can be found${kind.look ? ", opened and looked at" : " and opened"}, and is not saved from here.`;
    const named = await brandOf(a.brand);
    const brandId = named === undefined ? desk.brandId : named;
    const brand = brandId === null ? null : await brands.open(desk, brandId);
    const rules = brand ? `\n\nThe brand it is for, "${brand.name}" (brand:${brandId}):\n${brand.text}` : "\n\nNo brand was named. When it is for one, ask again with that brand, for its colours, type, rules and lessons.";
    return `${kind.what}\n\n${await kind.save.guide({ ...desk, brandId })}${rules}`;
  },
};

export const WORKSPACE_TOOLS: readonly WorkspaceTool[] = [find, open, look, saveTool, historyTool, restoreTool, check, readPageTool, guide];

/** What the saves of a call answered with, for showing the person what was made. */
export const savedId = (answer: Answer): string | null => {
  const words = typeof answer === "string" ? answer : answer[0]?.type === "text" ? answer[0].text : "";
  const id = /^Saved (\S+) "/.exec(words)?.[1];
  return id && partsOf(id) ? id : null;
};
