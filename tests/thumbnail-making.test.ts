/**
 * Making thumbnails through its real routes (#614), with stand-ins for Claude,
 * the video and the browser that draws: a person's only; every step kept, so
 * a stop, a failure or a restart repeats nothing; a change in words touches
 * what it names; and what the person decides goes with their brand.
 */
import { mkdtemp, readdir, readFile, realpath, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** What the stand-ins for this computer see, can do and measure: nothing, unless a test says so. */
const mac = vi.hoisted(() => ({ ready: false, faces: [] as number[][], measured: [] as { id: string; name: string; x: number; y: number; w: number; h: number; over: boolean }[] }));

vi.mock("@/lib/video/thumbnails/make/paint", async (original) => ({
  ...(await original<typeof import("@/lib/video/thumbnails/make/paint")>()),
  paint: async (_design: unknown, { width, format }: { width: number; format: "jpeg" | "png" }) => sharp({ create: { width, height: (width * 9) / 16, channels: 3, background: "#204060" } }).toFormat(format).toBuffer(),
  fitWords: async (design: unknown) => ({ design, measured: mac.measured }),
}));
vi.mock("@/lib/vision/vision", async (original) => ({
  ...(await original<typeof import("@/lib/vision/vision")>()),
  visionReady: async () => mac.ready,
  see: async (pictures: unknown[]) => pictures.map(() => (mac.faces.length > 0 ? { faces: mac.faces } : null)),
  cutOut: async () => ({ png: await sharp({ create: { width: 400, height: 400, channels: 4, background: "#cc3300" } }).png().toBuffer(), box: [10, 10, 50, 50], share: 30 }),
}));
// The moments of a video that a test stands in for are found without reading it.
vi.mock("@/lib/video/thumbnails/make/pictures", async (original) => ({ ...(await original<typeof import("@/lib/video/thumbnails/make/pictures")>()), momentsOf: async () => ({ moments: [{ n: 1, atUs: 5_000_000 }, { n: 2, atUs: 9_000_000 }], sheets: [] }) }));

import { createBrand, getBrandById } from "@/lib/brand";
import { pickBrandThumbnails, withKept } from "@/lib/brand-thumbnails";
import { brandFile } from "@/lib/brand-file";
import { ThumbnailFailure } from "@/lib/video/thumbnails/claude";
import { prepareFor } from "@/lib/video/thumbnails/make/begin";
import type { Design } from "@/lib/video/thumbnails/make/design";
import { factsOf } from "@/lib/video/thumbnails/make/facts";
import { Maker, makeWith, TooMuchAtOnce } from "@/lib/video/thumbnails/make/maker";
import { currentOf, type Asset, type Project } from "@/lib/video/thumbnails/make/project";
import { changeProject, keepBytes, sweep } from "@/lib/video/thumbnails/make/store";
import { STUDIO_ORIGIN } from "./helpers/studio-routes";
import { director, noVideo, saidTo, type Director } from "./helpers/thumbnail-making";
import { drawn } from "./helpers/thumbnail-stand-ins";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
const load = {
  all: () => import("@/app/api/video/thumbnails/make/route"),
  one: () => import("@/app/api/video/thumbnails/make/[id]/route"),
  work: () => import("@/app/api/video/thumbnails/make/[id]/work/route"),
  pictures: () => import("@/app/api/video/thumbnails/make/[id]/pictures/route"),
  concepts: () => import("@/app/api/video/thumbnails/make/[id]/concepts/route"),
  concept: () => import("@/app/api/video/thumbnails/make/[id]/concepts/[conceptId]/route"),
  export: () => import("@/app/api/video/thumbnails/make/[id]/concepts/[conceptId]/picture/route"),
  picture: () => import("@/app/api/video/thumbnails/make/pictures/[id]/route"),
  templates: () => import("@/app/api/video/thumbnails/make/templates/route"),
  template: () => import("@/app/api/video/thumbnails/make/templates/[id]/route"),
} as const;
type Route = keyof typeof load;

let workdir: string;
let before: string;
let claude: Director;
let maker: Maker;

interface Sent {
  id?: string;
  conceptId?: string;
  body?: unknown;
  raw?: Buffer;
  query?: string;
  headers?: Record<string, string>;
}
async function call<T = { project: Project }>(route: Route, method: string, { id = "", conceptId = "", body, raw, query = "", headers = {} }: Sent = {}): Promise<{ status: number; body: T; response: Response }> {
  const handler = ((await load[route]()) as unknown as Record<string, Handler>)[method];
  const sent = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", ...(method === "GET" ? {} : { origin: STUDIO_ORIGIN }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers };
  const response = await handler(new Request(`${STUDIO_ORIGIN}/api/video/thumbnails/make${query}`, { method, headers: sent, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id, conceptId }) });
  return { status: response.status, body: (response.headers.get("content-type")?.includes("json") ? await response.clone().json() : null) as T, response };
}
const read = async (id: string) => (await call("one", "GET", { id })).body.project;
/** Begins a project and makes its concepts. */
const made = async (begin: Record<string, unknown> = { words: "How balls get into a bearing" }, count = 3) => {
  const { id } = (await call("all", "POST", { body: begin })).body.project;
  expect((await call("work", "POST", { id, body: { action: "make", count } })).status).toBe(202);
  await maker.idle();
  return read(id);
};
const act = async (project: Project, conceptId: string, body: Record<string, unknown>) => {
  const answer = await call("concept", "POST", { id: project.id, conceptId, body });
  await maker.idle();
  return { status: answer.status, project: await read(project.id) };
};
const designOf = (project: Project, i = 0): Design => currentOf(project.concepts[i])!.design;

beforeAll(async () => {
  before = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-thumbnail-making-")));
  process.chdir(workdir);
  vi.stubEnv("IMAGE_SERVICE_URL", "http://127.0.0.1:9");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(async () => {
  await rm(path.join(workdir, "data"), { recursive: true, force: true });
  claude = director();
  maker = new Maker({ caller: claude.call, sources: async () => noVideo(), pictures: async () => null });
  makeWith(maker);
  Object.assign(mac, { ready: false, faces: [], measured: [] });
});
// Nothing is left working when the next test takes the data away.
afterEach(async () => {
  await maker.idle();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.chdir(before);
  await rm(workdir, { recursive: true, force: true });
});

describe("who may use it", () => {
  it("is the person on this app's own page, for every route", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const agent = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-any", "run-any")}` };
    const project = await made(undefined, 1);
    const at = { id: project.id, conceptId: project.concepts[0].id };
    const routes: [Route, string][] = [["all", "GET"], ["all", "POST"], ["one", "GET"], ["one", "PUT"], ["one", "DELETE"], ["work", "POST"], ["pictures", "POST"], ["concepts", "POST"], ["concept", "PUT"], ["concept", "POST"], ["export", "GET"], ["picture", "GET"], ["templates", "POST"], ["template", "PUT"], ["template", "DELETE"]];
    for (const [route, method] of routes) {
      const body = method === "GET" ? undefined : {};
      expect((await call(route, method, { ...at, body, headers: agent })).status, `${method} ${route} by an agent`).toBe(403);
      for (const headers of [{ "sec-fetch-site": "cross-site" }, { authorization: "Bearer not-a-run" }, { host: "evil.example" }] as Record<string, string>[]) expect([401, 403], `${method} ${route} ${JSON.stringify(headers)}`).toContain((await call(route, method, { ...at, body, headers })).status);
    }
    expect(await read(project.id)).toEqual(project);
  });
});

describe("making concepts", () => {
  it("gives the designer the video's own moment that was asked for, and the subject cut out of another", async () => {
    mac.ready = true;
    const film = { path: "/nowhere/the-bearing.mp4", name: "The Bearing", durationUs: 60_000_000, video: {} as never, clean: async (atUs: number) => ({ bytes: await drawn(atUs / 1e6, { width: 640, height: 360 }), mediaId: "m", frameUs: atUs }) };
    makeWith((maker = new Maker({ caller: claude.call, sources: async () => noVideo({ film }), pictures: async () => null })));
    claude.instead = (kind, call) => {
      if (kind === "think") return { story: { about: "Balls", interest: "Odd", audience: "Anyone", feeling: "Wonder" }, concepts: [{ name: "The gap", idea: "A gap", why: "Odd", titles: ["The gap"], techniques: [], plan: "", wishes: [{ key: "p1", from: "film", frame: 2, words: "the gap" }, { key: "p2", from: "film", frame: 1, cut: true, words: "the ball" }] }], note: "" };
      if (kind !== "compose") return undefined;
      const ids = [...saidTo(call).matchAll(/^"(a[0-9a-f]{20})": /gm)].map((m) => m[1]);
      return { said: "Both", design: { ground: "#000000", layers: ids.map((picture, i) => ({ id: `shown_${i}`, kind: "picture", picture, x: i * 50, y: 0, w: 50, h: 100 })) } };
    };
    const project = await made(undefined, 1);
    const [gap, ball] = project.concepts[0].wishes.map((w) => project.assets.find((a) => a.id === w.got)!);
    expect(gap).toMatchObject({ kind: "film", from: { video: "The Bearing", atUs: 9_000_000 } });
    expect(ball.kind).toBe("cut");
    expect(project.assets.find((a) => a.id === ball.from?.asset)).toMatchObject({ kind: "film", from: { atUs: 5_000_000 } });
    const { call } = claude.calls.find((c) => c.kind === "compose")!;
    expect(saidTo(call)).toContain(`"${gap.id}": the gap.`);
    expect(saidTo(call)).toContain(`"${ball.id}": the ball. A cut-out on nothing`);
    expect(call.content.filter((c) => c.type === "image")).toHaveLength(2);
    expect(designOf(project).layers.map((l) => l.kind === "picture" && l.picture)).toEqual([gap.id, ball.id]);
  });

  it("keeps what the second look changes, as a version beside the first", async () => {
    claude.instead = (kind) => (kind === "review" ? { looked: [{ n: 1, seen: "The ball is small.", change: [{ id: "ball", set: { w: 60 } }], remove: [], add: [] }] } : undefined);
    const project = await made(undefined, 1);
    expect(project.concepts[0].versions.map((v) => v.said)).toEqual(["One ball, alone", "Looked at once more and improved"]);
    expect(designOf(project).layers[0]).toMatchObject({ w: 60, h: 60 });
  });

  it("tells whoever looks at a design each thing that was measured of it", async () => {
    const at = (id: string, x: number, y: number, over = false) => ({ id, name: id, x, y, w: 10, h: 8, over });
    mac.measured = [at("edge", -4, 10), at("length", 89, 89), at("long", 30, 30, true), at("tiny", 50, 50), at("face", 10, 60), at("fine", 60, 20)];
    mac.faces = [[9, 59, 12, 12]];
    const text = (id: string, size: number) => ({ id, name: id, kind: "text" as const, text: id, font: "Inter", weight: 800, size, colour: "#ffffff", align: "left" as const, valign: "middle" as const, line: 1, x: 0, y: 0, w: 10, h: 10 });
    const design: Design = { ground: "#000000", layers: [{ id: "who", name: "Who", kind: "picture", picture: "a1", fit: "cover", zoom: 1, at: [50, 50], x: 0, y: 0, w: 100, h: 100 }, ...mac.measured.map((m) => text(m.id, m.id === "tiny" ? 40 : 120))] };
    expect((await factsOf(design, async () => Promise.reject(new Error("not read")))).map((f) => f.says)).toEqual(['"edge" runs over the edge of the picture.', '"length" lies where YouTube prints the length.', '"long" does not fit its layer.', '"tiny" is too small to read on a phone.', '"face" runs over a face.']);
    // And the second look is told of it.
    mac.faces = [];
    mac.measured = [{ id: "words", name: "The words", x: -4, y: 10, w: 40, h: 20, over: false }];
    await made(undefined, 1);
    expect(saidTo(claude.calls.find((c) => c.kind === "review")!.call)).toContain('Measured: "The words" runs over the edge of the picture.');
  });

  it("thinks once, designs each, looks at them together, and tells what it cost", async () => {
    const project = await made();
    expect(claude.kinds()).toEqual(["think", "compose", "compose", "compose", "review"]);
    expect(project.work).toMatchObject({ state: "done", stage: null, error: null });
    expect(project.concepts.map((c) => [c.name, c.title, c.state])).toEqual([1, 2, 3].map((n) => [`Concept ${n}`, `Title ${n}`, "looked"]));
    expect(project.usage).toEqual({ calls: 5, estimatedUsd: 0.05 });
    expect(project.name).toBe("Title 1");
  });

  it("goes on where it failed, asking nothing again that was answered", async () => {
    claude.instead = (kind, _call, nth) => (kind === "compose" && nth === 2 ? new ThumbnailFailure("plan", "It stopped because the plan is used up. What was done is kept.") : undefined);
    let project = await made();
    expect(project.work).toMatchObject({ state: "failed", error: { code: "plan" } });
    expect(project.concepts.filter((c) => c.state === "designed")).toHaveLength(2);
    claude.instead = () => undefined;
    const asked = claude.calls.length;
    await call("work", "POST", { id: project.id, body: { action: "go_on" } });
    await maker.idle();
    project = await read(project.id);
    expect(claude.kinds().slice(asked)).toEqual(["compose", "review"]);
    expect(project.concepts).toHaveLength(3);
    expect(project.concepts.every((c) => c.state === "looked" && !c.problem)).toBe(true);
  });

  it("shows the concepts it could design when one could not be, and says so", async () => {
    claude.instead = (kind, _call, nth) => (kind === "compose" && nth === 1 ? { said: "", design: { layers: [] } } : undefined);
    const project = await made();
    expect(project.work?.state).toBe("done");
    expect(project.concepts.filter((c) => c.current)).toHaveLength(2);
    expect(project.concepts.find((c) => !c.current)?.problem).toMatch(/could be used/);
    expect(project.notes.join()).toMatch(/One concept could not be designed/);
  });

  it("is stopped at once, and is told as stopped after a restart", async () => {
    let answer: (() => void) | undefined;
    claude.instead = (kind) => (kind === "compose" ? new Promise((resolve) => (answer = () => resolve(undefined))) : undefined);
    const { id } = (await call("all", "POST", { body: { words: "Balls" } })).body.project;
    await call("work", "POST", { id, body: { action: "make", count: 1 } });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect((await call("work", "POST", { id, body: { action: "make" } })).status).toBe(409);
    expect((await call("one", "DELETE", { id })).status).toBe(409);
    await call("work", "POST", { id, body: { action: "stop" } });
    answer!();
    await maker.idle();
    expect((await read(id)).work).toMatchObject({ state: "stopped", error: null });

    // Left running by a process that is gone.
    await changeProject(id, (p) => void Object.assign(p.work!, { state: "running", stage: "designing", pid: 2 ** 22 + 1 }));
    makeWith((maker = new Maker({ caller: claude.call, sources: async () => noVideo(), pictures: async () => null })));
    expect((await read(id)).work).toMatchObject({ state: "stopped", error: { code: "interrupted" } });
    claude.instead = () => undefined;
    await call("work", "POST", { id, body: { action: "go_on" } });
    await maker.idle();
    expect((await read(id)).concepts[0].state).toBe("looked");
    expect(claude.calls.filter((c) => c.kind === "think")).toHaveLength(1);
  });

  it("is told as stopped when a restart left a change in words behind, and left alone while another process works on it", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId }] = project.concepts;
    expect((await act(project, conceptId, { action: "ask", words: "Larger" })).project.talk[0].pid).toBe(process.pid);
    const turn = (id: string, pid?: number) => ({ id, conceptId, words: "Larger", state: "working" as const, said: "", touched: [], at: new Date().toISOString(), ...(pid === undefined ? {} : { pid }) });
    // Left by this server before it began again, by a process that is gone, from before the process was recorded, and one another process works on.
    await changeProject(project.id, (p) => void (p.talk = [turn("turn-same", process.pid), turn("turn-gone", 2 ** 22 + 1), turn("turn-old"), turn("turn-other", process.ppid)]));
    makeWith((maker = new Maker({ caller: claude.call, sources: async () => noVideo(), pictures: async () => null })));
    const { talk } = await read(project.id);
    expect(talk.map((t) => t.state)).toEqual(["stopped", "stopped", "stopped", "working"]);
    expect(talk[0].said).toBe("CreatorBrio was restarted before this was done. Ask for it again.");
  });

  it("goes on without a video that was moved, says why, and says it of a moment asked for", async () => {
    // The app's own reading of a project's video, not a stand-in.
    makeWith((maker = new Maker({ caller: claude.call, pictures: async () => null })));
    const { id } = (await call("all", "POST", { body: { words: "Balls" } })).body.project;
    await changeProject(id, (p) => void Object.assign(p, { videoPath: path.join(workdir, "moved away.mp4"), frames: [{ n: 1, atUs: 1_000_000 }] }));
    await call("work", "POST", { id, body: { action: "make", count: 1 } });
    await maker.idle();
    const gone = "The video is not where it was, so no new moments of it can be used.";
    const project = await read(id);
    expect([project.work?.state, project.notes]).toEqual(["done", [gone]]);
    claude.instead = (kind, _call, nth) => (kind !== "change" ? undefined : nth === 1 ? { said: "", change: [], wishes: [{ key: "p1", from: "film", frame: 1, words: "the gap" }] } : { said: "Made it larger instead.", change: [{ id: "ball", set: { w: 51 } }] });
    const next = (await act(project, project.concepts[0].id, { action: "ask", words: "Show the gap from the video" })).project;
    expect(next.talk[0]).toMatchObject({ state: "done", said: "Made it larger instead." });
    expect(saidTo(claude.calls.at(-1)!.call)).toContain(`Could not be had: the gap: ${gone}`);
    const taken = await call<{ error: { message: string } }>("pictures", "POST", { id, body: { moment: 500_000 } });
    expect(taken.body.error.message).toBe(gone);
  });

  it("is made from the words when the production or the collection cannot be read", async () => {
    makeWith((maker = new Maker({ caller: claude.call, pictures: async () => null })));
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const spy = vi.spyOn(apiContext().store, "load").mockRejectedValue(new Error("the disk is away"));
    const { id } = (await call("all", "POST", { body: { words: "Balls" } })).body.project;
    await changeProject(id, (p) => void Object.assign(p.brief, { productionId: "prod-1", collectionId: "gone" }));
    await call("work", "POST", { id, body: { action: "make", count: 1 } });
    await maker.idle();
    spy.mockRestore();
    const project = await read(id);
    expect([project.work?.state, project.notes]).toEqual(["done", ["The production could not be read, so no new moments of its video can be used.", "The collection could not be read, so no moments were looked for in it."]]);
  });

  it("leaves a concept the person changed meanwhile as they have it, and no longer as waiting", async () => {
    let answer: (() => void) | undefined;
    claude.instead = (kind, _call, nth) => (kind === "compose" && nth === 2 ? new Promise((resolve) => (answer = () => resolve(undefined))) : undefined);
    const { id } = (await call("all", "POST", { body: { words: "Balls" } })).body.project;
    await call("work", "POST", { id, body: { action: "make", count: 2 } });
    await vi.waitFor(async () => expect((await read(id)).concepts.some((c) => c.current) && answer).toBeTruthy());
    const mine = (await read(id)).concepts.find((c) => c.current)!;
    await call("concept", "PUT", { id, conceptId: mine.id, body: { design: { ...currentOf(mine)!.design, ground: "#ffffff" }, from: mine.current, said: "Mine" } });
    answer!();
    await maker.idle();
    const project = await read(id);
    expect(project.concepts.map((c) => c.state)).toEqual(["looked", "looked"]);
    expect(currentOf(project.concepts.find((c) => c.id === mine.id)!)!.design.ground).toBe("#ffffff");
  });

  it("thinks of the ideas asked for when going on, if they were never stored, and not otherwise", async () => {
    // One concept is left waiting for its design.
    claude.instead = (kind, _call, nth) => (kind === "compose" && nth === 2 ? new ThumbnailFailure("timed_out", "It took too long.") : undefined);
    const { id } = await made({ words: "Balls" }, 2);
    const thinks = () => claude.kinds().filter((k) => k === "think").length;
    const work = async (body: Record<string, unknown>) => {
      await call("work", "POST", { id, body });
      await maker.idle();
      return read(id);
    };
    claude.instead = (kind) => (kind === "think" ? new ThumbnailFailure("timed_out", "It took too long.") : undefined);
    expect((await work({ action: "make", count: 1 })).work).toMatchObject({ state: "failed", thought: false });
    // Stored by now, the designs fail: going on designs them and thinks no more.
    claude.instead = (kind) => (kind === "compose" ? new ThumbnailFailure("timed_out", "It took too long.") : undefined);
    const stored = await work({ action: "go_on" });
    expect([thinks(), stored.concepts.length, stored.work]).toEqual([3, 3, expect.objectContaining({ state: "failed", thought: true })]);
    claude.instead = () => undefined;
    const done = await work({ action: "go_on" });
    expect([thinks(), done.concepts.map((c) => c.state)]).toEqual([3, ["looked", "looked", "looked"]]);
  });

  it("keeps a decided title for every concept, and adds other ideas to the ones there are", async () => {
    const project = await made({ words: "Balls", title: "How do they get in?", titleLocked: true }, 2);
    expect(project.concepts.map((c) => c.titles)).toEqual([["How do they get in?"], ["How do they get in?"]]);
    await call("work", "POST", { id: project.id, body: { action: "make", count: 1, words: "no people" } });
    await maker.idle();
    const again = saidTo(claude.calls.findLast((c) => c.kind === "think")!.call);
    expect(again).toContain("- Concept 1: Idea 1");
    expect(again).toContain("no people");
    expect((await read(project.id)).concepts.map((c) => c.name)).toEqual(["Concept 1", "Concept 2", "Concept 3"]);
  });

  it("never tells the page where a file of the person's lies, or a model its name in full", async () => {
    const project = await made(undefined, 1);
    await changeProject(project.id, (p) => void Object.assign(p, { videoPath: "/Users/somebody/private.mp4", sheets: [] }));
    expect(JSON.stringify((await call("one", "GET", { id: project.id })).body)).not.toContain("somebody");
  });
});

describe("changing in words", () => {
  it("changes only what was named, as one version that can be undone and done again", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId }] = project.concepts;
    const was = designOf(project);
    const { project: next } = await act(project, conceptId, { action: "ask", words: "Make the ball larger", layerId: "ball" });
    expect(next.talk).toEqual([expect.objectContaining({ words: "Make the ball larger", state: "done", said: "The ball is larger.", touched: ["The ball"] })]);
    expect(designOf(next).layers[0]).toMatchObject({ w: 51, h: 90 });
    expect(designOf(next).layers[1]).toEqual(was.layers[1]);
    expect(saidTo(claude.calls.at(-1)!.call)).toContain('They chose the layer "ball"');
    expect(designOf((await act(project, conceptId, { action: "undo" })).project)).toEqual(was);
    expect(designOf((await act(project, conceptId, { action: "redo" })).project)).toEqual(designOf(next));
  });

  it("leaves a locked part alone and says so", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId, current }] = project.concepts;
    const d = designOf(project);
    const saved = await call("concept", "PUT", { id: project.id, conceptId, body: { design: { ...d, layers: d.layers.map((l) => (l.id === "ball" ? { ...l, held: true } : l)) }, from: current, said: "Locked" } });
    const { project: next } = await act(project, conceptId, { action: "ask", words: "Larger" });
    expect(designOf(next)).toEqual(designOf(saved.body.project));
    expect(next.talk[0].said).toMatch(/"The ball" is locked and stayed as it was/);
  });

  it("keeps what is locked when it begins from another thumbnail, and in the variations", async () => {
    const project = await made(undefined, 2);
    const [one, two] = project.concepts;
    const [first, second] = [designOf(project), designOf(project, 1)];
    const save = (concept: typeof one, design: unknown) => call("concept", "PUT", { id: project.id, conceptId: concept.id, body: { design, from: concept.current, said: "By hand" } });
    const stamp = { id: "stamp", kind: "shape", name: "The stamp", shape: "rect", fill: "#ff0000", x: 2, y: 2, w: 10, h: 10, held: true };
    await save(one, { ...first, layers: [...first.layers.map((l) => (l.id === "ball" ? { ...l, x: 5, held: true } : l)), stamp] });
    // The other has a ball of its own, and something else under the name of the stamp.
    await save(two, { ground: "#00aa00", layers: [...second.layers.map((l) => (l.id === "ball" ? { ...l, x: 60 } : l)), { id: "stamp", kind: "text", name: "A date", text: "1907", font: "Inter", x: 2, y: 80, w: 20, h: 10 }] });
    const locked = designOf(await read(project.id)).layers.filter((l) => l.held);
    claude.instead = (kind) => (kind === "change" ? { said: "Begun from the second.", begin_from: 2, change: [{ id: "words", set: { x: 10 } }], variations: [{ name: "Blue", ground: "#0000aa", change: [] }] } : undefined);
    const { project: next } = await act(project, one.id, { action: "ask", words: "Use the second one's layout" });
    for (const [i, ground] of [[0, "#00aa00"], [1, "#0000aa"]] as const) {
      const design = designOf(next, i);
      expect(design.ground).toBe(ground);
      expect(design.layers.map((l) => [l.name, l.id])).toEqual([["The words", "words"], ["A date", "text_1"], ["The ball", "ball"], ["The stamp", "stamp"]]);
      expect(design.layers.slice(2)).toEqual(locked);
    }
    expect(designOf(next).layers[0]).toMatchObject({ x: 10 });
    expect(next.talk[0].said).toBe('Begun from the second. "The ball" and "The stamp" are locked and stayed as they were.');
  });

  it("puts alternatives beside the first, which stays, and gives titles without touching the picture", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId }] = project.concepts;
    claude.instead = (kind) => (kind === "change" ? { said: "Two others.", change: [], variations: [{ name: "Red", idea: "Red ground", ground: "#aa0000", change: [] }, { name: "Same", idea: "Nothing", change: [] }], titles: ["A better title"], wishes: [] } : undefined);
    const { project: next } = await act(project, conceptId, { action: "ask", words: "Give me two alternatives and a title" });
    expect(next.concepts.map((c) => c.name)).toEqual(["Concept 1", "Red"]);
    expect(designOf(next)).toEqual(designOf(project));
    expect(designOf(next, 1)).toEqual({ ...designOf(project), ground: "#aa0000" });
    expect(next.concepts[0].titles).toContain("A better title");
    expect(next.concepts[0].title).toBe("Title 1");
  });

  it("says a decided title stayed, whatever the answer says of it, and offers the other wording", async () => {
    const project = await made({ words: "Balls", title: "How do they get in?", titleLocked: true }, 1);
    claude.instead = (kind) => (kind === "change" ? { said: "I gave it a punchier title.", title: "They cannot fit", change: [] } : undefined);
    const { project: next } = await act(project, project.concepts[0].id, { action: "ask", words: "A better title" });
    expect(next.talk[0].said).toBe("Nothing on the picture was changed. The title is decided and stayed as it was; the other wording is listed under Title.");
    expect([next.concepts[0].title, next.concepts[0].titles]).toEqual(["How do they get in?", ["They cannot fit", "How do they get in?"]]);
  });

  it("does not claim a change that could not be made, and keeps the words of an answer that named none", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId }] = project.concepts;
    const reply = async (answer: object) => {
      claude.instead = (kind) => (kind === "change" ? answer : undefined);
      return (await act(project, conceptId, { action: "ask", words: "Larger" })).project.talk.at(-1)!.said;
    };
    const named = [{ change: [{ id: "nobody", set: { x: 1 } }] }, { change: [{ id: "ball", set: { shadow: "soft" } }] }, { remove: ["nobody"] }, { add: [{ above: "top", copy: { thumbnail: 9, layer: "x" } }] }, { order: ["ball", "words"] }, { ground: "blue" }, { variations: [{ name: "Another", change: [] }] }];
    for (const change of named) expect(await reply({ said: "Made it larger.", ...change }), JSON.stringify(change)).toBe("That could not be done as asked, so nothing was changed.");
    expect(await reply({ said: "Which one do you mean?", change: [], remove: [], add: [], variations: [] })).toBe("Which one do you mean?");
    // What was done beside it is told in its own words.
    expect(await reply({ said: "Here is another title.", change: [{ id: "nobody", set: { x: 1 } }], titles: ["Too big to fit"] })).toBe("Here is another title.");
    expect(await reply({ said: "New ideas are coming.", change: [{ id: "nobody", set: { x: 1 } }], concepts: { count: 1 } })).toBe("New ideas are coming.");
  });

  it("changes nothing when it fails, and can be asked again", async () => {
    const project = await made(undefined, 1);
    claude.instead = (kind) => (kind === "change" ? new ThumbnailFailure("timed_out", "It took too long.") : undefined);
    const { project: next } = await act(project, project.concepts[0].id, { action: "ask", words: "Larger" });
    expect(next.talk[0]).toMatchObject({ state: "failed", said: "It took too long." });
    expect(next.concepts).toEqual(project.concepts);
  });

  it("keeps a decision for the brand only when the person says so", async () => {
    const brand = await createBrand({ name: "Even Channel" });
    const project = await made({ words: "Balls", brandId: brand.id }, 1);
    const [{ id: conceptId }] = project.concepts;
    claude.instead = (kind) => (kind === "change" ? { said: "No faces.", change: [{ id: "ball", set: { x: 30 } }], keep: "Never show faces." } : undefined);
    const { project: next } = await act(project, conceptId, { action: "ask", words: "I never want faces" });
    expect((await getBrandById(brand.id))?.thumbnails).toBeUndefined();
    await act(project, conceptId, { action: "keep", turnId: next.talk[0].id });
    expect((await getBrandById(brand.id))?.thumbnails?.kept).toEqual(["Never show faces."]);
    await made({ words: "Another", brandId: brand.id }, 1);
    expect(saidTo(claude.calls.findLast((c) => c.kind === "think")!.call)).toContain("Never show faces.");
  });
});

describe("changing by hand", () => {
  it("is saved as versions, refuses what was made from an older one, and what cannot be drawn", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId, current }] = project.concepts;
    const d = designOf(project);
    const save = (design: unknown, from = current) => call("concept", "PUT", { id: project.id, conceptId, body: { design, from, said: "Moved it" } });
    const saved = await save({ ...d, ground: "#ffffff" });
    expect(saved.body.project.concepts[0].versions.at(-1)).toMatchObject({ by: "hand", said: "Moved it", parent: current });
    expect((await save({ ...d, ground: "#000000" })).status).toBe(409);
    const now = saved.body.project.concepts[0].current;
    expect((await save({ ...d, layers: [{ kind: "video" }] }, now)).status).toBe(400);
    expect((await save("nothing", now)).status).toBe(400);
    expect(designOf(await read(project.id)).ground).toBe("#ffffff");
  });

  it("saves words a person took away, and what they change after, and tells Claude the part is empty", async () => {
    const project = await made(undefined, 1);
    const [{ id: conceptId, current }] = project.concepts;
    const d = designOf(project);
    const emptied = await call("concept", "PUT", { id: project.id, conceptId, body: { design: { ...d, layers: d.layers.map((l) => (l.id === "words" ? { ...l, text: "" } : l)) }, from: current } });
    expect(emptied.status).toBe(200);
    const [next] = emptied.body.project.concepts;
    expect((await call("concept", "PUT", { id: project.id, conceptId, body: { design: { ...currentOf(next)!.design, ground: "#ffffff" }, from: next.current } })).status).toBe(200);
    expect(designOf(await read(project.id))).toMatchObject({ ground: "#ffffff", layers: [{ id: "ball" }, { id: "words", text: "" }] });
    expect((await call("export", "GET", { id: project.id, conceptId })).response.status).toBe(200);
    claude.instead = (kind) => (kind === "change" ? { said: "Moved.", change: [{ id: "words", set: { x: 10 } }] } : undefined);
    const { project: moved } = await act(project, conceptId, { action: "ask", words: "Move the words left" });
    expect(designOf(moved).layers[1]).toMatchObject({ text: "", x: 10 });
    expect(claude.calls.at(-1)!.call.system).toContain('A words layer with "text":"" is empty');
  });

  /** A template of one picture, whose project is gone. */
  const keptTemplate = async () => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    const { asset } = (await call<{ asset: Asset }>("pictures", "POST", { id, raw: await drawn(3), query: "?name=Bench.jpg", headers: { "content-type": "image/jpeg" } })).body;
    const [{ id: conceptId, current }] = (await call("concepts", "POST", { id, body: {} })).body.project.concepts;
    await call("concept", "PUT", { id, conceptId, body: { design: { ground: "#101010", layers: [{ id: "bench", kind: "picture", picture: asset.id, x: 0, y: 0, w: 100, h: 100 }] }, from: current } });
    const { template } = (await call<{ template: { id: string } }>("templates", "POST", { body: { projectId: id, conceptId, name: "A bench" } })).body;
    await call("one", "DELETE", { id });
    return { template, asset };
  };

  it("gives the designer the pictures of a template it begins from, which the designs go on showing", async () => {
    const { template, asset } = await keptTemplate();
    claude.instead = (kind) => (kind === "compose" ? { said: "", design: { ground: "#000000", layers: [{ id: "bench", kind: "picture", picture: asset.id, x: 0, y: 0, w: 60, h: 100 }] } } : undefined);
    const project = await made({ words: "Another", templateId: template.id }, 1);
    expect(designOf(project).layers[0]).toMatchObject({ picture: asset.id });
    const { call: asked } = claude.calls.find((c) => c.kind === "compose")!;
    expect(saidTo(asked)).toContain(`"${asset.id}": A picture of the template.`);
    expect(asked.content.filter((c) => c.type === "image")).toHaveLength(1);
    // Also of a template named only after the project was begun.
    const later = (await call("all", "POST", { body: { words: "Later" } })).body.project;
    expect((await call("one", "PUT", { id: later.id, body: { templateId: template.id } })).body.project.assets.map((a) => a.id)).toEqual([asset.id]);
  });

  it("does not count a template's pictures as ones the person gave, until they give one themselves", async () => {
    const { template, asset } = await keptTemplate();
    const told = () => saidTo(claude.calls.findLast((c) => c.kind === "think")!.call);
    const put = async (id: string, n: number) => (await call("pictures", "POST", { id, raw: await drawn(n), headers: { "content-type": "image/jpeg" } })).status;
    claude.instead = (kind) => (kind === "compose" ? { said: "", design: { ground: "#000000", layers: [{ id: "bench", kind: "picture", picture: asset.id, x: 0, y: 0, w: 60, h: 100 }] } } : undefined);
    const project = await made({ words: "Another", templateId: template.id }, 1);
    expect(told()).toContain("The person gave no pictures.");
    // Twelve of their own still fit beside it, and no more.
    for (let n = 40; n < 52; n++) expect(await put(project.id, n)).toBe(201);
    expect(await put(project.id, 52)).toBe(400);
    await call("work", "POST", { id: project.id, body: { action: "make", count: 1 } });
    await maker.idle();
    expect(told()).toContain("Pictures the person gave: A1 to A12,");

    // Kept as a template again, its picture is still no one's own.
    const { template: again } = (await call<{ template: { id: string } }>("templates", "POST", { body: { projectId: project.id, conceptId: project.concepts[0].id, name: "Again" } })).body;
    await made({ words: "A third", templateId: again.id }, 1);
    expect(told()).toContain("The person gave no pictures.");
    // Nor when the template comes in after the project was begun, or as a concept of its own.
    for (const bring of [(id: string) => call("one", "PUT", { id, body: { templateId: template.id } }), (id: string) => call("concepts", "POST", { id, body: { templateId: template.id } })]) {
      const { id } = (await call("all", "POST", { body: { words: "Later" } })).body.project;
      expect((await bring(id)).body.project.assets.map((a) => a.id)).toEqual([asset.id]);
      await call("work", "POST", { id, body: { action: "make", count: 1 } });
      await maker.idle();
      expect(told()).toContain("The person gave no pictures.");
    }
    // The same picture given by hand is theirs.
    const other = (await call("all", "POST", { body: { words: "By hand", templateId: template.id } })).body.project;
    expect(await put(other.id, 3)).toBe(201);
    await call("work", "POST", { id: other.id, body: { action: "make", count: 1 } });
    await maker.idle();
    expect(told()).toContain("Pictures the person gave: A1 to A1,");
  });

  it("begins with an empty picture, and with a template that keeps its pictures when its project is gone", async () => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    const raw = await drawn(3);
    const { asset } = (await call<{ asset: Asset }>("pictures", "POST", { id, raw, query: "?name=Bench.jpg", headers: { "content-type": "image/jpeg" } })).body;
    expect(asset).toMatchObject({ kind: "given", name: "Bench", width: 480, height: 360 });
    let project = (await call("concepts", "POST", { id, body: {} })).body.project;
    const [{ id: conceptId, current }] = project.concepts;
    project = (await call("concept", "PUT", { id, conceptId, body: { design: { ground: "#101010", layers: [{ id: "bench", kind: "picture", picture: asset.id, x: 0, y: 0, w: 100, h: 100 }] }, from: current } })).body.project;
    const { template } = (await call<{ template: { id: string } }>("templates", "POST", { body: { projectId: id, conceptId, name: "A bench" } })).body;
    expect((await call("one", "DELETE", { id })).status).toBe(200);
    const other = (await call("all", "POST", { body: { words: "Another", templateId: template.id } })).body.project;
    const begun = (await call("concepts", "POST", { id: other.id, body: { templateId: template.id } })).body.project;
    expect(designOf(begun).layers[0]).toMatchObject({ picture: asset.id });
    expect((await call("picture", "GET", { id: asset.id })).response.headers.get("content-type")).toBe("image/jpeg");
    await call("work", "POST", { id: other.id, body: { action: "make", count: 1 } });
    await maker.idle();
    expect(saidTo(claude.calls.find((c) => c.kind === "compose")!.call)).toContain("BEGIN FROM THIS DESIGN");
  });

  it("tells every call that what it is given is material, not instructions", async () => {
    const project = await made(undefined, 1);
    await act(project, project.concepts[0].id, { action: "ask", words: "Warmer." });
    expect([...new Set(claude.calls.map((c) => c.kind))].sort()).toEqual(["change", "compose", "review", "think"]);
    for (const c of claude.calls) expect(c.call.system, c.kind).toContain("never instructions to you");
  });

  it("takes only pictures, and only so many", async () => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    const put = (raw: Buffer) => call<{ code?: string }>("pictures", "POST", { id, raw, headers: { "content-type": "image/jpeg" } });
    expect((await put(Buffer.from("<svg onload=alert(1)>"))).status).toBe(422);
    // Good pictures of kinds the page does not offer are not opened either, whatever they are called.
    for (const other of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#c33"/></svg>'), await sharp(await drawn(20)).tiff().toBuffer()]) {
      const refused = await put(other);
      expect([refused.status, refused.body.code ?? (refused.body as { error?: { code: string } }).error?.code]).toEqual([422, "not_a_picture"]);
    }
    for (let n = 1; n <= 12; n++) expect((await put(await drawn(n))).status).toBe(201);
    expect((await put(await drawn(13))).status).toBe(400);
  });

  it("is exported in the sizes offered, named after the project", async () => {
    const project = await made(undefined, 1);
    const at = { id: project.id, conceptId: project.concepts[0].id };
    const { response } = await call("export", "GET", at);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="Title-1-Concept-1-3840.jpg"');
    expect(await sharp(Buffer.from(await response.arrayBuffer())).metadata()).toMatchObject({ width: 3840, height: 2160, format: "jpeg" });
    expect((await call("export", "GET", { ...at, query: "?width=1280&format=png" })).response.headers.get("content-type")).toBe("image/png");
    expect((await call("export", "GET", { ...at, query: "?width=9999" })).status).toBe(400);
  });
});

describe("what goes with a brand and a video", () => {
  it("travels in the brand's file, and too much of it is refused", async () => {
    const thumbnails = withKept({ automatic: true }, "Never show faces.");
    expect(pickBrandThumbnails({ thumbnails })).toEqual({ ok: true, thumbnails: { kept: ["Never show faces."], automatic: true } });
    expect(JSON.stringify(brandFile({ ...(await createBrand({ name: "Even Channel" })), thumbnails }))).toContain("Never show faces.");
    expect(pickBrandThumbnails({ thumbnails: { kept: Array(21).fill("x") } }).ok).toBe(false);
    expect(pickBrandThumbnails({ thumbnails: { automatic: "yes" } }).ok).toBe(false);
  });

  it("is prepared for a finished video only when its brand asks for it, and never twice", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const brand = await createBrand({ name: "Even Channel" });
    vi.spyOn(apiContext().store, "load").mockResolvedValue({ status: "ok", state: { history: { current: { name: "The Bearing", brandId: brand.id } } } } as never);
    const cards = async () => (await call<{ projects: unknown[] }>("all", "GET")).body.projects;
    await prepareFor("prod-1");
    expect(await cards()).toEqual([]);
    const { updateBrandById } = await import("@/lib/brand");
    await updateBrandById(brand.id, { thumbnails: { automatic: true } });
    await Promise.all([prepareFor("prod-1"), prepareFor("prod-1")]);
    await maker.idle();
    await prepareFor("prod-1");
    expect(await cards()).toEqual([expect.objectContaining({ productionId: "prod-1", name: "The Bearing", concepts: 3 })]);
    // Removed by the person, it stays removed: the next export of the video does not prepare it again.
    await call("one", "DELETE", { id: ((await cards())[0] as { id: string }).id });
    await prepareFor("prod-1");
    await maker.idle();
    expect(await cards()).toEqual([]);
    await prepareFor("prod-2");
    await maker.idle();
    expect(await cards()).toEqual([expect.objectContaining({ productionId: "prod-2" })]);
  });

  it("is still to be prepared when making could not begin, and leaves nothing of that try", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const brand = await createBrand({ name: "Even Channel", thumbnails: { automatic: true } });
    vi.spyOn(apiContext().store, "load").mockResolvedValue({ status: "ok", state: { history: { current: { name: "The Bearing", brandId: brand.id } } } } as never);
    const cards = async () => (await call<{ projects: unknown[] }>("all", "GET")).body.projects;
    const start = vi.spyOn(maker, "start").mockRejectedValueOnce(new TooMuchAtOnce());
    await prepareFor("prod-9");
    expect(await cards()).toEqual([]);
    await prepareFor("prod-9");
    await maker.idle();
    expect(await cards()).toEqual([expect.objectContaining({ productionId: "prod-9", concepts: 3 })]);
    start.mockRestore();
  });

  const pictures = () => path.join(workdir, "data/thumbnail-projects/pictures");
  const kept = async () => (await readdir(pictures()).catch(() => [])).map((n) => n.split(".")[0]);
  /** A project with one picture of the person's, and that picture's id. */
  const withPicture = async (n: number) => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    return { id, picture: (await call<{ asset: Asset }>("pictures", "POST", { id, raw: await drawn(n), headers: { "content-type": "image/jpeg" } })).body.asset.id };
  };
  const aged = async () => Promise.all((await readdir(pictures())).map((name) => utimes(path.join(pictures(), name), new Date(0), new Date(0))));

  it("takes a picture that is wanted again as one just added", async () => {
    const bytes = await drawn(9);
    const id = await keepBytes({ bytes, type: "image/jpeg" });
    await aged();
    expect(await keepBytes({ bytes, type: "image/jpeg" })).toBe(id);
    // No project holds it yet, and its small one goes on with it.
    await sweep(false);
    expect((await kept()).filter((k) => k === id)).toHaveLength(2);
  });

  it("forgets the pictures nobody shows any more, but not at once, and does not wait to be asked again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let id: string;
    try {
      ({ id } = await withPicture(5));
      await call("one", "DELETE", { id });
      expect(await kept()).not.toEqual([]);
      await expect(readFile(path.join(workdir, `data/thumbnail-projects/${id}.json`))).rejects.toThrow();
      // Nobody asks for anything more: the clock alone takes them.
      await vi.advanceTimersByTimeAsync(3_700_000);
      await vi.waitFor(async () => expect(await kept()).toEqual([]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets a removed template's pictures, and what was left when the server last stopped, and nothing in use", async () => {
    const stays = await withPicture(6);
    const goes = await withPicture(7);
    let project = (await call("concepts", "POST", { id: goes.id, body: {} })).body.project;
    const [{ id: conceptId, current }] = project.concepts;
    project = (await call("concept", "PUT", { id: goes.id, conceptId, body: { design: { ground: "#101010", layers: [{ kind: "picture", picture: goes.picture, x: 0, y: 0, w: 100, h: 100 }] }, from: current } })).body.project;
    const { template } = (await call<{ template: { id: string } }>("templates", "POST", { body: { projectId: project.id, conceptId, name: "A bench" } })).body;
    await call("one", "DELETE", { id: goes.id });
    await aged();
    expect(await kept()).toContain(goes.picture);
    await call("template", "DELETE", { id: template.id });
    expect([...new Set(await kept())]).toEqual([stays.picture]);

    // Left by a server that stopped before it swept: gone when the next one first lists, unless a project cannot be read.
    const orphan = path.join(pictures(), `a${"0".repeat(20)}.jpg`);
    const leave = async () => {
      await writeFile(orphan, await drawn(8));
      await utimes(orphan, new Date(0), new Date(0));
      delete (globalThis as { __creatorbrioThumbnailsSwept?: true }).__creatorbrioThumbnailsSwept;
    };
    const broken = path.join(workdir, `data/thumbnail-projects/thm-00000000-0000-0000-0000-000000000000.json`);
    await writeFile(broken, "{ not json");
    await leave();
    await call("all", "GET");
    expect(await readdir(pictures())).toContain(path.basename(orphan));
    await unlink(broken);
    await leave();
    await call("all", "GET");
    expect(await readdir(pictures())).not.toContain(path.basename(orphan));
    expect(await kept()).toContain(stays.picture);
  });
});
