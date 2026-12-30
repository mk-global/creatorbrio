/**
 * Learning from a reference video through the real routes (#529): what is
 * looked at, what is kept, what is never sent or shown, and what happens when
 * a request stops, fails or is asked again. A stand-in answers for Claude and
 * reads the code on each sheet from its pixels.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { claudeMotionCaller, MotionFailure, type MotionCall } from "@/lib/video/motion/assistant";
import type { GraphicView, MotionJob } from "@/lib/video/motion/library-types";
import type { ReferenceAnimation, ReferenceView } from "@/lib/video/motion/reference-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { restartApi } from "./helpers/api-contexts";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { CLIP, makeReferenceClip } from "./helpers/reference-clips";
import { codeOn } from "./helpers/sheet-code.mjs";
import { STUDIO_ORIGIN } from "./helpers/studio-routes";

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>;
const load = {
  references: () => import("@/app/api/video/motion/references/route"),
  reference: () => import("@/app/api/video/motion/references/[id]/route"),
  video: () => import("@/app/api/video/motion/references/[id]/video/route"),
  pictures: () => import("@/app/api/video/motion/references/[id]/pictures/route"),
  jobs: () => import("@/app/api/video/motion/jobs/route"),
  job: () => import("@/app/api/video/motion/jobs/[id]/route"),
  graphics: () => import("@/app/api/video/motion/graphics/route"),
  graphic: () => import("@/app/api/video/motion/graphics/[id]/route"),
  restore: () => import("@/app/api/video/motion/graphics/[id]/restore/route"),
} as const;

interface Options {
  id?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: string;
}
async function respond(route: keyof typeof load, method: string, { id = "", body, headers, query = "" }: Options = {}): Promise<Response> {
  const handler = ((await load[route]()) as unknown as Record<string, Handler>)[method];
  const sent = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", ...(method === "GET" ? {} : { origin: STUDIO_ORIGIN }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers };
  return handler(new Request(`${STUDIO_ORIGIN}/api/video/motion/x${query}`, { method, headers: sent, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
}
async function call<T = { error: { code: string; message: string } }>(route: keyof typeof load, method: string, options?: Options): Promise<{ status: number; body: T }> {
  const response = await respond(route, method, options);
  return { status: response.status, body: (await response.json()) as T };
}

let workdir: string;
let clips: string;
let clip: string;
let originalCwd: string;
const calls: MotionCall[] = [];
/** How the stand-in answers each kind of call. */
type Answer = (call: MotionCall) => unknown;
let answers: { study: Answer; find: Answer; design: Answer; look: Answer; compare: Answer };

const kindOf = (c: MotionCall): keyof typeof answers => (c.input.includes("YOUR DESIGN:") ? "look" : c.input.includes("THE LIBRARY HAS:") ? "compare" : c.files.size === 0 ? "design" : /Give (at most|every)/.test(c.input) ? "find" : "study");
const made = (kind: keyof typeof answers) => calls.filter((c) => kindOf(c) === kind);
const codes = (c: MotionCall) => Promise.all([...c.files.values()].map(codeOn));

const TECHNIQUE = {
  name: "Label dropped in for Maya Lindqvist",
  summary: "A label for Maya Lindqvist appears low on the left, holds and leaves.",
  first: 0.5, last: 2.5, startsBefore: false, endsAfter: false,
  steps: [{ at: 0.5, what: "The label appears at once." }, { at: 0.6, what: "It holds, saying the quiet ones are listening, for about 2 seconds." }],
  look: "A small box low on the left. DEEPFIELD is written above it.", over: "footage", notes: ["How it leaves is not certain."],
  leftOut: { words: ["the quiet ones are listening", "biologist"], marks: ["Maya Lindqvist", "Deepfield"] },
};
const DESIGN = structuredClone(STARTERS.find((s) => s.id === "starter-lower-third")!.design);
for (const input of DESIGN.inputs) if ("default" in input && typeof input.default === "string") input.default = "Sample words";
const designed = (change: Record<string, unknown> = {}) => ({
  name: "A label that drops in", description: "It appears low on the left.", category: "character", tags: ["label"], editorial: { purpose: "p", useWhen: "u", avoidWhen: "a", mood: ["calm"], energy: "calm" }, note: "Made from the technique.",
  design: structuredClone(DESIGN), ...change,
});
const studied: Answer = async (c) => ({ sheets: await codes(c), verdict: "graphic", why: "A label.", technique: TECHNIQUE });

const jobsOf = async () => (await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs;
const settled = async () => {
  await (globalThis as { __creatorbrioMotionJobs?: { idle(): Promise<void> } }).__creatorbrioMotionJobs!.idle();
  return jobsOf();
};
const ask = (body: Record<string, unknown>) => call<{ job: MotionJob; error: { code: string; message: string } }>("jobs", "POST", { body: { instruction: "", ...body } });
const add = async (file = clip) => (await call<{ reference: ReferenceView }>("references", "POST", { body: { path: file } })).body.reference;
const read = async (id: string) => (await call<{ reference: ReferenceView }>("reference", "GET", { id })).body.reference;
const graphic = async (id: string) => (await call<{ graphic: GraphicView }>("graphic", "GET", { id })).body.graphic;
const correct = (id: string, a: ReferenceAnimation, change: Record<string, unknown> = {}) =>
  call<{ reference: ReferenceView; error: { code: string } }>("reference", "PUT", { id, body: { animationId: a.id, revision: a.revision, summary: a.technique!.summary, steps: a.technique!.steps, ...change } });
// These read real video: the same test takes 3 seconds on a quiet machine and 30 on a busy one.
vi.setConfig({ testTimeout: 120_000 });
/** A clip of the test's own, so nothing another test did to one matters. */
let copies = 0;
const own = async () => {
  const to = path.join(clips, `Secret Channel, copy ${++copies}.mp4`);
  await writeFile(to, await readFile(clip));
  return to;
};
/** A video of the test's own with its label studied. */
const study = async (file?: string) => {
  const { id } = await add(file ?? (await own()));
  await ask({ kind: "study", referenceId: id, startUs: 500_000, endUs: 3_500_000 });
  await settled();
  const reference = await read(id);
  return { id, animation: reference.animations[0] };
};
const listed = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true }).catch(() => [])).map(String).sort();

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-reference-")));
  clips = path.join(workdir, "Somebody Private");
  process.chdir(workdir);
  await mkdir(clips);
  await symlink(path.join(originalCwd, "node_modules"), path.join(workdir, "node_modules"));
  vi.stubEnv("CREATORBRIO_SCENE_SUMMARIES", "off");
  if (!FFMPEG_MISSING) clip = await makeReferenceClip(clips, "Secret Channel.mp4");
});
afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});
const fresh = async () => {
  const { MotionJobs } = await import("@/lib/video/motion/jobs");
  (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = new MotionJobs({
    caller: async (c) => {
      calls.push(c);
      return answers[kindOf(c)](c);
    },
    sheet: async () => Buffer.from("png"),
  });
};
beforeEach(async () => {
  calls.length = 0;
  answers = { study: studied, find: () => ({ sheets: [], found: [] }), design: () => designed(), look: () => ({ good: true }), compare: () => ({ same: "" }) };
  await fresh();
});

// Whatever is asked of Claude, it is never told what the video is called or where it is.
afterEach(() => {
  const told = calls.map((c) => c.input + c.system + [...c.files.keys()].join()).join();
  for (const secret of ["Secret Channel", "Somebody Private", workdir]) expect(told).not.toContain(secret);
});

describe.skipIf(FFMPEG_MISSING)("choosing a video", () => {
  it("reads it where it lies, and tells neither its place nor adds it to the media library", async () => {
    const reference = await add();
    expect(reference).toMatchObject({ name: "Secret Channel.mp4", width: 640, height: 360, search: null, animations: [] });
    expect(reference.durationUs).toBeCloseTo(CLIP.seconds * 1e6, -5);
    // Chosen again it is the same one.
    expect((await add()).id).toBe(reference.id);
    const everything = JSON.stringify([reference, await read(reference.id), (await call("references", "GET")).body]);
    expect(everything).not.toContain("Somebody Private");
    expect((await listed(path.join(workdir, "data"))).filter((f) => f.startsWith("video-media/objects/"))).toEqual([]);
  });

  it("refuses what is no video of the person's", async () => {
    const text = path.join(clips, "text.mp4");
    await writeFile(text, "this only says it is a video");
    const link = path.join(clips, "link.mp4");
    await symlink(clip, link);
    const inside = path.join(workdir, "data/inside.mp4");
    await writeFile(inside, await readFile(clip));
    for (const [given, status, code] of [
      [text, 415, "unsupported_media"],
      [clips, 400, "not_a_file"],
      [inside, 400, "inside_data_directory"],
      [path.join(clips, "nobody.mp4"), 404, "not_found"],
      ["Secret Channel.mp4", 400, "invalid_path"],
      [7, 400, "invalid_path"],
    ] as const) {
      const refused = await call("references", "POST", { body: { path: given } });
      expect([String(given).split("/").pop(), refused.status, refused.body.error.code]).toEqual([String(given).split("/").pop(), status, code]);
      expect(JSON.stringify(refused.body)).not.toContain("Somebody Private");
    }
    // A link is followed or refused by the same rule an import has; it is never the way into the app's own data.
    const linked = path.join(clips, "into-data.mp4");
    await symlink(inside, linked);
    expect((await call("references", "POST", { body: { path: linked } })).status).toBe(400);
    await rm(inside);
  });

  it("takes a request for pictures the page dropped as no fault", async () => {
    const { id } = await add();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const dropped = new AbortController();
      const headers = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio" };
      const asked = (await load.pictures()).GET(new Request(`${STUDIO_ORIGIN}/api/video/motion/x?startUs=0&endUs=2000000`, { headers, signal: dropped.signal }), { params: Promise.resolve({ id }) });
      dropped.abort();
      expect((await asked).status).toBe(499);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("plays it in parts, shows a stretch as pictures, and says so when the file is not the one that was chosen", async () => {
    const file = await own();
    const { id } = await add(file);
    const part = await respond("video", "GET", { id, headers: { range: "bytes=0-99", "x-creatorbrio-request": "", "sec-fetch-dest": "video" } });
    expect([part.status, part.headers.get("content-type"), (await part.arrayBuffer()).byteLength]).toEqual([206, "video/mp4", 100]);
    const shown = await respond("pictures", "GET", { id, query: "?startUs=0&endUs=2000000" });
    expect([shown.status, shown.headers.get("content-type"), shown.headers.get("cache-control")]).toEqual([200, "image/jpeg", "no-store"]);
    expect((await sharp(Buffer.from(await shown.arrayBuffer())).metadata()).width).toBeGreaterThan(1_000);
    for (const query of ["", "?startUs=0&endUs=9000000000", "?startUs=1000&endUs=2000", "?startUs=-1&endUs=2000000", "?startUs=3000000&endUs=2000000"]) {
      const status = (await respond("pictures", "GET", { id, query })).status;
      // The end is held to the video, which is shorter than one examination.
      expect([query, status]).toEqual([query, query.includes("9000000000") ? 200 : 400]);
    }
    await utimes(file, new Date(), new Date(Date.now() - 60_000));
    expect((await call("video", "GET", { id })).body.error.code).toBe("reference_changed");
    expect(await ask({ kind: "study", referenceId: id, startUs: 0, endUs: 2_000_000 })).toMatchObject({ status: 409, body: { error: { code: "reference_changed" } } });
    expect(calls).toHaveLength(0);
  });

  it("refuses agents, other sites and pages without the Studio's header, for every method of every route", async () => {
    const { id } = await add();
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const agent = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-any", "run-any")}` };
    for (const headers of [agent, { "sec-fetch-site": "cross-site" }, { "x-creatorbrio-request": "" }] as Record<string, string>[])
      for (const route of ["references", "reference", "video", "pictures", "jobs"] as const)
        for (const method of Object.keys(await load[route]()).filter((name) => /^[A-Z]+$/.test(name)))
          expect(headers === agent ? [403] : [401, 403], `${method} ${route}`).toContain((await respond(route, method, { id, headers, query: "?startUs=0&endUs=2000000", ...(method === "GET" ? {} : { body: { path: clip, kind: "study", instruction: "", referenceId: id, startUs: 0, endUs: 2_000_000 } }) })).status);
    expect(calls).toHaveLength(0);
    expect((await read(id)).animations).toEqual([]);
  });
});

describe.skipIf(FFMPEG_MISSING)("studying one animation", () => {
  it("looks at every moment of the stretch: the label is in the pictures from when it comes, and the cut is too", async () => {
    await study();
    expect(calls).toHaveLength(1);
    const [{ files, input, system }] = calls;
    // Three seconds at the video's own thirty pictures, fifteen on a sheet.
    expect(files.size).toBe(6);
    const cells: { label: boolean; first: boolean }[] = [];
    const scale = 382 / 640;
    for (const bytes of files.values()) {
      const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
      expect(info.width).toBeLessThanOrEqual(2_000);
      const size = { width: 382, height: 2 * Math.round((360 * scale) / 2) };
      const at = (cell: number, x: number, y: number) => {
        const px = 10 + (cell % 5) * (size.width + 10) + Math.round(x * scale);
        const py = 26 + 10 + Math.floor(cell / 5) * (size.height + 36) + 26 + Math.round(y * scale);
        return [0, 1, 2].map((c) => data[(py * info.width + px) * 3 + c]);
      };
      for (let cell = 0; cell < 15; cell++) {
        const [r, g, b] = at(cell, CLIP.label.x + 100, CLIP.label.y + 25);
        // The first shot has a green bar here, and the second none.
        const [, bar] = at(cell, 150, 60);
        cells.push({ label: r > 200 && g < 60 && b < 60, first: bar > 150 });
      }
    }
    expect(cells.findIndex((c) => c.label)).toBe(15);
    expect(cells.filter((c) => c.label)).toHaveLength(60);
    expect(cells.slice(0, 45).every((c) => c.first)).toBe(true);
    expect(cells.slice(45).some((c) => c.first)).toBe(false);
    expect(input).toContain("3.0 seconds");
    for (const secret of ["Secret Channel", "Somebody Private", workdir]) expect(input + system + [...files.keys()].join()).not.toContain(secret);
  });

  it("keeps how it moves, with its words and names taken out, and no picture of it", async () => {
    const { id, animation } = await study();
    expect(animation).toMatchObject({ startUs: 500_000, endUs: 3_500_000, why: null, revision: 1, problem: null, graphicId: null });
    expect(animation.technique).toMatchObject({ fromUs: 500_000, toUs: 2_500_000, over: "footage", steps: ["0.0 s: The label appears at once.", "0.1 s: It holds, saying \u2026, for about 2 seconds."] });
    const sent = JSON.stringify(await read(id));
    for (const theirs of ["Maya", "Lindqvist", "DEEPFIELD", "quiet ones", "leftOut"]) expect(sent).not.toContain(theirs);
    const kept = await listed(path.join(workdir, "data"));
    expect(kept.filter((f) => /\.(jpe?g|png|mp4)$/.test(f))).toEqual([]);
  });

  it("takes nothing from an answer about pictures that were not looked at, and says what it could not read", async () => {
    answers.study = async (c) => ({ sheets: (await codes(c)).slice(1), verdict: "graphic", why: "A guess.", technique: TECHNIQUE });
    const { id, animation } = await study();
    expect((await jobsOf())[0]).toMatchObject({ kind: "study", status: "failed", error: { code: "assistant_failed" } });
    expect(animation).toMatchObject({ technique: null, revision: 0 });

    answers.study = async (c) => ({ sheets: await codes(c), verdict: "no_graphic", why: "Two people talk in a kitchen." });
    await ask({ kind: "study", referenceId: id, animationId: animation.id });
    expect((await settled())[0]).toMatchObject({ status: "done", note: expect.stringContaining("Two people talk in a kitchen.") });
    expect((await read(id)).animations).toMatchObject([{ technique: null, problem: { code: "no_graphic", message: expect.stringContaining("only footage") } }]);
    // Nothing can be made of what was not read.
    expect(await ask({ kind: "create", instruction: "Make it", referenceId: id, animationId: animation.id })).toMatchObject({ status: 409, body: { error: { code: "not_studied" } } });

    answers.study = studied;
    await ask({ kind: "study", referenceId: id, animationId: animation.id });
    await settled();
    expect((await read(id)).animations).toMatchObject([{ problem: null, technique: { over: "footage" } }]);
  });

  it("looks at what was asked for when it is studied again, and leaves what the person wrote meanwhile", async () => {
    const { id } = await add(await own());
    answers.study = () => {
      throw new MotionFailure("timed_out", "This took too long.");
    };
    await ask({ kind: "study", referenceId: id, startUs: 500_000, endUs: 3_500_000, instruction: "the way the label comes in" });
    await settled();
    answers.study = studied;
    const [{ id: animationId }] = (await read(id)).animations;
    await ask({ kind: "study", referenceId: id, animationId });
    await settled();
    expect(calls.map((c) => c.input.includes("INTERESTED IN: the way the label comes in"))).toEqual([true, true]);

    let go = () => {};
    let reached = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    const studying = new Promise<void>((resolve) => (reached = resolve));
    answers.study = async (c) => (reached(), await held, studied(c));
    await ask({ kind: "study", referenceId: id, animationId });
    await studying;
    const mine = "Mine, written while it was studied.";
    expect((await correct(id, (await read(id)).animations[0], { summary: mine })).status).toBe(200);
    go();
    await settled();
    expect((await read(id)).animations[0].technique!.summary).toBe(mine);
  });

  it("refuses stretches and requests it cannot mean before anything is asked", async () => {
    const { id } = await add();
    const about = { kind: "study", referenceId: id };
    for (const body of [
      { ...about, startUs: 0, endUs: 200_000 }, { ...about, startUs: 2_000_000, endUs: 1_000_000 }, { ...about, startUs: 0.5, endUs: 2_000_000 }, about,
      { ...about, startUs: 0, endUs: 2_000_000, graphicId: "starter-quote" }, { ...about, startUs: 0, endUs: 2_000_000, instruction: "x".repeat(501) },
      { kind: "study", startUs: 0, endUs: 2_000_000 }, { kind: "search" }, { kind: "search", referenceId: id, count: 9 }, { kind: "search", referenceId: id, count: 0 }, { kind: "search", referenceId: id, resume: true },
      { kind: "create", instruction: "x", referenceId: id },
    ])
      expect([body, (await ask(body)).status]).toEqual([body, 400]);
    for (const body of [{ ...about, referenceId: "reference-nobody", startUs: 0, endUs: 2_000_000 }, { ...about, referenceId: "../brands", startUs: 0, endUs: 2_000_000 }, { ...about, animationId: "animation-nobody" }]) expect([body, (await ask(body)).status]).toEqual([body, 404]);
    expect(calls).toHaveLength(0);
    expect((await read(id)).search).toBeNull();
  });

  it("takes the person's corrections, over the reading they were made on, and nothing else from them", async () => {
    const { id, animation } = await study();
    const mine = { summary: "A label slides in from the left.", steps: ["0.0 s: It slides in over half a second.", "Then it holds."] };
    const saved = await correct(id, animation, mine);
    expect(saved).toMatchObject({ status: 200, body: { reference: { animations: [{ revision: 2, technique: { ...mine, fromUs: 500_000 } }] } } });
    expect(await correct(id, animation, mine)).toMatchObject({ status: 409, body: { error: { code: "description_changed" } } });
    const now = saved.body.reference.animations[0];
    for (const change of [{ leftOut: { words: [], marks: [] } }, { look: "Mine" }, { steps: [] }, { steps: Array.from({ length: 17 }, () => "x") }, { steps: ["x".repeat(301)] }, { summary: "" }, { steps: ["two\nlines"] }]) expect([change, (await correct(id, now, change)).status]).toEqual([change, 400]);
    expect((await read(id)).animations[0]).toEqual(now);
  });
});

describe.skipIf(FFMPEG_MISSING)("making a graphic from it", () => {
  const make = (id: string, a: ReferenceAnimation, change: Record<string, unknown> = {}) => ask({ kind: "create", instruction: "Make a reusable graphic with this technique.", referenceId: id, animationId: a.id, ...change });

  it("is made from the person's words, compared with the original, and remembers where it was learned", async () => {
    const { id, animation } = await study();
    await correct(id, animation, { summary: "A label slides in from the left." });
    expect((await make(id, animation)).status).toBe(202);
    const [job] = await settled();
    expect(job).toMatchObject({ kind: "create", status: "done", error: null });
    expect(JSON.stringify(job)).not.toContain("learning");
    const [design] = made("design");
    expect(design.input).toContain("A label slides in from the left.");
    expect(design.input).not.toMatch(/Maya|Deepfield|quiet ones|Secret Channel/i);
    // The look is given the original, in grey and too coarse to read, at as many moments as its own.
    const [look] = made("look");
    expect([...look.files.keys()].sort()).toEqual(["reference.jpg", "tall.png", "wide.png"]);
    expect(look.input).toContain('"reference.jpg"');
    const { width, height } = await sharp(look.files.get("reference.jpg")!).metadata();
    expect([width, height]).toEqual([5 * 250 + 10, 2 * (136 + 36) + 10]);

    const from = { referenceId: id, animationId: animation.id, startUs: 500_000, endUs: 3_500_000 };
    const first = await graphic(job.resultId!);
    expect(first).toMatchObject({ brandId: null, origin: "created", learnedFrom: from });
    expect((await read(id)).animations[0].graphicId).toBe(first.id);

    // It says so after a change, going back, a copy and a variation.
    await ask({ kind: "change", instruction: "Slower", graphicId: first.id });
    await settled();
    expect(made("design")[1].input).toContain("THE TECHNIQUE");
    expect(made("design")[1].input).toContain("counted until it looked still");
    expect(await graphic(first.id)).toMatchObject({ revision: 2, learnedFrom: from });
    await call("restore", "POST", { id: first.id, body: { version: 1 } });
    expect(await graphic(first.id)).toMatchObject({ revision: 3, learnedFrom: from });
    const copy = (await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: first.id } })).body.graphic;
    await ask({ kind: "variation", instruction: "Warmer", graphicId: first.id });
    const [variation, , creation] = await settled();
    // The page says that these send pictures of the video when they are asked again.
    expect([variation.compared, creation.compared]).toEqual([true, undefined]);
    for (const made of [copy, await graphic(variation.resultId!)]) expect(made.learnedFrom).toMatchObject(from);
    // The original's graphic stays the one that was made of it.
    expect((await read(id)).animations[0].graphicId).toBe(first.id);
  });

  it("never keeps the reference's names or phrases, in a first design or in a correction", async () => {
    const { id, animation } = await study();
    const design = structuredClone(DESIGN);
    const text = design.inputs.find((i) => "default" in i && typeof i.default === "string")! as { default: string };
    text.default = "Deepfield";
    let first = true;
    answers.design = () => (first ? ((first = false), designed({ design, description: "It says The quiet ones are listening." })) : designed());
    // A look that takes a title of one word.
    answers.look = () => ({ good: false, design });
    await make(id, animation);
    const [job] = await settled();
    expect(made("design")).toHaveLength(2);
    expect(made("design")[1].input).toContain('the words "deepfield" come from the video');
    expect(made("design")[1].input).toContain('the words "the quiet ones are listening" come from the video');
    expect(job.status).toBe("done");
    expect(JSON.stringify(await graphic(job.resultId!))).not.toMatch(/Deepfield|quiet ones/i);
    // A name the person asks for is theirs to use.
    answers.design = () => designed({ design });
    answers.look = () => ({ good: true });
    await make(id, animation, { instruction: "A title that says Deepfield" });
    expect(JSON.stringify((await graphic((await settled())[0].resultId!)).content)).toContain("Deepfield");
  });

  it("counts only what the person wrote as theirs: a name that stayed in small letters does not excuse itself", async () => {
    answers.study = async (c) => ({ sheets: await codes(c), verdict: "graphic", why: "A mark.", technique: { ...TECHNIQUE, summary: "The deepfield wordmark grows." } });
    const { id, animation } = await study();
    expect(animation.technique!.summary).toContain("deepfield");
    const design = structuredClone(DESIGN);
    (design.inputs.find((i) => "default" in i && typeof i.default === "string")! as { default: string }).default = "Deepfield";
    let first = true;
    answers.design = () => (first ? ((first = false), designed({ design })) : designed());
    // Correcting another line does not make this one theirs.
    const corrected = await correct(id, animation, { steps: ["0.0 s: It grows from the middle."] });
    await make(id, animation);
    expect(JSON.stringify((await graphic((await settled())[0].resultId!)).content)).not.toMatch(/deepfield/i);
    expect(made("design")).toHaveLength(2);
    // Written by them, it is, and what they wrote before stays theirs.
    const both = await correct(id, corrected.body.reference.animations[0], { summary: "Our own Deepfield wordmark grows." });
    expect(both.body.reference.animations[0].technique!.corrected).toEqual(["Our own Deepfield wordmark grows.", "0.0 s: It grows from the middle."]);
    answers.design = () => designed({ design });
    await make(id, animation);
    expect(JSON.stringify((await graphic((await settled())[0].resultId!)).content)).toContain("Deepfield");
  });

  it("uses the description as it was when asked, whatever is corrected or forgotten meanwhile", async () => {
    const { id, animation } = await study();
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    // Two others keep it waiting.
    answers.design = async (c) => (c.input.includes("Hold the line") ? (await held, designed()) : designed());
    await ask({ kind: "create", instruction: "Hold the line, one" });
    await ask({ kind: "create", instruction: "Hold the line, two" });
    await make(id, animation);
    await correct(id, animation, { summary: "Corrected too late for this one." });
    expect((await call("reference", "DELETE", { id })).status).toBe(200);
    go();
    const job = (await settled()).find((j) => j.reference?.id === id && j.kind === "create")!;
    expect(job.status).toBe("done");
    const design = made("design").find((c) => c.input.includes("THE TECHNIQUE"))!;
    expect(design.input).toContain("appears low on the left");
    expect(design.input).not.toContain("too late");
    // Without the video there is nothing to compare with, and the look is made all the same.
    const look = made("look").find((c) => c.input.includes("THE TECHNIQUE"))!;
    expect([...look.files.keys()].sort()).toEqual(["tall.png", "wide.png"]);
    expect(look.input).not.toContain("reference.jpg");
    expect((await graphic(job.resultId!)).learnedFrom).toMatchObject({ referenceId: id });
    expect((await call("reference", "GET", { id })).status).toBe(404);
  });

  it("says so when Claude was not allowed to look at what it made", async () => {
    const { id, animation } = await study();
    answers.look = () => {
      throw new MotionFailure("pictures_refused", "Claude was not allowed to open the pictures.");
    };
    await make(id, animation);
    const [job] = await settled();
    expect(job).toMatchObject({ status: "done", error: null, note: expect.stringMatching(/not allowed to open the pictures.*not looked at.*Made from the technique\.$/) });
    expect(job.resultId).not.toBeNull();
    // The same for a graphic that was only described.
    await ask({ kind: "create", instruction: "A quiet label" });
    expect((await settled())[0].note).toContain("not looked at after it was made");
    // Seen once, a second look that fails takes nothing back.
    let looks = 0;
    answers.look = () => {
      if (++looks > 1) throw new MotionFailure("timed_out", "This took too long.");
      return { good: false, design: structuredClone(DESIGN) };
    };
    await ask({ kind: "create", instruction: "Another label" });
    expect((await settled())[0].note).toBe("Made from the technique.");
  });

  it("looks at its own work when the video's drive is away", async () => {
    const file = await own();
    const { id, animation } = await study(file);
    await rename(file, `${file}.away`);
    await make(id, animation);
    expect((await settled())[0].status).toBe("done");
    expect([...made("look")[0].files.keys()].sort()).toEqual(["tall.png", "wide.png"]);
  });
});

describe.skipIf(FFMPEG_MISSING)("finding the best graphics of a whole video", () => {
  let long: string;
  beforeAll(async () => {
    long = await makeReferenceClip(clips, "long.mp4", { seconds: 40, at: [6, 18, 30] });
  }, 60_000);
  const longOne = async () => {
    const to = path.join(clips, `Secret Channel, long ${++copies}.mp4`);
    await writeFile(to, await readFile(long));
    return add(to);
  };
  const finds = (...found: [number, number, string, number][]): Answer => async (c) => ({ sheets: await codes(c), found: found.map(([first, last, kind, worth]) => ({ first, last, kind, why: `It is ${kind}.`, worth })) });
  const THREE = finds([6, 7.5, "a label", 3], [18, 19.5, "a chart", 5], [30, 31.5, "a map", 4]);

  it("looks through all of it, then studies and makes each, the best first", async () => {
    answers.find = THREE;
    const { id } = await longOne();
    expect((await ask({ kind: "search", referenceId: id, count: 2, instruction: "charts and maps" })).status).toBe(202);
    const [job] = await settled();
    expect(job).toMatchObject({ kind: "search", status: "done", note: "2 graphics are ready.", progress: { done: 2, total: 2 }, resultId: null });
    expect(calls.map(kindOf)).toEqual(["find", "study", "design", "look", "study", "design", "look"]);
    // Every half second of forty, thirty-six on a sheet.
    const [look] = made("find");
    expect(look.files.size).toBe(3);
    expect(look.input).toContain("charts and maps");
    const { search, animations } = await read(id);
    expect(search).toMatchObject({ count: 2, looked: true, found: animations.map((a) => a.id) });
    expect(animations.map((a) => a.why)).toEqual(["It is a chart.", "It is a map."]);
    for (const [i, at] of [18, 30].entries()) {
      expect(animations[i].startUs).toBeGreaterThanOrEqual((at - 1) * 1e6);
      expect(animations[i].startUs).toBeLessThan(at * 1e6);
      expect(animations[i].endUs).toBeGreaterThan((at + 2) * 1e6 - 1);
      expect((await graphic(animations[i].graphicId!)).learnedFrom).toMatchObject({ referenceId: id, animationId: animations[i].id });
    }
  });

  it("goes on with the others when one cannot be made, and stops when every call would fail", async () => {
    answers.find = THREE;
    let studies = 0;
    answers.study = (c) => {
      studies++;
      if (studies === 1) throw new MotionFailure("timed_out", "This took too long.");
      if (studies === 3) throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
      return studied(c);
    };
    const { id } = await longOne();
    await ask({ kind: "search", referenceId: id, count: 3 });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "plan_limit" } });
    const stopped = await read(id);
    expect(stopped.animations.map((a) => [a.problem?.code ?? null, a.graphicId !== null])).toEqual([["failed", false], [null, true], [null, false]]);

    // Going on repeats nothing that is done: no look, and no call for the first two.
    calls.length = 0;
    await fresh();
    await ask({ kind: "search", referenceId: id, resume: true });
    const [job] = await settled();
    expect(calls.map(kindOf)).toEqual(["study", "design", "look"]);
    expect(job).toMatchObject({ status: "done", note: "2 graphics are ready, and one could not be made." });
    expect((await read(id)).animations[1].graphicId).toBe(stopped.animations[1].graphicId);
  });

  it("goes on after it was stopped in the middle, with the technique it had already read", async () => {
    answers.find = finds([6, 7.5, "a label", 3]);
    let reached = () => {};
    const designing = new Promise<void>((resolve) => (reached = resolve));
    answers.design = (c) => new Promise((_, reject) => (c.signal.addEventListener("abort", () => reject(new Error("aborted"))), reached()));
    const { id } = await longOne();
    const { job } = (await ask({ kind: "search", referenceId: id })).body;
    // A search that ended before it got there says why, instead of being waited for.
    await Promise.race([designing, settled().then((jobs) => Promise.reject(new Error(JSON.stringify(jobs[0]))))]);
    // One look through a video at a time, and it is not forgotten under a running one.
    expect((await ask({ kind: "search", referenceId: id })).body.error.code).toBe("being_studied");
    expect((await call("reference", "DELETE", { id })).body.error.code).toBe("being_studied");
    await call("job", "POST", { id: job.id, body: { action: "cancel" } });
    expect((await settled()).find((j) => j.id === job.id)!.status).toBe("cancelled");

    calls.length = 0;
    answers.design = () => designed();
    await fresh();
    await ask({ kind: "search", referenceId: id, resume: true });
    await settled();
    expect(calls.map(kindOf)).toEqual(["design", "look"]);
    expect((await read(id)).animations[0].graphicId).not.toBeNull();
  });

  it("pays for no half of a long video twice when the look through it stops between them", async () => {
    // Over eighteen minutes, one picture every two seconds and more: two calls.
    const file = await makeReferenceClip(clips, "hour.mp4", { seconds: 1_100, at: [100, 900], rate: 2 });
    const { id } = await add(file);
    let looks = 0;
    answers.find = async (c) => {
      if (++looks === 2) throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
      const first = c.input.includes("the first half");
      return { sheets: await codes(c), found: [first ? { first: 100, last: 102, kind: "a label", why: "A label.", worth: 3 } : { first: 900, last: 902, kind: "a chart", why: "A chart.", worth: 5 }] };
    };
    await ask({ kind: "search", referenceId: id, count: 2 });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "plan_limit" } });
    expect(JSON.stringify(await read(id))).not.toContain("seen");

    calls.length = 0;
    await fresh();
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0]).toMatchObject({ status: "done", note: "2 graphics are ready." });
    expect(calls.map(kindOf)).toEqual(["find", "study", "design", "look", "study", "design", "look"]);
    expect(calls[0].input).toContain("the second half");
    expect(calls[0].input).toContain("- a label");
    expect((await read(id)).animations.map((a) => a.why)).toEqual(["A chart.", "A label."]);

    // A new search is a new look, from the start.
    calls.length = 0;
    await ask({ kind: "search", referenceId: id, count: 1 });
    await settled();
    expect(made("find")).toHaveLength(2);
  }, 180_000);

  it("goes on for the brand it was begun for, whoever asks", async () => {
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Northwind", colors: { primary: "#24483e", secondary: "#7fa99b", accent: "#d98e6a", background: "#f6f1e8", surface: "#e9efe6" } } as Parameters<typeof createBrand>[0]);
    answers.find = finds([6, 7.5, "a label", 3]);
    answers.study = () => {
      throw new MotionFailure("plan_limit", "At its limit.");
    };
    const { id } = await longOne();
    await ask({ kind: "search", referenceId: id, brandId: brand.id });
    await settled();
    answers.study = studied;
    expect((await ask({ kind: "search", referenceId: id, resume: true })).body.job.brandId).toBe(brand.id);
    await settled();
    expect(made("design")[0].input).toContain("Northwind");
    expect((await graphic((await read(id)).animations[0].graphicId!)).brandId).toBe(brand.id);
  });

  it("takes one search of a video at a time, and leaves what is there when a request is refused", async () => {
    answers.find = finds([6, 7.5, "a label", 3]);
    const { id } = await longOne();
    const both = await Promise.all([ask({ kind: "search", referenceId: id }), ask({ kind: "search", referenceId: id })]);
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    await settled();
    expect(made("find")).toHaveLength(1);

    // With every place taken, neither the earlier finds nor a new stretch is touched.
    const before = await read(id);
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    answers.design = async () => (await held, designed());
    let taken = 0;
    while ((await ask({ kind: "create", instruction: "Hold the line" })).status === 202) taken++;
    expect(taken).toBeGreaterThan(1);
    expect((await ask({ kind: "search", referenceId: id })).status).toBe(429);
    expect((await ask({ kind: "study", referenceId: id, startUs: 0, endUs: 2_000_000 })).status).toBe(429);
    expect(await read(id)).toEqual(before);
    go();
    await settled();
    // Its place is free again.
    expect((await ask({ kind: "search", referenceId: id })).status).toBe(202);
    await settled();
  });

  it("keeps graphics that only follow each other, and one of two that are there together", async () => {
    // Two seconds or less apart, so the stretches studied reach into each other.
    answers.find = finds([6, 7.5, "a label", 3], [8, 9, "a chart", 5], [9, 9.5, "a map", 4], [8.5, 9, "a logo", 2]);
    const { id } = await longOne();
    await ask({ kind: "search", referenceId: id, count: 5 });
    await settled();
    expect((await read(id)).animations.map((a) => a.why)).toEqual(["It is a chart.", "It is a map.", "It is a label."]);
    // The technique is with the video, and with nothing else once the work is over.
    const { animations } = await read(id);
    await ask({ kind: "create", instruction: "Again", referenceId: id, animationId: animations[0].id });
    await settled();
    const kept = await readFile(path.join(workdir, "data/motion-jobs.json"), "utf8");
    expect(kept).not.toMatch(/"learning"|Lindqvist/);
  });

  it("says when the video holds fewer than were asked for, and tells a study who said what", async () => {
    answers.find = finds([6, 7.5, "a label", 3], [18, 19.5, "a chart", 5]);
    const { id } = await longOne();
    await ask({ kind: "search", referenceId: id, count: 5 });
    expect((await settled())[0].note).toBe("2 graphics are ready. I found no more worth learning from in this video.");
    const [first] = made("study");
    expect(first.input).not.toContain("WHAT THE PERSON IS INTERESTED IN");
    expect(first.input).toMatch(/not the person's words.*It is a chart\./);
  });

  it("says plainly when there is nothing, and keeps nothing of a look that was not one", async () => {
    answers.find = finds();
    const { id } = await longOne();
    await ask({ kind: "search", referenceId: id, instruction: "the globe" });
    expect((await settled())[0]).toMatchObject({ status: "done", note: expect.stringContaining("did not find what you described") });
    expect(await read(id)).toMatchObject({ animations: [], search: { looked: true, found: [] } });
    answers.find = () => ({ sheets: ["AAAA"], found: [{ first: 1, last: 2, kind: "x", why: "x", worth: 5 }] });
    await ask({ kind: "search", referenceId: id });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "assistant_failed" } });
    expect(await read(id)).toMatchObject({ animations: [], search: { looked: false } });
  });
});

describe.skipIf(FFMPEG_MISSING)("every graphic of a video (#606)", () => {
  const seen = (first: number, last: number, kind: string, more: Record<string, unknown> = {}) => ({ first, last, kind, why: `It is ${kind}.`, worth: 3, again: [], same: 0, ...more });
  const all = (found: unknown[]): Answer => async (c) => ({ sheets: await codes(c), found });
  const long = async (seconds: number) => {
    const file = await makeReferenceClip(clips, `every ${++copies}.mp4`, { seconds, at: [2], rate: seconds > 100 ? 2 : 30 });
    return add(file);
  };
  /** Which part of the video a look is of. */
  const part = (c: MotionCall) => Number(/part (\d+) of/.exec(c.input)?.[1] ?? 1);
  const failing = () => {
    throw new MotionFailure("assistant_failed", "Claude did not finish its answer. Try again.");
  };

  /** The graphics of the library a comparison is told of with what was read of them in a video. */
  const told = (c: MotionCall) => [...c.input.matchAll(/^- (g\d+): A label that drops in\. It appears low on the left\. A label for/gm)].map((m) => m[1]);

  it("makes all of them however many there are, and none that the library already has", async () => {
    const kinds = Array.from({ length: 14 }, (_, i) => seen(1 + i * 2.5, 2.5 + i * 2.5, `kind ${i + 1}`, { worth: i === 13 ? 5 : 3 }));
    // Two that are there at the same time are two, and one used again is one.
    kinds.push(seen(1, 2, "a corner note"), seen(36, 36.5, "kind 1 once more", { again: [39.5] }));
    answers.find = all(kinds);
    answers.compare = (c) => ({ same: made("compare").length === 16 ? told(c)[0] : "" });
    const { id } = await long(40);
    expect((await ask({ kind: "search", referenceId: id, count: "all" })).body.job).toMatchObject({ kind: "search", all: true });
    const [job] = await settled();
    expect(job).toMatchObject({ status: "done", progress: { done: 16, total: 16 } });
    expect(job.note).toBe("I found 16 different graphics, used 17 times in all: 15 are ready and 1 moves like a graphic you already have.");
    expect(made("study")).toHaveLength(16);
    expect(made("design")).toHaveLength(15);
    const { search, animations } = await read(id);
    expect(search).toMatchObject({ count: null, looked: true });
    expect(animations.map((a) => a.why)).toContain("It is a corner note.");
    expect(animations[0].why).toBe("It is kind 14.");
    const [covered] = animations.filter((a) => a.covered);
    expect(covered).toMatchObject({ graphicId: null, covered: { name: "A label that drops in" }, technique: { name: expect.any(String) }, alsoUs: [39_500_000] });
    expect((await graphic(covered.covered!.graphicId)).name).toBe("A label that drops in");
    // Each study is told which of several it is about, and the comparison is told how the ones made here move.
    expect(made("study")[0].input).toContain("Describe the one the quick look saw, and only that.");
    expect(told(made("compare").at(-1)!)).toHaveLength(told(made("compare")[0]).length + 15);

    // The person can still have their own made of it.
    expect((await ask({ kind: "create", instruction: "Mine", referenceId: id, animationId: covered.id })).status).toBe(202);
    await settled();
    expect((await read(id)).animations.find((a) => a.id === covered.id)!.graphicId).not.toBeNull();
  }, 300_000);

  it("looks at every second of a long video in parts, tells each what was seen, and repeats no part after a stop", async () => {
    let stop = true;
    answers.find = async (c) => {
      if (part(c) === 3 && stop) throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
      const found = { 1: [seen(100, 102, "a label", { again: [200] })], 2: [seen(400, 402, "a label again", { same: 1 }), seen(718, 719.9, "a map", { worth: 5 })], 3: [seen(900, 901, "a chart"), seen(950, 951, "a label", { same: 2 })], 4: [] }[part(c)];
      return { sheets: await codes(c), found };
    };
    const { id } = await long(1_100);
    await ask({ kind: "search", referenceId: id, count: "all", instruction: "all of them" });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "plan_limit" }, progress: { done: 2, total: 4, of: "parts" } });
    expect(made("find")[0].files.size).toBe(10);
    expect(made("find")[0].input).toContain("one picture every 1.0 seconds, part 1 of 4 of the video, from 0 to 360 seconds");
    expect(made("find")[0].input).toContain("all of them");

    calls.length = 0;
    stop = false;
    await fresh();
    expect((await ask({ kind: "search", referenceId: id, resume: true })).body.job.all).toBe(true);
    const [job] = await settled();
    expect(made("find").map(part)).toEqual([3, 4]);
    // A repeat is not listed again, and one of a repeat is one of the first.
    expect(made("find")[0].input).toMatch(/ALREADY SEEN in earlier parts:\n- 1: a label\. It is a label\.\n- 3: a map\. It is a map\.$/);
    expect(job.note).toBe("I found 3 different graphics that fit what you described, used 6 times in all: 3 are ready.");
    const { animations } = await read(id);
    expect(animations.map((a) => [a.why, a.alsoUs ?? []])).toEqual([["It is a map.", []], ["It is a label.", [200e6, 400e6, 950e6]], ["It is a chart.", []]]);
    // One still there where a part ends is studied into the next.
    expect(animations[0].endUs).toBeGreaterThan(724e6);
  }, 300_000);

  it("says which stretch it could not look through, and stops when two in a row fail", async () => {
    let failingParts = [2];
    answers.find = async (c) => (failingParts.includes(part(c)) ? failing() : { sheets: await codes(c), found: part(c) === 1 ? [seen(100, 102, "a label")] : [] });
    const { id } = await long(1_100);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0].note).toBe("I found one graphic: 1 is ready. I could not look through 6:00.0 to 12:00.0, so graphics there may be missing.");
    expect(made("find").map(part)).toEqual([1, 2, 2, 3, 4]);

    failingParts = [2, 3];
    calls.length = 0;
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "assistant_failed" } });
    expect(made("find").map(part)).toEqual([1, 2, 2, 3, 3]);
    // It was not about either part, so both are looked at when it goes on.
    expect((await read(id)).search).toMatchObject({ looked: false, missed: [] });
    calls.length = 0;
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0].status).toBe("failed");
    expect(made("find").map(part)).toEqual([2, 2, 3, 3]);
    // Given back once: a part that fails every time does not hold up the rest.
    expect((await read(id)).search).toMatchObject({ looked: false, missed: [{ startUs: 360e6, endUs: 720e6 }] });
    calls.length = 0;
    failingParts = [];
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0].status).toBe("done");
    expect(made("find").map(part)).toEqual([3, 4]);
    expect(JSON.stringify(await read(id))).not.toContain("givenBackUs");
  }, 300_000);

  it("looks at every part when two in a row failed for a while only", async () => {
    let down = true;
    answers.find = async (c) => (down && part(c) > 1 ? failing() : { sheets: await codes(c), found: part(c) === 2 ? [seen(400, 402, "a map")] : [] });
    const { id } = await long(1_100);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0].status).toBe("failed");
    down = false;
    calls.length = 0;
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0].note).toBe("I found one graphic: 1 is ready.");
    expect(made("find").map(part)).toEqual([2, 3, 4]);
  }, 300_000);

  it("studies one that is used again where it is seen best", async () => {
    const found = [[seen(3, 3, "a flash", { worth: 2, again: [8] })], [seen(500, 503, "the same, whole", { worth: 5, same: 1 }), seen(600, 601, "the same, small", { same: 1 })]];
    answers.find = async (c) => ({ sheets: await codes(c), found: found[part(c) - 1] });
    const { id } = await long(700);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0].note).toBe("I found one graphic, used 4 times in all: 1 is ready.");
    const [animation] = (await read(id)).animations;
    expect(animation).toMatchObject({ why: "It is the same, whole.", alsoUs: [3e6, 8e6, 600e6] });
    expect(animation.startUs).toBeGreaterThan(490e6);
  }, 300_000);

  it("says where a video ends before the length it states", async () => {
    const whole = await makeReferenceClip(clips, "whole.mp4", { seconds: 120, at: [2], rate: 30 });
    const bytes = await readFile(whole);
    const short = path.join(clips, "cut short.mp4");
    await writeFile(short, bytes.subarray(0, Math.round(bytes.length * 0.4)));
    answers.find = all([seen(2, 4, "a label")]);
    const { id, durationUs } = await add(short);
    expect(durationUs).toBe(120e6);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0].note).toMatch(/^I found one graphic: 1 is ready\. I could not look through 0:[345]\d\.\d to 2:00\.0, so graphics there may be missing\.$/);
    expect((await read(id)).search!.missed).toHaveLength(1);
  }, 300_000);

  it("compares with how a graphic of another video was read to move, unless it was changed since", async () => {
    answers.find = all([seen(2, 4, "a label")]);
    const first = await long(40);
    await ask({ kind: "search", referenceId: first.id, count: "all" });
    await settled();
    const second = await long(40);
    await ask({ kind: "search", referenceId: second.id, count: "all" });
    await settled();
    const before = made("compare").map((c) => told(c).length);
    expect(before[1]).toBe(before[0] + 1);
    const { saveContent, getGraphic } = await import("@/lib/video/motion/store");
    for (const { id } of [first, second]) {
      const { graphicId } = (await read(id)).animations[0];
      await saveContent(graphicId!, (await getGraphic(graphicId!)).content, { note: "Mine", by: "person" });
    }
    const third = await long(40);
    await ask({ kind: "search", referenceId: third.id, count: "all" });
    await settled();
    expect(told(made("compare")[2])).toHaveLength(before[0]);
  }, 300_000);

  it.each([
    ["Claude's", "assistant_failed", failing],
    [
      "our own",
      "internal_error",
      () => {
        throw new TypeError("a fault of ours");
      },
    ],
  ])("stops at three failures in a row of %s, tries those once more when it goes on, and then gets past them", async (_whose, code, fail) => {
    answers.find = all([1, 6, 11, 16, 21].map((at) => seen(at, at + 1, `kind ${at}`)));
    let studies = 0;
    answers.study = (c) => (++studies <= 6 ? fail() : studied(c));
    const { id } = await long(40);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code } });
    expect(studies).toBe(3);
    expect((await read(id)).animations.map((a) => a.problem)).toEqual([null, null, null, null, null]);
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0].status).toBe("failed");
    expect(studies).toBe(6);
    expect((await read(id)).animations.map((a) => a.problem?.code)).toEqual(["failed", "failed", "failed", undefined, undefined]);
    expect(JSON.stringify(await read(id))).not.toContain('"again"');
    await ask({ kind: "search", referenceId: id, resume: true });
    expect((await settled())[0].note).toBe("I found 5 different graphics: 2 are ready and 3 could not be made and say why.");
    expect(made("find")).toHaveLength(1);
  }, 300_000);

  it("finds every graphic of a public video the same way, and stops when Gemini fails three in a row", async () => {
    const { MotionJobs } = await import("@/lib/video/motion/jobs");
    const { createReference, changeReference } = await import("@/lib/video/motion/reference-store");
    const { WatchFailure } = await import("@/lib/video/motion/gemini");
    const { sheets, ...answer } = { sheets: [], verdict: "graphic", why: "A label.", technique: TECHNIQUE };
    void sheets;
    let studies = 0;
    const watched: { system: string; input: string }[] = [];
    const jobs = new MotionJobs({
      caller: async (c) => {
        calls.push(c);
        return answers[kindOf(c)](c);
      },
      sheet: async () => Buffer.from("png"),
      watcher: async (w) => {
        watched.push(w);
        if (!w.stretch) return { length: 600, found: Array.from({ length: 9 }, (_, i) => seen(10 + i * 60, 12 + i * 60, `kind ${i}`, i === 0 ? { again: [300] } : {})) };
        if (++studies <= 3) throw new WatchFailure("watch_failed");
        return answer;
      },
    });
    (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = jobs;
    const { id } = await createReference({ web: { videoId: "abcDEF_12-3", title: "Maps", channel: "A Channel", width: 1920, height: 1080, durationUs: null } });
    const request = { kind: "search", instruction: "", brandId: null, graphicId: null, reference: { id, animationId: null }, all: true } as const;
    await jobs.start(request, () => changeReference(id, (r) => void (r.search = { count: null, ask: "", brandId: null, looked: false })));
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "watch_failed" } });
    expect(studies).toBe(3);
    expect(watched[0].input).toContain("Give every different graphic");
    expect(watched[1].input).toContain("only that");
    await jobs.start(request);
    expect((await settled())[0].note).toBe("I found 9 different graphics, used 10 times in all: 9 are ready.");
    // What the library has is told to Claude and never to Gemini.
    expect(made("compare")).toHaveLength(9);
    expect(JSON.stringify(watched)).not.toContain("THE LIBRARY HAS");
  }, 300_000);

  it("makes a graphic when it could not be compared, and stops there when the plan is used up", async () => {
    answers.find = all([seen(1, 2, "a label"), seen(10, 11, "a map")]);
    answers.compare = () => {
      if (made("compare").length === 1) failing();
      throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
    };
    const { id } = await long(40);
    await ask({ kind: "search", referenceId: id, count: "all" });
    expect((await settled())[0]).toMatchObject({ status: "failed", error: { code: "plan_limit" } });
    expect((await read(id)).animations.map((a) => a.graphicId !== null)).toEqual([true, false]);
    // The study it was compared from is kept.
    answers.compare = () => ({ same: "" });
    calls.length = 0;
    await ask({ kind: "search", referenceId: id, resume: true });
    await settled();
    expect(calls.map(kindOf)).toEqual(["compare", "design", "look"]);
  }, 300_000);

  it("keeps the limit on a number, and says when there is nothing", async () => {
    answers.find = all([]);
    const { id } = await long(40);
    for (const count of [9, 0, "every", null]) expect((await ask({ kind: "search", referenceId: id, count })).status, String(count)).toBe(count === null ? 202 : 400);
    await settled();
    await ask({ kind: "search", referenceId: id, count: "all", instruction: "maps" });
    expect((await settled())[0].note).toBe("I looked through the video and did not find what you described. Go to its moment and study that instead.");
  }, 300_000);
});

describe("the call that looks", () => {
  it("fails when Claude was not allowed to open a picture, whatever it answered", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-denied-"));
    const cli = path.join(dir, "claude.cjs");
    const result = { type: "result", is_error: false, total_cost_usd: 0.1, structured_output: { said: "a guess" }, permission_denials: [{ tool_name: "Read" }] };
    await writeFile(cli, `#!${process.execPath}\nconst out = process.argv[2] === "auth" ? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" } : ${JSON.stringify(result)};\nif (process.argv[2] !== "auth") console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }));\nprocess.stdout.write(JSON.stringify(out));\n`);
    await chmod(cli, 0o755);
    vi.stubEnv("CLAUDE_CLI_PATH", cli);
    try {
      const { forgetPlan } = await import("@/lib/claude-subscription");
      forgetPlan();
      const looking = (files: Map<string, Buffer>) => claudeMotionCaller()({ system: "s", schema: { type: "object" }, input: "x", files, effort: "low", signal: new AbortController().signal });
      await expect(looking(new Map([["sheet-01.jpg", Buffer.from("x")]]))).rejects.toMatchObject({ code: "pictures_refused" });
      expect(await looking(new Map())).toEqual({ said: "a guess" });
    } finally {
      vi.stubEnv("CLAUDE_CLI_PATH", "");
      await rm(dir, { recursive: true, force: true });
    }
  });
});

it.skipIf(FFMPEG_MISSING)("shows the original without colour and too coarse for any word of it", async () => {
  const { comparisonSheet, inspectReference } = await import("@/lib/video/motion/reference");
  const { probeFile } = await import("@/lib/video/media/facts");
  const file = await inspectReference({ inspectVideo: async (p: unknown) => ({ path: String(p), name: "x", facts: await probeFile(String(p)) }) }, clip);
  const technique = { fromUs: 0, toUs: 3_000_000, startsBefore: false, endsAfter: false } as Parameters<typeof comparisonSheet>[2];
  const sheet = (await comparisonSheet(file, 500_000, technique, { duration: 3, intro: 0.5, outro: 0.5 }, [0.3, 0.5, 0.7], new AbortController().signal))!;
  const { data, info } = await sharp(sheet).raw().toBuffer({ resolveWithObject: true });
  let coloured = 0;
  let sharpest = 0;
  // Inside the pictures: any edge takes many pixels, where the footage has edges of one.
  for (let y = 40; y < 165; y++)
    for (let cell = 0; cell < 3; cell++)
      for (let x = 14 + cell * 250; x < 240 + cell * 250; x++) {
        const at = (y * info.width + x) * info.channels;
        if (info.channels === 3) coloured = Math.max(coloured, Math.abs(data[at] - data[at + 1]), Math.abs(data[at] - data[at + 2]));
        sharpest = Math.max(sharpest, Math.abs(data[at] - data[at + info.channels]));
      }
  expect(coloured).toBeLessThan(6);
  expect(sharpest).toBeGreaterThan(0);
  expect(sharpest).toBeLessThan(20);
});

it.skipIf(FFMPEG_MISSING)("pairs the original with a graphic of another length: by its start, by its end, and in between", async () => {
  const { comparisonSheet, inspectReference } = await import("@/lib/video/motion/reference");
  const { probeFile } = await import("@/lib/video/media/facts");
  const file = await inspectReference({ inspectVideo: async (p: unknown) => ({ path: String(p), name: "x", facts: await probeFile(String(p)) }) }, clip);
  const technique = { fromUs: 0, toUs: 3_000_000, startsBefore: false, endsAfter: false } as Parameters<typeof comparisonSheet>[2];
  // The original runs from 0.5 s to 3.5 s: the label is in it from 0.5 to 2.5 of its three seconds. The graphic is twice as long.
  const design = { duration: 6, intro: 1, outro: 1 };
  const moments = [0.2, 0.8, 3, 5.2, 5.8].map((t) => t / 6);
  const labelled = async (t: typeof technique) => {
    const sheet = await comparisonSheet(file, 500_000, t, design, moments, new AbortController().signal);
    if (!sheet) return null;
    const { data, info } = await sharp(sheet).greyscale().raw().toBuffer({ resolveWithObject: true });
    const cells = Math.round((info.width - 10) / 250);
    // Red is darker in grey than what is under it: compare the label's place with and without it.
    const dark = Array.from({ length: cells }, (_, i) => data[(36 + Math.round(((CLIP.label.y + 25) / 360) * 135)) * info.width + 10 + i * 250 + Math.round(((CLIP.label.x + 100) / 640) * 240)]);
    // A place on the sheet with nothing in it is white.
    return dark.filter((d) => d < 250);
  };
  const whole = (await labelled(technique))!;
  const red = whole[2];
  // At 0.2 s not there yet, at 0.8 s there, in the middle there, 0.8 s before the end there, 0.2 s before it gone.
  expect(whole.map((d) => Math.abs(d - red) < 12)).toEqual([false, true, true, true, false]);
  // An entrance that was not seen is not shown as one.
  expect(await labelled({ ...technique, startsBefore: true })).toHaveLength(3);
});

