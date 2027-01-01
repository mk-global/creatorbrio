/**
 * The workspace as the person's own Claude reaches it (#630): through the real
 * MCP route with a key made in Settings, over the real stores in a folder of
 * their own. What is drawn in a browser is tested in `workspace-drawn.test.ts`.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBrand, getBrandById, removeBrandLesson } from "@/lib/brand";
import { createCarousel, deleteCarousel, getCarousel, updateSlide } from "@/lib/carousels";
import { createPreset } from "@/lib/style-presets";
import { saveAsTemplate } from "@/lib/templates";
import { createReference } from "@/lib/video/motion/reference-store";
import { deleteTechnique } from "@/lib/video/motion/technique-store";
import { changeConcept } from "@/lib/video/thumbnails/make/api";
import { removeProject } from "@/lib/video/thumbnails/make/store";
import { WORKSPACE } from "@/lib/workspace/kinds";
import { Stale, type Desk } from "@/lib/workspace/types";
import { handBuiltProduction } from "./helpers/production-fixtures";
import { apiContext } from "@/lib/video/production/api/handlers";
import { deleteGraphic, updateDetails } from "@/lib/video/motion/store";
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
type Method = "GET" | "POST" | "PUT" | "DELETE";
let item: Record<string, Partial<Record<Method, Route>>>;
/** What the person's page asks of something, as the browser sends it. */
const person = async (method: Method, route: string, query: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await item[route][method]!(new Request(`${ORIGIN}/api/workspace/${route}?${query}`, { method, headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { origin: ORIGIN, "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  return { status: response.status, body: (await response.json()) as Record<string, never> & { items: { id: string }[]; item: { version: string }; document: { text: string }; versions: { version: string; by: string }[]; version: string; error: { message: string } } };
};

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
  item = { find: await import("@/app/api/workspace/find/route"), item: await import("@/app/api/workspace/item/route"), "item/versions": await import("@/app/api/workspace/item/versions/route"), "item/restore": await import("@/app/api/workspace/item/restore/route"), "item/picture": await import("@/app/api/workspace/item/picture/route") } as typeof item;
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

  it("takes the old name out of Claude Code first, whenever it may have one", async () => {
    await rm(path.join(dataDir, "workspace", "connection.json"));
    const line = async () => ((await (await page(connection.POST, "POST")).json()) as { command: string }).command;
    expect(await line()).toMatch(/^claude mcp add /);
    const again = /^claude mcp remove --scope user creatorbrio; claude mcp add /;
    expect(await line()).toMatch(again);
    await page(connection.DELETE, "DELETE");
    expect(await line()).toMatch(again);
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

describe("what the person does with words and pictures on their page", () => {
  it("lists, opens, changes and goes back, and never over what Claude saved meanwhile", async () => {
    const made = saved(await claude.call("save", { kind: "document", content: { name: "Harbour notes", type: "research", text: "Ebb first." }, reason: "x" }));
    const q = `id=${encodeURIComponent(made.id)}`;
    expect((await person("GET", "find", "q=harbour&kinds=document,picture&limit=100")).body.items.map((i) => i.id)).toEqual([made.id]);
    expect((await person("GET", "item", q)).body).toMatchObject({ item: { version: made.version, kept: true, deletable: true, editor: `/projects/documents?item=${encodeURIComponent(made.id)}` }, document: { type: "research", text: "Ebb first." } });
    const mine = await person("PUT", "item", q, { base: made.version, text: "Flood first." });
    expect(mine.status).toBe(200);
    expect((await person("PUT", "item", q, { base: made.version, text: "Lost?" })).status).toBe(409);
    expect((await claude.call("save", { id: made.id, base: made.version, content: { text: "Claude's" }, reason: "x" })).text).toContain("Flood first.");
    const log = (await person("GET", "item/versions", q)).body.versions;
    expect(log.map((v) => v.by)).toEqual(["you", "your own Claude"]);
    // Claude would take "you" for itself.
    expect((await claude.call("history", { id: made.id })).text).toContain(", the person: ");
    expect((await person("POST", "item/restore", q, { version: made.version })).status).toBe(200);
    expect((await person("GET", "item", q)).body.document.text).toBe("Ebb first.");
  });

  it("deletes a document with every version of it, which Claude cannot do or undo", async () => {
    const { id, version } = saved(await claude.call("save", { kind: "document", content: { name: "Not for long", text: "a private tide" }, reason: "x" }));
    saved(await claude.call("save", { id, base: version, content: { text: "another private tide" }, reason: "x" }));
    const q = `id=${encodeURIComponent(id)}`;
    for (const headers of [{ "sec-fetch-site": "cross-site" }, { "x-creatorbrio-request": "" }] as Record<string, string>[]) expect((await person("DELETE", "item", q, undefined, headers)).status).toBeGreaterThanOrEqual(400);
    expect((await person("DELETE", "item", q)).status).toBe(200);
    expect((await person("GET", "item", q)).status).toBe(404);
    expect((await claude.call("find", { query: "private tide" })).text).not.toContain(id);
    expect((await claude.call("save", { id, base: version, content: { text: "back" }, reason: "x" })).refused).toBe(true);
    const files = (await readdir(path.join(dataDir, "workspace"), { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
    const kept = await Promise.all(files.map((f) => readFile(path.join(f.parentPath, f.name), "utf-8")));
    expect(kept.some((words) => words.includes("private tide"))).toBe(false);
    expect((await person("DELETE", "item", q)).status).toBe(409);
  });

  it("does not delete here what has a screen of its own", async () => {
    const { id } = await createCarousel("Stays", "4:5");
    expect((await person("DELETE", "item", `id=carousel:${id}`)).body.error.message).toContain("not deleted from here");
    expect(await getCarousel(id)).not.toBeNull();
  });

  it("leaves nothing in the history of what is deleted on its own screen", async () => {
    const keep = async (content: object, kind: string) => saved(await claude.call("save", { kind, brand: brandId, content, reason: "x" })).id;
    const secret = "a word nobody else uses: quillwort";
    const carousel = await keep({ name: "Goes", slides: [{ html: `<p>${secret}</p>` }] }, "carousel");
    const graphic = await keep({ name: "Goes", description: secret, category: "title", design: STARTERS[0].design }, "graphic");
    const technique = await keep({ name: "Goes", area: "editing", summary: secret, purpose: "x", steps: ["x"] }, "technique");
    const design = { ground: "#101418", layers: [{ id: "a", kind: "text", x: 0, y: 0, w: 90, h: 50, text: "GOES" }] };
    const thumbnail = await keep({ title: secret, name: "Goes", design }, "thumbnail");
    const one = await keep({ title: secret, name: "Goes alone", design }, "thumbnail");
    const lesson = await keep({ text: secret }, "lesson");
    const own = (id: string) => id.slice(id.indexOf(":") + 1);
    const words = async () => (await Promise.all((await readdir(path.join(dataDir, "workspace", "history"), { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => readFile(path.join(f.parentPath, f.name), "utf-8")))).filter((t) => t.includes("quillwort")).length;
    expect(await words()).toBe(6);
    await deleteCarousel(own(carousel));
    await deleteGraphic(own(graphic));
    await deleteTechnique(own(technique));
    await removeProject(own(thumbnail).split("/")[0]);
    const [project, concept] = own(one).split("/");
    const removed = await changeConcept(new Request(`${ORIGIN}/api/video/thumbnails/make/${project}/concepts/${concept}`, { method: "POST", headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ action: "remove" }) }), project, concept);
    expect(removed.status).toBe(200);
    await removeBrandLesson(brandId, own(lesson).split("/")[1]);
    expect(await words()).toBe(0);
  });

  it("finds by the beginning of a word while it is typed", async () => {
    const { id } = saved(await claude.call("save", { kind: "document", content: { name: "Lighthouse keepers", text: "x" }, reason: "x" }));
    for (const typed of ["li", "ligh", "lighthous", "lighthouse", "lighthouse kee"]) expect((await person("GET", "find", `q=${encodeURIComponent(typed)}&kinds=document`)).body.items.map((i) => i.id), typed).toContain(id);
  });
});

describe("what is there of every kind", () => {
  it("is found and opened, also what has no screen for saving", async () => {
    const at = new Date().toISOString();
    const put = async (file: string, content: unknown) => {
      await mkdir(path.dirname(path.join(dataDir, file)), { recursive: true });
      await writeFile(path.join(dataDir, file), JSON.stringify(content));
    };
    const carousel = (await createCarousel("Marram grass", "4:5"))!;
    const template = await saveAsTemplate(carousel, "Marram template");
    const style = await createPreset({ name: "Marram style", description: "Marram, calm", designRules: "Plain", exampleSlideHtml: "", tags: [], aspectRatio: "4:5", brand: { ...DEFAULT_BRAND, id: "default", createdAt: at, updatedAt: at } } as Parameters<typeof createPreset>[0]);
    const studied = await createReference({ web: { videoId: "abcdefghijk", title: "Marram film", channel: "Somebody", seconds: 60, license: "youtube" } } as unknown as Parameters<typeof createReference>[0]);
    const film = handBuiltProduction("marram-video");
    film.name = "Marram video";
    expect(await apiContext().store.create(film)).toMatchObject({ status: "applied" });
    const look = { print: "0", grid: "0", colours: ["#101010"], brightness: 1, contrast: 1, colourfulness: 1 };
    await put("thumbnail-projects/kept/templates.json", { items: [{ id: "kept-1", name: "Marram layout", brandId: null, design: { ground: "#101418", layers: [] }, assets: [], createdAt: at }] });
    await put("thumbnail-library/references.json", { items: [{ id: "ref-1", kind: "youtube", videoId: "abcdefghijk", title: "Marram example", channel: "Somebody", name: null, look, sources: [], study: null, patterns: ["pat-1"], problem: null, verdict: null, note: "", addedAt: at }] });
    await put("thumbnail-library/patterns.json", { items: [{ id: "pat-1", name: "Marram pattern", family: "focus", what: "One thing", why: "x", make: "x", avoid: "x", title: "x", fits: [], layout: null, preference: null, updatedAt: at }] });
    await put("thumbnail-library/lessons.json", { items: [{ id: "les-1", text: "Marram lesson", basis: "seen", applies: "", patterns: ["pat-1"], examples: [], from: { viewing: "v", n: 1, video: "A talk", videoId: null, atUs: 0 }, sources: [], addedAt: at }] });
    for (const id of [`slide_template:${template.id}`, `style:${style.id}`, `studied_video:${studied.id}`, `video:${film.id}`, "thumbnail_template:kept-1", "thumbnail_example:ref-1", "thumbnail_pattern:pat-1", "thumbnail_lesson:les-1"]) {
      const kind = id.split(":")[0];
      expect((await claude.call("find", { query: "marram", kinds: [kind] })).text, id).toContain(id);
      const opened = await claude.call("open", { id });
      expect(opened.refused, id).toBe(false);
      expect(opened.text, id).toContain("Marram");
    }
    const counts = (await claude.call("guide")).text;
    for (const kind of ["slide_template", "style", "studied_video", "video", "thumbnail_template", "thumbnail_example", "thumbnail_pattern", "thumbnail_lesson"]) expect(counts).toContain(`- ${kind} (1)`);
  });

  it("is never said to be empty when it cannot be read", async () => {
    const file = path.join(dataDir, "carousels.json");
    const whole = await readFile(file, "utf-8");
    await writeFile(file, '{ "carousels": [');
    delete (globalThis as { __creatorbrioWorkspaceIndex?: unknown }).__creatorbrioWorkspaceIndex;
    try {
      expect((await claude.call("find", { query: "marram", kinds: ["carousel"] })).text).toMatch(/^COULD NOT BE READ just now.*carousel/);
      const counts = (await claude.call("guide")).text;
      expect(counts).toContain("- carousel (could not be read just now)");
      expect(counts).toMatch(/- document \([1-9]/);
    } finally {
      await writeFile(file, whole);
    }
    expect((await claude.call("find", { query: "marram", kinds: ["carousel"] })).text).toContain("Marram grass");
  });
});

describe("the guide", () => {
  it("gives the brand's rules and lessons with every kind that can be saved", async () => {
    const lesson = saved(await claude.call("save", { kind: "lesson", brand: brandId, content: { text: "Never open on the weather" }, reason: "The person asked" }));
    expect(lesson.id).toContain(brandId);
    for (const kind of ["document", "carousel", "graphic", "thumbnail"]) {
      const { text } = await claude.call("guide", { kind, brand: brandId });
      for (const part of ["Tidewater", "quiet", "Never open on the weather", "fonts:"]) expect(text).toContain(part);
      expect((await claude.call("guide", { kind })).text).toContain("No brand was named");
    }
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
      [{ name: "x", slides: [{ html: '<img src="/uploads/00000000-0000-4000-8000-000000000000.png">' }] }, "000000000000.png is not there"],
      [{ name: "x", slides: [{ html: slide("x") }], colour: "red" }, 'has no "colour"'],
    ] as const) {
      const answer = await claude.call("save", { kind: "carousel", content, reason: "x" });
      expect(answer.refused).toBe(true);
      expect(answer.text).toContain(why);
    }
    // It always has a brand, and Claude is told which when none was wanted.
    expect((await claude.call("save", { kind: "carousel", brand: "none", content: { name: "No brand", slides: [{ html: slide("x") }] }, reason: "x" })).text).toMatch(/It is under brand:default ".+"/);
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
    const item = `id=${encodeURIComponent(id)}`;
    expect((await person("GET", "item", item)).body).toMatchObject({ item: { drawn: true, deletable: true } });
    expect((await person("DELETE", "item", item)).status).toBe(200);
    expect((await claude.call("open", { id })).refused).toBe(true);
    expect((await claude.call("look", { id })).refused).toBe(true);
    // A slide may show it.
    expect((await readFile(path.join(workdir, "public", address))).length).toBeGreaterThan(0);
    await writeFile(path.join(workdir, "drawing.png"), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300"/></svg>');
    expect((await claude.call("save", { kind: "picture", content: { name: "x", file: path.join(workdir, "drawing.png") }, reason: "x" })).refused).toBe(true);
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

  it("never replaces a graphic's name or tags that the person changed meanwhile", async () => {
    const { design } = STARTERS[0];
    const made = saved(await claude.call("save", { kind: "graphic", brand: "none", content: { name: "Before", description: "A title", category: "title", design }, reason: "First" }));
    const own = made.id.slice("graphic:".length);
    await updateDetails(own, { name: "The person's name", tags: ["theirs"] });
    const stale = await claude.call("save", { id: made.id, base: made.version, content: { edits: [{ at: "design/duration", to: design.duration + 1 }] }, reason: "x" });
    expect(stale.refused).toBe(true);
    expect(stale.text).toContain("The person's name");
    const now = /now at version (\S+):/.exec(stale.text)![1];
    // Also when it changed after it was looked at: the store asks again under its own lock.
    const desk = { ctx: apiContext(), by: "x", brandId: null, signal: new AbortController().signal, file: async () => "", address: () => undefined } as unknown as Desk;
    const late = (await WORKSPACE.get("graphic")!.save!.state(desk, own))!;
    await expect(WORKSPACE.get("graphic")!.save!.write(desk, own, late.content, { expected: made.version, brandId: null, reason: "x" })).rejects.toBeInstanceOf(Stale);
    saved(await claude.call("save", { id: made.id, base: now, content: { edits: [{ at: "design/duration", to: design.duration + 1 }] }, reason: "Slower" }));
    const opened = (await claude.call("open", { id: made.id })).text;
    expect(opened).toContain("The person's name");
    expect(opened).toContain('"tags":["theirs"]');
    // Each state once: what its store kept is what the history has already.
    const log = (await claude.call("history", { id: made.id })).text.split("\n").filter((l) => l.startsWith("- "));
    expect(log).toHaveLength(3);
    saved(await claude.call("restore", { id: made.id, version: made.version }));
    expect((await claude.call("open", { id: made.id })).text).toContain('"name":"Before"');
  });

  it("keeps a technique and a brand's lesson", async () => {
    const technique = saved(await claude.call("save", { kind: "technique", content: { name: "Breath before the cut", area: "editing", summary: "Holds a beat", purpose: "Lets a line land", steps: ["Hold 0.5 s"] }, reason: "Seen twice" }));
    expect((await claude.call("find", { query: "hold a beat before cutting" })).text).toContain(technique.id);
    const lesson = saved(await claude.call("save", { kind: "lesson", brand: brandId, content: { text: "Say the year only once" }, reason: "The person asked" }));
    expect((await getBrandById(brandId))!.playbook!.lessons!.map((l) => l.text)).toContain("Say the year only once");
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

  it("takes only a picture that a moment has", async () => {
    const refused = await claude.call("save", { kind: "picture", content: { name: "x", item: `moment:${FILM}/m0002`, at: "4" }, reason: "x" });
    expect(refused).toMatchObject({ refused: true });
    expect(refused.text).toContain("This moment has one picture");
  });

  it("has a copy of a film's notes as soon as it was watched, and says what it cannot read without one", async () => {
    const LATER = sceneMediaId(2);
    await analysedFilm(dataDir, LATER, SHOTS_A);
    await filmCollection(dataDir, [LATER], "later");
    expect((await claude.call("open", { id: `film:${LATER}` })).text).toContain("Nobody has watched it yet");
    const dir = objectDir(dataDir, LATER);
    const record = JSON.parse(await readFile(path.join(dir, "record.json"), "utf-8")) as Record<string, unknown>;
    const away = async (is: boolean) => {
      const gone = path.join(workdir, "another-drive-that-is-away");
      await writeFile(path.join(dir, "record.json"), JSON.stringify(is ? { ...record, source: { path: path.join(gone, "film.mkv"), workDir: path.join(gone, "work") } } : record));
      await restartApi();
      delete (globalThis as { __creatorbrioWorkspaceIndex?: unknown }).__creatorbrioWorkspaceIndex;
    };
    await away(true);
    const unread = (await claude.call("open", { id: `film:${LATER}` })).text;
    expect(unread).toContain("Its drive is away");
    expect(unread).not.toContain("Nobody has watched");
    expect((await claude.call("find", { kinds: ["film"] })).text).not.toContain("Not watched yet");

    await away(false);
    await understoodFilm(dataDir, LATER, SHOTS_A, [storedMoment(SHOTS_A, 1, 0, 1, { seen: "A lantern swings." }), storedMoment(SHOTS_A, 2, 2, 3)]);
    // As the library says it when it has watched one; nothing lists the film before its drive goes.
    apiContext().understanding.onMade!(LATER);
    await expect.poll(async () => (await readdir(path.join(dataDir, "workspace", "films"))).some((n) => n.startsWith(LATER)), { timeout: 10_000 }).toBe(true);
    await rename(path.join(dir, "analysis"), path.join(workdir, "later-analysis-away"));
    await away(true);
    expect((await claude.call("find", { query: "swinging lantern" })).text).toContain(`moment:${LATER}/m0001`);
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
