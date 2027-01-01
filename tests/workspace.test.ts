/**
 * The workspace as the person's own Claude reaches it (#630): through the real
 * MCP route with a key made in Settings, over the real stores in a folder of
 * their own. What is drawn in a browser is tested in `workspace-drawn.test.ts`.
 */
import { mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBrand, getBrandById } from "@/lib/brand";
import { createCarousel, getCarousel, updateSlide } from "@/lib/carousels";
import { beginGeneration } from "@/lib/generation-status";
import { STARTERS } from "@/lib/video/motion/starters";
import { DEFAULT_BRAND } from "@/types/brand";
import { restartApi } from "./helpers/api-contexts";
import { mcpClient } from "./helpers/mcp-client";
import { analysedFilm, filmCollection, objectDir, sceneMediaId, SHOTS_A } from "./helpers/scene-fixtures";
import { storedMoment, STORY, understoodFilm } from "./helpers/understanding-fixtures";

const ORIGIN = "http://127.0.0.1:3000";
const MCP = `${ORIGIN}/api/workspace/mcp`;
type Route = (request: Request) => Promise<Response>;
let workdir: string;
let dataDir: string;
let originalCwd: string;
let post: Route;
let connection: { GET: Route; POST: Route; DELETE: Route };
let claude: ReturnType<typeof mcpClient>;
let brandId: string;

const page = (handler: Route, method: string, headers: Record<string, string> = {}) => handler(new Request(`${ORIGIN}/api/workspace/connection`, { method, headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { origin: ORIGIN }), ...headers } }));
const newKey = async (): Promise<string> => /Bearer (cbws_[0-9a-f]{64})"/.exec(((await (await page(connection.POST, "POST")).json()) as { command: string }).command)![1];
/** The id and version a save answered with. */
const saved = ({ text }: { text: string }) => {
  const [, id, version] = /^Saved (\S+) ".*", version (\S+)\./.exec(text) ?? [];
  if (!id) throw new Error(text);
  return { id, version };
};

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-workspace-")));
  dataDir = path.join(workdir, "data");
  process.chdir(workdir);
  ({ POST: post } = (await import("@/app/api/workspace/mcp/route")) as { POST: Route });
  connection = (await import("@/app/api/workspace/connection/route")) as typeof connection;
  brandId = (await createBrand({ ...DEFAULT_BRAND, name: "Tidewater", styleKeywords: ["quiet"] })).id;
  claude = mcpClient(post, MCP, await newKey());
});

afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

describe("who may use it", () => {
  it("answers only its own key, and a new key ends the old one", async () => {
    const first = await newKey();
    const second = await newKey();
    for (const [key, status] of [[null, 401], [first, 401], [`cbws_${"0".repeat(64)}`, 401], [second, 200]] as const) {
      expect((await mcpClient(post, MCP, key).send("tools/list")).status).toBe(status);
    }
    expect((await mcpClient(post, MCP, second, { origin: "https://elsewhere.example" }).send("tools/list")).status).toBe(403);
    expect((await mcpClient(post, MCP, second, { host: "elsewhere.example" }).send("tools/list")).status).toBe(403);
    claude = mcpClient(post, MCP, second);
  });

  it("shows the key once, keeps only its hash, and says when it was used", async () => {
    const view = (await (await page(connection.GET, "GET")).json()) as Record<string, unknown>;
    expect(view).toMatchObject({ connected: true, usedAt: expect.any(String) });
    expect(JSON.stringify(view)).not.toContain("cbws_");
    expect(await readFile(path.join(dataDir, "workspace", "connection.json"), "utf-8")).not.toContain("cbws_");
    expect((await page(connection.POST, "POST", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await page(connection.POST, "POST", { "x-creatorbrio-request": "" })).status).toBe(401);
  });

  it("is over when the person ends it", async () => {
    await page(connection.DELETE, "DELETE");
    expect((await claude.send("tools/list")).status).toBe(401);
    claude = mcpClient(post, MCP, await newKey());
    const { result } = (await (await claude.send("tools/list")).json()) as { result: { tools: { name: string }[] } };
    expect(result.tools.map((t) => t.name)).toEqual(["find", "open", "look", "save", "history", "restore", "check", "read_page", "guide"]);
  });
});

describe("words", () => {
  it("are found, opened, changed and gone back to, with every state kept", async () => {
    const made = saved(await claude.call("save", { kind: "document", content: { name: "Opening lines", type: "script", text: "The tide waits.\n\nNobody asked it to." }, reason: "First draft", made_from: [`brand:${brandId}`], brand: brandId }));
    expect((await claude.call("find", { query: "tides waiting" })).text).toContain(`${made.id} "Opening lines"`);
    const opened = (await claude.call("open", { id: made.id })).text;
    expect(opened).toContain(`version ${made.version}`);
    expect(opened).toContain(`made from brand:${brandId}`);
    expect(opened).toContain("Nobody asked it to.");

    const next = saved(await claude.call("save", { id: made.id, base: made.version, content: { edits: [{ old: "Nobody asked it to.", new: "It was told to." }] }, reason: "Shorter" }));
    expect(next.id).toBe(made.id);
    const stale = await claude.call("save", { id: made.id, base: made.version, content: { name: "Mine" }, reason: "Unaware" });
    expect(stale.refused).toBe(true);
    expect(stale.text).toContain("It was told to.");
    expect(stale.text).toContain(next.version);

    const log = (await claude.call("history", { id: made.id })).text;
    expect(log).toMatch(/your own Claude: First draft \(from brand:/);
    expect(log).toContain("your own Claude: Shorter");
    saved(await claude.call("restore", { id: made.id, version: made.version }));
    expect((await claude.call("open", { id: made.id })).text).toContain("Nobody asked it to.");
    expect((await claude.call("history", { id: made.id })).text).toContain(next.version);
  });

  it("refuse an edit that names no one place, and a save without a base", async () => {
    const { id, version } = saved(await claude.call("save", { kind: "document", content: { name: "Twice", text: "one two one" }, reason: "x" }));
    for (const old of ["one", "three"]) expect((await claude.call("save", { id, base: version, content: { edits: [{ old, new: "-" }] }, reason: "x" })).refused).toBe(true);
    expect((await claude.call("save", { id, content: { text: "other" }, reason: "x" })).text).toContain("name the version you opened as base");
    expect((await claude.call("open", { id })).text).toContain("one two one");
  });

  it("let only one of two saves from the same state through", async () => {
    const { id, version } = saved(await claude.call("save", { kind: "document", content: { name: "Race", text: "start" }, reason: "x" }));
    const both = await Promise.all(["left", "right"].map((text) => claude.call("save", { id, base: version, content: { text }, reason: text })));
    expect(both.filter((a) => a.refused)).toHaveLength(1);
  });
});

describe("carousels", () => {
  const slide = (words: string) => `<div style="color:#111">${words}</div>`;

  it("are made whole, then changed slide by slide, and the app's own undo still works", async () => {
    const made = saved(await claude.call("save", { kind: "carousel", brand: brandId, content: { name: "Low water", slides: [{ html: slide("One"), notes: "hook" }, { html: slide("Two") }, { html: slide("Three") }], hashtags: ["tide"] }, reason: "First" }));
    const own = made.id.slice("carousel:".length);
    const before = (await getCarousel(own))!;
    expect(before).toMatchObject({ name: "Low water", brandId, aspectRatio: "4:5", hashtags: ["tide"] });
    const [one, two, three] = before.slides.map((s) => s.id);

    const next = saved(await claude.call("save", { id: made.id, base: made.version, content: { slides: [{ id: three }, { id: one, html: slide("One, better") }, { html: slide("New") }] }, reason: "Order" }));
    const after = (await getCarousel(own))!;
    expect(after.slides.map((s) => s.order)).toEqual([0, 1, 2]);
    expect(after.slides.map((s) => s.id).slice(0, 2)).toEqual([three, one]);
    expect(after.slides[1]).toMatchObject({ html: slide("One, better"), previousVersions: [slide("One")], notes: "hook" });
    expect(after.slides.some((s) => s.id === two)).toBe(false);

    saved(await claude.call("restore", { id: made.id, version: made.version }));
    expect((await getCarousel(own))!.slides.map((s) => s.html)).toEqual([slide("One"), slide("Two"), slide("Three")]);
    expect(next.version).not.toBe(made.version);
  });

  it("never lose what the person did meanwhile", async () => {
    const carousel = await createCarousel("By hand", "1:1");
    const id = `carousel:${carousel.id}`;
    const first = saved(await claude.call("save", { id, base: /version (\S+)/.exec((await claude.call("open", { id })).text)![1], content: { slides: [{ html: slide("Draft") }] }, reason: "x" }));
    const [only] = (await getCarousel(carousel.id))!.slides;
    await updateSlide(carousel.id, only.id, { html: slide("The person's") });
    const refused = await claude.call("save", { id, base: first.version, content: { slides: [{ id: only.id, html: slide("Claude's") }] }, reason: "x" });
    expect(refused.refused).toBe(true);
    expect(refused.text).toContain("The person's");
    const now = /now at version (\S+):/.exec(refused.text)![1];
    saved(await claude.call("save", { id, base: now, content: { slides: [{ id: only.id, html: slide("Both") }] }, reason: "x" }));
    const log = (await claude.call("history", { id })).text;
    expect(log).toContain("changed in the app");
    saved(await claude.call("restore", { id, version: now }));
    expect((await getCarousel(carousel.id))!.slides[0].html).toBe(slide("The person's"));
  });

  it("refuse what cannot be shown, and a save while the app designs", async () => {
    for (const [content, why] of [
      [{ name: "x", slides: [{ html: "<script>1</script>" }] }, "no script"],
      [{ name: "x", slides: Array.from({ length: 21 }, () => ({ html: slide("x") })) }, "at most 20"],
      [{ name: "x", format: "reel-cover", size: "1:1", slides: [{ html: slide("x") }] }, "content.size"],
      [{ name: "x", slides: [{ id: "nope", html: slide("x") }] }, "not a slide of this carousel"],
      [{ name: "x", slides: [] }, "at least one slide"],
      [{ name: "x", slides: [{ html: slide("x") }], colour: "red" }, 'has no "colour"'],
    ] as const) {
      const answer = await claude.call("save", { kind: "carousel", content, reason: "x" });
      expect(answer.refused).toBe(true);
      expect(answer.text).toContain(why);
    }
    const { id } = await createCarousel("Busy", "4:5");
    const version = /version (\S+)/.exec((await claude.call("open", { id: `carousel:${id}` })).text)![1];
    const run = beginGeneration(id)!;
    try {
      expect((await claude.call("save", { id: `carousel:${id}`, base: version, content: { slides: [{ html: slide("x") }] }, reason: "x" })).text).toContain("is designing this carousel just now");
    } finally {
      await run.end("not-started");
    }
  });
});

describe("pictures, graphics, techniques, lessons", () => {
  it("keeps a picture as an upload that slides can show, and refuses a file that is none", async () => {
    const file = path.join(workdir, "shore.jpg");
    await writeFile(file, await sharp({ create: { width: 400, height: 300, channels: 3, background: "#336699" } }).jpeg().toBuffer());
    const { id } = saved(await claude.call("save", { kind: "picture", content: { name: "The shore", note: "calm water", file }, reason: "For covers" }));
    const opened = await claude.call("open", { id });
    const address = /address: (\/uploads\/[\w-]+\.png)/.exec(opened.text)![1];
    expect((await sharp(path.join(workdir, "public", address)).metadata()).width).toBe(400);
    expect(opened.blocks.some((b) => b.type === "image")).toBe(true);
    expect((await claude.call("find", { query: "calm water", kinds: ["picture"] })).text).toContain(id);
    await writeFile(path.join(workdir, "secret.txt"), "words that are not a picture");
    const refused = await claude.call("save", { kind: "picture", content: { name: "x", file: path.join(workdir, "secret.txt") }, reason: "x" });
    expect(refused).toMatchObject({ refused: true });
    expect(refused.text).not.toContain("words that are not");
  });

  it("changes a graphic by naming places in it, and says when there is no such place", async () => {
    const starter = STARTERS[0];
    const content = { name: "My title", description: "A title", category: "title", design: starter.design };
    const made = saved(await claude.call("save", { kind: "graphic", brand: "none", content, reason: "First" }));
    const next = saved(await claude.call("save", { id: made.id, base: made.version, content: { edits: [{ at: "design/duration", to: starter.design.duration + 1 }] }, reason: "Slower" }));
    expect((await claude.call("open", { id: made.id })).text).toContain(`"duration":${starter.design.duration + 1}`);
    expect((await claude.call("save", { id: made.id, base: next.version, content: { edits: [{ at: "design/layers/99/opacity", to: 1 }] }, reason: "x" })).text).toContain("no place");
    expect((await claude.call("save", { kind: "graphic", content: { ...content, design: { layers: "none" } }, reason: "x" })).text).toContain("cannot be drawn");
    saved(await claude.call("restore", { id: made.id, version: made.version }));
    expect((await claude.call("open", { id: made.id })).text).toContain(`"duration":${starter.design.duration}`);
  });

  it("keeps a technique and a brand's lesson", async () => {
    const technique = saved(await claude.call("save", { kind: "technique", content: { name: "Breath before the cut", area: "editing", summary: "Holds a beat", purpose: "Lets a line land", steps: ["Hold 0.5 s"] }, reason: "Seen twice" }));
    expect((await claude.call("find", { query: "hold a beat before cutting" })).text).toContain(technique.id);
    const lesson = saved(await claude.call("save", { kind: "lesson", brand: brandId, content: { text: "Say the year only once" }, reason: "The person asked" }));
    expect((await getBrandById(brandId))!.playbook!.lessons![0].text).toBe("Say the year only once");
    expect((await claude.call("open", { id: `brand:${brandId}` })).text).toContain(lesson.id);
    expect((await claude.call("save", { kind: "lesson", brand: "none", content: { text: "x" }, reason: "x" })).text).toContain("Name the brand");
    expect((await claude.call("save", { id: `brand:${brandId}`, base: "1", content: {}, reason: "x" })).text).toContain("can only be read");
  });
});

describe("footage", () => {
  const FILM = sceneMediaId(1);
  const story = { ...STORY, themes: [{ name: "Leaving", note: "What is left behind at the bridge", moments: ["m0001"] }] } as unknown as typeof STORY;

  it("is found by what happens and by what is said", async () => {
    await analysedFilm(dataDir, FILM, SHOTS_A);
    await filmCollection(dataDir, [FILM]);
    await understoodFilm(dataDir, FILM, SHOTS_A, [storedMoment(SHOTS_A, 1, 0, 1), storedMoment(SHOTS_A, 2, 2, 3, { place: "a laboratory", seen: "A machine hums in the dark." })], story);
    const found = (await claude.call("find", { query: "humming machine" })).text;
    expect(found).toContain(`moment:${FILM}/m0002`);
    expect((await claude.call("find", { said: "ready the laser" })).text).toContain(`film:${FILM}`);
    const moment = (await claude.call("open", { id: `moment:${FILM}/m0002` })).text;
    expect(moment).toContain("a laboratory");
    expect((await claude.call("open", { id: `film:${FILM}` })).text).toContain(`moment:${FILM}/m0001`);
    expect((await claude.call("find", { query: "left behind", kinds: ["story"] })).text).toContain(`story:${FILM}/themes/0`);
  });

  it("is still found while its drive is away, and says so", async () => {
    const dir = objectDir(dataDir, FILM);
    const record = JSON.parse(await readFile(path.join(dir, "record.json"), "utf-8")) as Record<string, unknown>;
    const gone = path.join(workdir, "drive-that-is-away");
    await writeFile(path.join(dir, "record.json"), JSON.stringify({ ...record, source: { path: path.join(gone, "film.mkv"), workDir: path.join(gone, "work") } }));
    await rename(path.join(dir, "analysis"), path.join(workdir, "analysis-away"));
    // A new server, which has nothing of it in memory.
    await restartApi();
    delete (globalThis as { __creatorbrioWorkspaceIndex?: unknown }).__creatorbrioWorkspaceIndex;
    expect((await claude.call("find", { query: "humming machine" })).text).toContain(`moment:${FILM}/m0002`);
    const opened = (await claude.call("open", { id: `moment:${FILM}/m0002` })).text;
    expect(opened).toContain("drive is away");
    expect(opened).not.toContain(gone);
    expect((await claude.call("look", { id: `film:${FILM}` })).text).toContain("drive is away");
  });
});

describe("what it says when something is wrong", () => {
  it("names unknown ids, kinds and arguments, and never a path", async () => {
    for (const [tool, args, why] of [
      ["open", { id: "carousel:nope" }, "There is no carousel:nope"],
      ["open", { id: "../../etc" }, "is not an id"],
      ["open", {}, '"id" is missing'],
      ["find", { kinds: ["poem"] }, "no such kind"],
      ["find", { brand: "nope" }, "no brand"],
      ["look", { id: `brand:${brandId}` }, "nothing to look at"],
      ["save", { content: {}, reason: "x" }, 'Give a "kind"'],
      ["delete", { id: "x" }, "There is no tool"],
      ["open", { id: "document:../brands" }, "There is no"],
    ] as const) {
      const answer = await claude.call(tool, args);
      expect(answer.refused, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(answer.text).toContain(why);
      expect(answer.text).not.toContain(workdir);
    }
  });

  it("lists every kind with how many there are, and how each is written", async () => {
    const kinds = (await claude.call("guide")).text;
    expect(kinds).toMatch(/- document \(\d+\), can be saved/);
    for (const kind of ["document", "carousel", "picture", "graphic", "thumbnail", "technique", "lesson"]) expect((await claude.call("guide", { kind, brand: brandId })).text.length).toBeGreaterThan(200);
    expect((await readdir(path.join(dataDir, "workspace"))).sort()).toEqual(["connection.json", "documents", "films", "history", "pictures.json"]);
  });
});
