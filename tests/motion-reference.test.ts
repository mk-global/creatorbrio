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
  technique: () => import("@/app/api/video/motion/techniques/[id]/route"),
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
let answers: { study: Answer; design: Answer; look: Answer };

const kindOf = (c: MotionCall): keyof typeof answers => (c.input.includes("YOUR DESIGN:") ? "look" : c.files.size === 0 ? "design" : "study");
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
  answers = { study: studied, design: () => designed(), look: () => ({ good: true }) };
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
      for (const route of ["references", "reference", "video", "pictures", "jobs", "technique"] as const)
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
      { kind: "study", startUs: 0, endUs: 2_000_000 }, { kind: "search" }, { kind: "search", referenceId: id, count: 101 }, { kind: "search", referenceId: id, count: 0 }, { kind: "search", referenceId: id, resume: true },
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

