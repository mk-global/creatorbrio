/**
 * The Motion Graphics Library through its real routes (#528): storage and
 * versions, requests to the designer with a stand-in for Claude, previews and
 * pictures, and people only.
 */
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { drawable, type MotionCall } from "@/lib/video/motion/assistant";
import { contentOf, shownDesign } from "@/lib/video/motion/design";
import type { GraphicSummary, GraphicView, MotionJob, MotionPreviewView } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { restartApi } from "./helpers/api-contexts";
import { STUDIO_ORIGIN } from "./helpers/studio-routes";

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>;
const answer = (id: string, change: Record<string, unknown> = {}) => ({
  name: "A made graphic", description: "It appears.", category: "quote", tags: ["Test"], editorial: { purpose: "p", useWhen: "u", avoidWhen: "a", mood: ["calm"], energy: "calm" }, note: "Made as you asked.",
  design: structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!.design), ...change,
});

/** The design of the graphic a request is about, as the designer is shown it. */
const shownIn = (input: string) => JSON.parse(/THE EXISTING GRAPHIC, .*\n(.*)/.exec(input)![1]) as ReturnType<typeof answer>["design"];

let workdir: string;
let originalCwd: string;
/** What the stand-in for Claude does next; the last one stays. */
let script: ((call: MotionCall) => unknown)[] = [];
const calls: MotionCall[] = [];

const load = {
  graphics: () => import("@/app/api/video/motion/graphics/route"),
  graphic: () => import("@/app/api/video/motion/graphics/[id]/route"),
  restore: () => import("@/app/api/video/motion/graphics/[id]/restore/route"),
  stored: () => import("@/app/api/video/motion/graphics/[id]/preview/route"),
  preview: () => import("@/app/api/video/motion/preview/route"),
  jobs: () => import("@/app/api/video/motion/jobs/route"),
  job: () => import("@/app/api/video/motion/jobs/[id]/route"),
  pictures: () => import("@/app/api/video/motion/pictures/route"),
} as const;

async function call<T = Record<string, unknown>>(route: keyof typeof load, method: string, options: { id?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string>; query?: string } = {}): Promise<{ status: number; body: T }> {
  const handler = ((await load[route]()) as unknown as Record<string, Handler>)[method];
  const headers = { host: "127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", ...(method === "GET" ? {} : { origin: STUDIO_ORIGIN }), ...(options.body === undefined ? {} : { "content-type": "application/json" }), ...options.headers };
  const response = await handler(new Request(`${STUDIO_ORIGIN}/api/video/motion/x${options.query ?? ""}`, { method, headers, body: options.raw ? new Uint8Array(options.raw) : options.body === undefined ? undefined : JSON.stringify(options.body) }), { params: Promise.resolve({ id: options.id ?? "" }) });
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, body: (type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer())) as T };
}
const library = async () => (await call<{ graphics: GraphicSummary[]; unreadable: number }>("graphics", "GET")).body;
const graphic = async (id: string) => (await call<{ graphic: GraphicView }>("graphic", "GET", { id })).body.graphic;
const ask = (body: Record<string, unknown>) => call<{ job: MotionJob }>("jobs", "POST", { body });
const settled = async () => {
  await (globalThis as { __creatorbrioMotionJobs?: { idle(): Promise<void> } }).__creatorbrioMotionJobs!.idle();
  return (await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs;
};

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-motion-library-")));
  process.chdir(workdir);
  // A preview reads the bundled fonts from node_modules.
  await symlink(path.join(originalCwd, "node_modules"), path.join(workdir, "node_modules"));
  vi.stubEnv("CREATORBRIO_SCENE_SUMMARIES", "off");
});
afterAll(async () => {
  await restartApi();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});
beforeEach(async () => {
  const { MotionJobs } = await import("@/lib/video/motion/jobs");
  calls.length = 0;
  script = [];
  (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = new MotionJobs({
    caller: async (c) => {
      calls.push(c);
      const next = script.length > 1 ? script.shift()! : script[0];
      return next(c);
    },
    sheet: async () => Buffer.from("png"),
  });
});
const fine = () => ({ good: true });
/** A graphic of the test's own, so no test depends on what another left. */
const copyOf = async (id: string) => (await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: id } })).body.graphic;
/** An answer that never comes, given up when it is stopped, also before it was asked. */
const never = (c: MotionCall) =>
  new Promise((_, reject) => {
    const stop = () => reject(new Error("aborted"));
    if (c.signal.aborted) stop();
    else c.signal.addEventListener("abort", stop);
  });

describe("the library", () => {
  it("starts with the starters, keeps a deleted one away, and hides only the graphic whose file is damaged", async () => {
    const { graphics } = await library();
    expect(graphics.map((g) => g.id).filter((id) => id.startsWith("starter-")).sort()).toEqual(STARTERS.map((s) => s.id).sort());
    expect((await call("graphic", "DELETE", { id: "starter-statistic" })).status).toBe(200);
    expect((await call("graphic", "GET", { id: "starter-statistic" })).status).toBe(404);
    await writeFile(path.join(workdir, "data/motion-graphics/graphic-broken.json"), "{ not json");
    const after = await library();
    expect(after.unreadable).toBe(1);
    expect(after.graphics).toHaveLength(graphics.length - 1);
    // One that is JSON but no graphic is as damaged, and damaged records beside the graphics close nothing.
    await writeFile(path.join(workdir, "data/motion-graphics/graphic-broken.json"), "{}");
    await writeFile(path.join(workdir, "data/motion-jobs.json"), "{ not json");
    expect(await library()).toMatchObject({ unreadable: 1, graphics: { length: graphics.length - 1 } });
    expect((await call("graphic", "GET", { id: "graphic-broken" })).status).toBe(404);
    // So is one that is a graphic without a name, or without the day it was changed.
    const file = path.join(workdir, "data/motion-graphics/graphic-broken.json");
    const whole = JSON.parse(await readFile(path.join(workdir, "data/motion-graphics/starter-quote.json"), "utf8"));
    for (const part of ["name", "updatedAt"]) {
      await writeFile(file, JSON.stringify({ ...whole, id: "graphic-broken", [part]: undefined }));
      expect(await library(), part).toMatchObject({ unreadable: 1, graphics: { length: graphics.length - 1 } });
    }
    // Nor do they stop the next request; the damaged record is kept beside the new one.
    script = [() => answer("quote"), fine];
    expect((await ask({ kind: "create", instruction: "After the damage" })).status).toBe(202);
    const [made] = await settled();
    expect(made.status).toBe("done");
    const aside = (await readdir(path.join(workdir, "data"))).filter((f) => f.startsWith("motion-jobs.json.damaged-"));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(workdir, "data", aside[0]), "utf8")).toBe("{ not json");
    await call("graphic", "DELETE", { id: made.resultId! });
    await rm(path.join(workdir, "data/motion-jobs.json"));
    await rm(path.join(workdir, "data/motion-graphics/graphic-broken.json"));
  });

  it("saves what a person sets as a version, refuses a save on an older one, and goes back", async () => {
    const { id } = await copyOf("starter-quote");
    const saved = await call<{ graphic: GraphicView }>("graphic", "PUT", { id, body: { content: { values: { quote: "Slow is smooth." }, speed: 0.8 }, basedOn: 1, details: { collection: "Calm", favourite: true } } });
    expect(saved.status).toBe(200);
    expect(saved.body.graphic).toMatchObject({ revision: 2, collection: "Calm", favourite: true, content: { values: { quote: "Slow is smooth." }, speed: 0.8 } });
    const late = await call("graphic", "PUT", { id, body: { content: { values: { quote: "Another tab" } }, basedOn: 1 } });
    expect(late).toMatchObject({ status: 409, body: { error: { code: "graphic_changed" } } });
    const back = await call<{ graphic: GraphicView }>("restore", "POST", { id, body: { version: 1 } });
    expect(back.body.graphic).toMatchObject({ revision: 3, content: { values: {}, speed: 1 } });
    expect(back.body.graphic.versions.map((v) => v.revision)).toEqual([1, 2]);
  });

  it("never takes a design from a request, nor values the design does not have", async () => {
    const { id, revision } = await copyOf("starter-quote");
    expect((await call("graphic", "PUT", { id, body: { content: { design: {} }, basedOn: revision } })).status).toBe(400);
    expect((await call("graphic", "PUT", { id, body: { content: { values: { nobody: "x" } }, basedOn: revision } })).status).toBe(422);
    expect((await graphic(id)).revision).toBe(revision);
  });

  it("makes a brand's variation at once and leaves the original and the brand as they were", async () => {
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Still Water", colors: { primary: "#24483e", secondary: "#7fa99b", accent: "#d98e6a", background: "#f6f1e8", surface: "#e9efe6" }, fonts: { heading: "Cormorant Garamond", body: "Nunito" }, styleKeywords: ["calm"] } as never);
    const stored = await readFile(path.join(workdir, "data/brands.json"), "utf8");
    const before = await graphic("starter-says-does");
    const made = await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: "starter-says-does", brandId: brand.id } });
    expect(made.status).toBe(201);
    expect(made.body.graphic).toMatchObject({ brandId: brand.id, parentId: "starter-says-does", origin: "variation", content: { style: { palette: { background: "#f6f1e8" } } } });
    expect(await graphic("starter-says-does")).toEqual(before);
    expect(await readFile(path.join(workdir, "data/brands.json"), "utf8")).toBe(stored);
  });

  it("refuses agents, other sites and pages without the Studio's header", async () => {
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const agent = { authorization: `Bearer ${apiContext().authority.mintRunToken("prod-any", "run-any")}` };
    for (const headers of [agent, { "sec-fetch-site": "cross-site" }, { "x-creatorbrio-request": "" }] as Record<string, string>[]) {
      // Every method of every route, so one added without the check is noticed.
      for (const route of Object.keys(load) as (keyof typeof load)[])
        for (const method of Object.keys(await load[route]()).filter((name) => /^[A-Z]+$/.test(name)))
          expect(headers === agent ? [403] : [401, 403], `${method} ${route}`).toContain((await call(route, method, { headers, id: "starter-quote", ...(method === "GET" ? {} : { body: { kind: "create", instruction: "x" } }) })).status);
    }
    expect(calls).toHaveLength(0);
    expect((await call("graphic", "GET", { id: "starter-quote" })).status).toBe(200);
  });
});

describe("asking the designer", () => {
  it("saves a drawable first answer at once, then puts it right in place", async () => {
    const better = answer("quote").design;
    better.duration = 9;
    script = [() => answer("quote"), () => ({ good: false, design: better }), fine];
    expect((await ask({ kind: "create", instruction: "A quiet quotation" })).status).toBe(202);
    const [job] = await settled();
    expect(job).toMatchObject({ status: "done", error: null, note: "Made as you asked." });
    const made = await graphic(job.resultId!);
    expect(made).toMatchObject({ name: "A made graphic", origin: "created", revision: 1, tags: ["test"], editorial: { energy: "calm" }, content: { design: { duration: 9 } } });
    expect(made.versions).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("sends back what cannot be drawn with the reasons, a bounded number of times, and says so in words", async () => {
    script = [() => ({ ...answer("quote"), design: { layers: "no" } })];
    await ask({ kind: "create", instruction: "Something" });
    const [job] = await settled();
    expect(job).toMatchObject({ status: "failed", resultId: null, error: { code: "design_refused" } });
    expect(calls).toHaveLength(3);
    expect(calls[1].input).toContain("/layers");
  });

  it("makes at most five calls for one request, and keeps what it and the month used", async () => {
    type Listed = { jobs: MotionJob[]; usage: { requests: number; calls: number; estimatedUsd: number; unpriced: number } };
    const before = (await call<Listed>("jobs", "GET")).body.usage;
    const never = { ...answer("quote"), design: { layers: "no" } };
    const pays = (value: unknown, estimatedUsd: number | null) => (c: MotionCall) => (c.used?.({ estimatedUsd }), value);
    // Two designs that cannot be drawn, one that can, and a look that always wants another change.
    script = [pays(never, 0.5), pays(never, null), pays(answer("quote"), 0.25), pays({ good: false, design: answer("quote").design }, 0.125)];
    await ask({ kind: "create", instruction: "Never satisfied" });
    const [job] = await settled();
    expect(calls).toHaveLength(5);
    expect(job).toMatchObject({ status: "done", usage: { calls: 5, estimatedUsd: 1, unpriced: 1 } });
    const { usage } = (await call<Listed>("jobs", "GET")).body;
    expect(usage).toMatchObject({ requests: before.requests + 1, calls: before.calls + 5, unpriced: before.unpriced + 1 });
    expect(usage.estimatedUsd - before.estimatedUsd).toBeCloseTo(1);
  });

  it("does not let one failure stop another, and keeps a graphic whose polish failed", async () => {
    const good = answer("quote");
    script = [
      (c) => {
        if (c.input.includes("breaks")) throw new Error("no answer");
        if (c.files.size > 0) throw new Error("no second look");
        return good;
      },
    ];
    await Promise.all([ask({ kind: "create", instruction: "this one breaks" }), ask({ kind: "create", instruction: "this one works" })]);
    const jobs = (await settled()).slice(0, 2);
    expect(jobs.find((j) => j.instruction.includes("breaks"))).toMatchObject({ status: "failed", error: { code: "internal_error" } });
    expect(jobs.find((j) => j.instruction.includes("works"))).toMatchObject({ status: "done", resultId: expect.stringMatching(/^graphic-/) });
  });

  it("changes a graphic as a new version with its words kept, and never over what the person saved meanwhile", async () => {
    const { id } = await copyOf("starter-lower-third");
    await call("graphic", "PUT", { id, body: { content: { values: { name: "Ada Finch" }, speed: 1.5 }, basedOn: 1 } });
    const slower = answer("lower-third");
    slower.design.duration = 8;
    script = [
      () => slower,
      async () => {
        // The person saves between the draft and its correction.
        const now = await graphic(id);
        await call("graphic", "PUT", { id, body: { content: { values: { name: "Their own" } }, basedOn: now.revision } });
        return { good: false, design: answer("lower-third").design };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Make this animation slower" });
    expect((await settled())[0]).toMatchObject({ status: "done", resultId: id });
    const after = await graphic(id);
    expect(after.content).toMatchObject({ values: { name: "Their own" }, speed: 1.5, design: { duration: 8 } });
    expect(after.versions.map((v) => v.note)).toContain("Make this animation slower");
    expect(calls[0].input).toContain("Ada Finch");
  });

  it("keeps chosen photographs with their people through a change and its corrections, which only see stand-ins", async () => {
    type Listed = { id: string; item: unknown[]; default: Record<string, unknown>[] };
    const listOf = (design: unknown) => (design as { inputs: { type: string }[] }).inputs.find((i) => i.type === "list") as unknown as Listed;
    const { id } = (await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: "starter-timeline" } })).body.graphic;
    script = [
      (c) => {
        const design = shownIn(c.input);
        listOf(design).item.push({ id: "photo", type: "image", label: "Photograph" });
        return { ...answer("timeline"), design };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Add a photograph to each" });
    await settled();
    const { revision } = await graphic(id);
    const [a, b, c3] = ["a", "b", "c"].map((c) => ({ mediaId: c.repeat(64) }));
    const person = (when: string, what: string, photo: unknown) => ({ when, what, detail: "", photo });
    const people = [person("1901", "Ann", a), person("1907", "Bo", b), person("1911", "Cy", c3)];
    expect((await call("graphic", "PUT", { id, body: { content: { values: { events: people } }, basedOn: revision } })).status).toBe(200);
    const labels: unknown[] = [];
    calls.length = 0;
    script = [
      (c) => {
        const design = shownIn(c.input);
        const [, bo, cy] = listOf(design).default;
        listOf(design).default = [person("1920", "Dee", null), cy, { ...bo, what: "Bob" }];
        return { ...answer("timeline"), design };
      },
      (c) => {
        const design = JSON.parse(/YOUR DESIGN:\n(.*)/.exec(c.input)![1]);
        labels.push(...listOf(design).default.map((p) => p.photo));
        listOf(design).default.forEach((p) => (p.photo = null));
        return { good: false, design };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Take out Ann, add Dee first, call Bo Bob and put Cy before him" });
    await settled();
    // The same labels as in the graphic it started from, which it is shown beside its design.
    expect(labels).toEqual([null, "picture-3", "picture-2"]);
    const { content } = await graphic(id);
    expect(contentOf(content.design, content.values).events).toEqual([person("1920", "Dee", null), person("1911", "Cy", c3), person("1907", "Bob", b)]);
  });

  it("saves a correction that takes out the empty place of a photograph the request took out", async () => {
    const { id } = (await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: "starter-character-intro" } })).body.graphic;
    const { revision } = await graphic(id);
    await call("graphic", "PUT", { id, body: { content: { values: { photo: { mediaId: "a".repeat(64) } } }, basedOn: revision } });
    type Node = { type: string; input?: string; children?: Node[] };
    const without = (layers: Node[]): Node[] => layers.filter((l) => l.input !== "photo").map((l) => (l.children ? { ...l, children: without(l.children) } : l));
    script = [
      (c) => {
        const design = shownIn(c.input);
        (design.inputs.find((i) => i.id === "photo") as { default?: null }).default = null;
        return { ...answer("character-intro"), design };
      },
      (c) => {
        const design = JSON.parse(/YOUR DESIGN:\n(.*)/.exec(c.input)![1]);
        return { good: false, design: { ...design, inputs: design.inputs.filter((i: { id: string }) => i.id !== "photo"), layers: without(design.layers) } };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Take the photograph out" });
    expect((await settled())[0]).toMatchObject({ status: "done", resultId: id });
    expect(calls).toHaveLength(3);
    const { content } = await graphic(id);
    expect(content.design.inputs.map((i) => i.id)).not.toContain("photo");
    expect(JSON.stringify(content)).not.toContain('"photo"');
  });

  it("keeps the person's own list when a change gives its items another field, and tells the designer the pace", async () => {
    const { id } = (await call<{ graphic: GraphicView }>("graphics", "POST", { body: { copyOf: "starter-timeline" } })).body.graphic;
    const before = await graphic(id);
    const list = before.content.design.inputs.find((i) => i.type === "list")!;
    const item = (n: number) => Object.fromEntries((list.type === "list" ? list.item : []).filter((f) => f.type === "text").map((f) => [f.id, `Mine ${n}`]));
    const saved = await call<{ graphic: GraphicView }>("graphic", "PUT", { id, body: { content: { values: { [list.id]: [item(1), item(2), item(3)] }, speed: 2 }, basedOn: before.revision } });
    const mine = saved.body.graphic.content.values[list.id] as Record<string, unknown>[];
    script = [
      (c) => {
        const design = shownIn(c.input);
        const changed = design.inputs.find((i) => i.id === list.id)!;
        if (changed.type === "list") changed.item.push({ id: "place", type: "text", label: "Place", max: 30, default: "" });
        return { ...answer("timeline"), design };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Add the place to each event" });
    expect((await settled())[0].status).toBe("done");
    const { content } = await graphic(id);
    expect(contentOf(content.design, content.values)[list.id]).toEqual(mine.map((e) => ({ ...e, place: "" })));
    expect(calls[0].input).toContain("played at 2 times the pace");
  });

  it("sends a change back when it cannot be drawn with the words the graphic has", async () => {
    const from = { name: "x", content: { design: answer("quote").design, values: {} as Record<string, unknown>, style: {}, speed: 1 } };
    const people = { id: "people", type: "list", label: "People", min: 1, max: 12, item: [{ id: "who", type: "text", label: "Who", max: 200 }], default: [{ who: "Ann" }] };
    const design = (by: string) => ({ ...answer("quote").design, inputs: [...answer("quote").design.inputs, people], layers: [{ type: "repeat", input: "people", layout: "column", box: { x: 0, y: 0, w: 100, h: 100 }, children: [{ type: "text", text: "{{item.who}}", font: "body", weight: 400, size: 12, minSize: 12, maxLines: 6, color: "$text", reveal: { by, effect: "fade", at: 0, duration: 0.5 } }] }] });
    const read = drawable(design("letter"));
    if (!read.ok) throw new Error(read.problems.join("\n"));
    from.content = { ...from.content, design: read.design, values: { people: Array.from({ length: 12 }, () => ({ who: "abcd ".repeat(38).trim() })) } };
    // The designer is shown the graphic with these words in it, so its answer holds them.
    expect(drawable(shownDesign(read.design, from.content.values as never).design)).toMatchObject({ ok: false, problems: [expect.stringContaining("by word instead of by letter")] });
    // The page says the same while it is being filled in, not that something broke.
    const { design: drawn, values } = from.content;
    const shown = await call<{ message: string }>("preview", "POST", { body: { graphic: { design: drawn, values }, layout: "wide", seconds: 5 } });
    expect(shown.status).toBe(422);
    expect(JSON.stringify(shown.body)).toContain("reveal long text by word");
  });

  it("makes a variation asked for in words beside the original, which stays as it was", async () => {
    const id = "starter-lower-third";
    const before = await graphic(id);
    script = [(c) => answer("lower-third", { name: "A warmer one", design: shownIn(c.input) }), fine];
    await ask({ kind: "variation", graphicId: id, instruction: "The same, but warmer" });
    const [job] = await settled();
    expect(job).toMatchObject({ status: "done", kind: "variation" });
    expect(job.resultId).not.toBe(id);
    const made = await graphic(job.resultId!);
    expect(made).toMatchObject({ name: "A warmer one", origin: "variation", parentId: id, content: { speed: before.content.speed } });
    expect(contentOf(made.content.design, made.content.values)).toEqual(contentOf(before.content.design, before.content.values));
    expect(await graphic(id)).toEqual(before);
  });

  it("changes words that were set by hand when that is what was asked", async () => {
    const id = "starter-lower-third";
    const now = await graphic(id);
    await call("graphic", "PUT", { id, body: { details: { description: "My own words about it" }, content: { values: { name: "Meera", role: "Kept" } }, basedOn: now.revision } });
    script = [
      (c) => {
        const design = shownIn(c.input);
        (design.inputs.find((i) => i.id === "name") as { default: string }).default = "Ravi";
        return { ...answer("lower-third"), design };
      },
      fine,
    ];
    await ask({ kind: "change", graphicId: id, instruction: "Change the name to Ravi" });
    await settled();
    const { content, description } = await graphic(id);
    expect(contentOf(content.design, content.values)).toMatchObject({ name: "Ravi", role: "Kept" });
    expect(description).toBe("My own words about it");
  });

  it("makes two changes to one graphic one after the other, and keeps what the person saves while one is made", async () => {
    const id = "starter-says-does";
    script = [
      async (c) => {
        const { content, revision } = await graphic(id);
        const design = structuredClone(content.design);
        if (c.files.size > 0) return { good: true };
        if (c.input.includes("longer")) {
          design.duration += 3;
          await call("graphic", "PUT", { id, body: { content: { speed: 0.5 }, basedOn: revision } });
        } else design.style.palette.accent = "#ff0000";
        return { ...answer("says-does"), design };
      },
    ];
    const before = (await graphic(id)).content.design.duration;
    await Promise.all([ask({ kind: "change", graphicId: id, instruction: "Make it longer" }), new Promise((r) => setTimeout(r, 20)).then(() => ask({ kind: "change", graphicId: id, instruction: "Make the accent red" }))]);
    await settled();
    expect((await graphic(id)).content).toMatchObject({ speed: 0.5, design: { duration: before + 3, style: { palette: { accent: "#ff0000" } } } });
  });

  it("stops on request without leaving a graphic behind, and tells of one a stopped server left", async () => {
    const before = (await library()).graphics.length;
    script = [never];
    const { job } = (await ask({ kind: "create", instruction: "Never finishes" })).body;
    await call("job", "POST", { id: job.id, body: { action: "cancel" } });
    expect((await settled())[0].status).toBe("cancelled");
    expect((await library()).graphics).toHaveLength(before);
    const file = path.join(workdir, "data/motion-jobs.json");
    const stored = JSON.parse(await readFile(file, "utf8"));
    stored.jobs.push({ ...stored.jobs[0], id: "job-left", status: "running", resultId: null, pid: 999_999 });
    await writeFile(file, JSON.stringify(stored));
    expect((await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs[0]).toMatchObject({ id: "job-left", status: "failed", error: { code: "interrupted" } });
    // Its process id may belong to something else by now: after long enough it is told of all the same.
    const old = JSON.parse(await readFile(file, "utf8"));
    old.jobs.push({ ...old.jobs[0], id: "job-old", status: "running", resultId: null, pid: process.ppid, updatedAt: new Date(Date.now() - 4 * 3_600_000).toISOString() }, { ...old.jobs[0], id: "job-other", status: "running", resultId: null, pid: process.ppid, createdAt: new Date(Date.now() - 9 * 3_600_000).toISOString(), updatedAt: new Date().toISOString() });
    await writeFile(file, JSON.stringify(old));
    const told = (await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs;
    expect(told.find((j) => j.id === "job-old")).toMatchObject({ status: "failed", error: { code: "interrupted" } });
    expect(told.find((j) => j.id === "job-other")?.status).toBe("running");
    await writeFile(file, JSON.stringify({ jobs: [] }));
    expect(calls).toHaveLength(1);
  });

  it("lets only so many wait", async () => {
    script = [never];
    // Sent together, so none can slip past while another is being written down.
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => ask({ kind: "create", instruction: `Number ${i}` })));
    const answers = all.filter((a) => a.status === 202);
    expect(answers).toHaveLength(12);
    expect(all.filter((a) => a.status === 429)).toHaveLength(18);
    expect(calls).toHaveLength(2);
    // The waiting ones are stopped first, so none of them starts in the place of a running one.
    const begun = async () => (await call<{ jobs: MotionJob[] }>("jobs", "GET")).body.jobs.filter((j) => j.status === "running" && j.stage !== "waiting").map((j) => j.id);
    await expect.poll(async () => (await begun()).length).toBe(2);
    const running = new Set(await begun());
    for (const { body } of answers.sort((a, b) => Number(running.has(a.body.job.id)) - Number(running.has(b.body.job.id)))) await call("job", "POST", { id: body.job.id, body: { action: "cancel" } });
    await settled();
    expect(calls).toHaveLength(2);
  });

  it("refuses a request it cannot mean before anything is asked", async () => {
    for (const body of [{ kind: "create", instruction: " " }, { kind: "create", instruction: "x".repeat(2_001) }, { kind: "change", instruction: "slower" }, { kind: "create", instruction: "x", brandId: "nobody" }, { kind: "create", instruction: "x", model: "y" }]) expect((await ask(body)).status).toBe(400);
    expect((await ask({ kind: "change", graphicId: "../brands", instruction: "x" })).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("reads an answer that tries to be more than a design as a design or not at all", () => {
    expect(drawable({ ...answer("quote").design, layers: [{ type: "text", text: "<script>", font: "body", weight: 400, size: 40, color: "$text" }] }).ok).toBe(true);
    expect(drawable("<html>").ok).toBe(false);
  });
});

describe("previews and pictures", () => {
  it("draws a stored graphic and one being edited, in the length a video gives it", async () => {
    const stored = await call<MotionPreviewView>("stored", "GET", { id: "starter-timeline", query: "?layout=tall" });
    expect(stored.body).toMatchObject({ fps: 30, frames: 240 });
    expect(stored.body.html).toContain("Content-Security-Policy");
    const draft = await call<MotionPreviewView>("preview", "POST", { body: { graphicId: "starter-quote", layout: "wide", values: { quote: "Said in the draft" } } });
    expect(draft.body.html).toContain("draft");
    expect((await graphic("starter-quote")).content.values).toEqual({});
    const { design } = (await graphic("starter-quote")).content;
    expect((await call<MotionPreviewView>("preview", "POST", { body: { graphic: { design }, layout: "wide", seconds: 12 } })).body.frames).toBe(360);
    expect((await call("preview", "POST", { body: { graphic: { design, values: { nobody: 1 } }, layout: "wide" } })).status).toBe(422);
  });

  it("takes a photograph and nothing that only says it is one", async () => {
    const add = (raw: Buffer, type: string) => call<{ mediaId: string; name: string }>("pictures", "POST", { raw, headers: { "content-type": type }, query: "?name=..%2FMy%20portrait.png" });
    expect((await add(Buffer.from("<svg/>"), "image/svg+xml")).status).toBe(415);
    expect((await add(Buffer.from("not a picture"), "image/png")).status).toBe(422);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    expect([415, 422]).toContain((await add(svg, "image/png")).status);
    // One that would arrive cut short is refused for its size, not called something it is not.
    const long = await call<{ error: { message: string } }>("pictures", "POST", { raw: Buffer.alloc(64), headers: { "content-type": "image/jpeg", "content-length": String(12 * 1024 * 1024) } });
    expect(long).toMatchObject({ status: 413, body: { error: { message: "A picture may be at most 10 MB." } } });
    expect((await call("pictures", "POST", { raw: Buffer.alloc(10 * 1024 * 1024 + 1), headers: { "content-type": "image/jpeg" } })).status).toBe(413);
  });

  it.skipIf(FFMPEG_MISSING)("keeps a photograph upright under a plain name, without what the camera wrote in it", async () => {
    const photo = await sharp({ create: { width: 640, height: 800, channels: 3, background: "#c33" } }).jpeg().withExif({ IFD0: { Artist: "Somebody" } }).toBuffer();
    const added = await call<{ mediaId: string; name: string }>("pictures", "POST", { raw: photo, headers: { "content-type": "image/jpeg" }, query: "?name=..%2FMy%20portrait.png" });
    expect(added).toMatchObject({ status: 201, body: { name: ".. My portrait.jpg" } });
    const shown = await call<Buffer>("pictures", "GET", { query: `?mediaId=${added.body.mediaId}` });
    expect(shown.status).toBe(200);
    const [object] = await readdir(path.join(workdir, "data/video-media/objects"));
    const files = await readdir(path.join(workdir, "data/video-media/objects", object));
    const original = await readFile(path.join(workdir, "data/video-media/objects", object, files.find((f) => f.startsWith("original"))!));
    expect(original.includes("Somebody")).toBe(false);
  });
});
