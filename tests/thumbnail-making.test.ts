/**
 * Making thumbnails through its real routes (#614), with stand-ins for Claude,
 * the video and the browser that draws: a person's only; every step kept, so
 * a stop, a failure or a restart repeats nothing; a change in words touches
 * what it names; and what the person decides goes with their brand.
 */
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/video/thumbnails/make/paint", async (original) => ({
  ...(await original<typeof import("@/lib/video/thumbnails/make/paint")>()),
  paint: async (_design: unknown, { width, format }: { width: number; format: "jpeg" | "png" }) => sharp({ create: { width, height: (width * 9) / 16, channels: 3, background: "#204060" } }).toFormat(format).toBuffer(),
  fitWords: async (design: unknown) => ({ design, measured: [] }),
}));
vi.mock("@/lib/vision/vision", async (original) => ({ ...(await original<typeof import("@/lib/vision/vision")>()), visionReady: async () => false, see: async (pictures: unknown[]) => pictures.map(() => null) }));

import { createBrand, getBrandById } from "@/lib/brand";
import { pickBrandThumbnails, withKept } from "@/lib/brand-thumbnails";
import { brandFile } from "@/lib/brand-file";
import { ThumbnailFailure } from "@/lib/video/thumbnails/claude";
import { prepareFor } from "@/lib/video/thumbnails/make/begin";
import type { Design } from "@/lib/video/thumbnails/make/design";
import { Maker, makeWith } from "@/lib/video/thumbnails/make/maker";
import { currentOf, type Asset, type Project } from "@/lib/video/thumbnails/make/project";
import { changeProject } from "@/lib/video/thumbnails/make/store";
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

  it("takes only pictures, and only so many", async () => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    const put = (raw: Buffer) => call<{ code?: string }>("pictures", "POST", { id, raw, headers: { "content-type": "image/jpeg" } });
    expect((await put(Buffer.from("<svg onload=alert(1)>"))).status).toBe(422);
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
  });

  it("forgets the pictures nobody shows any more, but not at once", async () => {
    const { id } = (await call("all", "POST", { body: {} })).body.project;
    await call("pictures", "POST", { id, raw: await drawn(5), headers: { "content-type": "image/jpeg" } });
    const folder = path.join(workdir, "data/thumbnail-projects/pictures");
    expect((await readdir(folder)).length).toBeGreaterThan(0);
    await call("one", "DELETE", { id });
    expect((await readdir(folder)).length).toBeGreaterThan(0);
    await expect(readFile(path.join(workdir, `data/thumbnail-projects/${id}.json`))).rejects.toThrow();
  });
});
