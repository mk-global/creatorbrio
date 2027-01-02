/** What Claude sees of work in the workspace (#630), drawn by the browser that also draws the exports; and thumbnails, whose words are measured there. */
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { STARTERS } from "@/lib/video/motion/starters";
import { changeProject, readProject } from "@/lib/video/thumbnails/make/store";
import { addVersion, currentOf } from "@/lib/video/thumbnails/make/project";
import { connect } from "@/lib/workspace/connection";
import { restartApi } from "./helpers/api-contexts";
import { mcpClient, type McpAnswer } from "./helpers/mcp-client";

let workdir: string;
let originalCwd: string;
let claude: ReturnType<typeof mcpClient>;

const saved = ({ text }: McpAnswer) => {
  const [, id, version] = /^Saved (\S+) ".*", version (\S+)\./.exec(text) ?? [];
  if (!id) throw new Error(text);
  return { id, version };
};
const pictures = ({ blocks }: McpAnswer) => blocks.flatMap((b) => (b.type === "image" ? [Buffer.from(b.data, "base64")] : []));
/** The colour in the middle of a part of a picture, in shares of it. */
async function colourAt(bytes: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
  return [...data.subarray(at, at + 3)];
}
const near = (colour: number[], wanted: number[]) => colour.every((v, i) => Math.abs(v - wanted[i]) < 12);

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-workspace-drawn-")));
  // A graphic is drawn with the fonts bundled in node_modules.
  await symlink(path.join(originalCwd, "node_modules"), path.join(workdir, "node_modules"));
  process.chdir(workdir);
  const { POST } = (await import("@/app/api/workspace/mcp/route")) as { POST: (request: Request) => Promise<Response> };
  claude = mcpClient(POST, "http://127.0.0.1:3000/api/workspace/mcp", (await connect()).key);
});

afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

describe("slides", () => {
  const fill = (colour: string) => ({ html: `<div style="width:1080px;height:1080px;background:${colour}"></div>` });

  it("are seen as they will be exported, those asked for, before and after they are saved", async () => {
    const content = { name: "Colours", size: "1:1", slides: [fill("#ff0000"), fill("#0000ff")] };
    const tried = pictures(await claude.call("check", { kind: "carousel", content, at: ["2"] }));
    expect(near(await colourAt(tried[0], 0.5, 0.5), [0, 0, 255])).toBe(true);
    expect((await claude.call("find", { query: "Colours", kinds: ["carousel"] })).text).toContain("Nothing matches");

    const { id } = saved(await claude.call("save", { kind: "carousel", content, reason: "x" }));
    const [sheet] = pictures(await claude.call("look", { id }));
    const { width = 0, height = 0 } = await sharp(sheet).metadata();
    expect(width).toBeGreaterThan(height);
    expect(near(await colourAt(sheet, 0.25, 0.6), [255, 0, 0])).toBe(true);
    expect(near(await colourAt(sheet, 0.75, 0.6), [0, 0, 255])).toBe(true);
    expect((await claude.call("look", { id, at: ["3"] })).text).toContain("slides 1 to 2");
  });
});

describe("graphics", () => {
  it("are seen on both canvases at the times asked for", async () => {
    const { name, description, category, design } = STARTERS[0];
    const { id } = saved(await claude.call("save", { kind: "graphic", content: { name, description, category, design }, reason: "x" }));
    expect(pictures(await claude.call("look", { id, at: ["0.5", "1"] }))).toHaveLength(2);
    expect((await claude.call("look", { id, at: ["999"] })).refused).toBe(true);
  });
});

describe("thumbnails", () => {
  const words = { id: "words", kind: "text", name: "The words", text: "TOO BIG", font: "Inter", x: 56, y: 10, w: 40, h: 25 };
  let id: string;

  it("show a picture of the workspace, and join one project for one video", async () => {
    const file = path.join(workdir, "green.png");
    await writeFile(file, await sharp({ create: { width: 640, height: 360, channels: 3, background: "#00aa44" } }).png().toBuffer());
    const kept = saved(await claude.call("save", { kind: "picture", content: { name: "Green", file }, reason: "x" }));
    const made = await claude.call("save", { kind: "thumbnail", brand: "none", content: { title: "Why it fits", name: "All green", idea: "Odd", design: { ground: "#102030", layers: [{ id: "back", kind: "picture", name: "The back", picture: kept.id, x: 0, y: 0, w: 50, h: 100 }, words] } }, reason: "First", made_from: [kept.id] });
    ({ id } = saved(made));
    const [seen] = pictures(await claude.call("look", { id }));
    expect(near(await colourAt(seen, 0.25, 0.5), [0, 170, 68])).toBe(true);
    expect(near(await colourAt(seen, 0.75, 0.9), [16, 32, 48])).toBe(true);

    const second = saved(await claude.call("save", { kind: "thumbnail", brand: "none", content: { beside: id, title: "Too big", name: "Only words", design: { ground: "#ffffff", layers: [words] } }, reason: "Another way" }));
    expect(second.id.split("/")[0]).toBe(id.split("/")[0]);
    expect((await claude.call("open", { id })).text).toContain(second.id);
  });

  it("tell when words do not fit, and refuse a picture that is not there", async () => {
    const version = /version (\S+)/.exec((await claude.call("open", { id })).text)![1];
    const long = await claude.call("save", { id, base: version, content: { edits: [{ at: "design/layers/1/text", to: "A WHOLE SENTENCE THAT CANNOT POSSIBLY STAND HERE AT THIS SIZE" }, { at: "design/layers/1/size", to: 300 }] }, reason: "x" });
    expect(long.text).toContain("do not fit their box");
    const now = saved(long).version;
    const gone = await claude.call("save", { id, base: now, content: { edits: [{ at: "design/layers/0/picture", to: "picture:nope" }] }, reason: "x" });
    expect(gone).toMatchObject({ refused: true });
    // A value the editor would quietly replace is named, and nothing is saved.
    const replaced = await claude.call("save", { id, base: now, content: { edits: [{ at: "design/layers/1/colour", to: "tomato" }, { at: "design/layers/1/glimmer", to: 3 }, { at: "design/layers/0/x", to: 900 }] }, reason: "x" });
    for (const place of ["layers/1/colour", "layers/1/glimmer", "layers/0/x"]) expect(replaced.text).toContain(place);
    expect(replaced.refused).toBe(true);
    expect((await claude.call("open", { id })).text).toContain(`version ${now}`);
  });

  it("keep what the person locked and what they did by hand", async () => {
    const [projectId, conceptId] = id.slice("thumbnail:".length).split("/");
    const before = /version (\S+)/.exec((await claude.call("open", { id })).text)![1];
    await changeProject(projectId, (p) => {
      const concept = p.concepts.find((c) => c.id === conceptId)!;
      const version = concept.versions.find((v) => v.id === concept.current)!;
      version.design.layers[1].held = true;
      concept.title = "The person's title";
    });
    const stale = await claude.call("save", { id, base: before, content: { title: "Mine" }, reason: "x" });
    expect(stale.text).toContain("The person's title");
    const now = /now at version (\S+):/.exec(stale.text)![1];
    expect((await claude.call("save", { id, base: now, content: { edits: [{ at: "design/layers/1/x", to: 1 }] }, reason: "x" })).text).toContain("locked");
    saved(await claude.call("save", { id, base: now, content: { edits: [{ at: "design/ground", to: "#334455" }] }, reason: "Warmer" }));
    const concept = (await readProject(projectId)).concepts.find((c) => c.id === conceptId)!;
    expect(concept.title).toBe("The person's title");
    expect(concept.versions.find((v) => v.id === concept.current)).toMatchObject({ said: "Warmer", design: { ground: "#334455" } });
    // What the editor keeps and a new layer may not have stays, and stands in no one's way.
    await changeProject(projectId, (p) => {
      const c = p.concepts.find((x) => x.id === conceptId)!;
      const design = structuredClone(currentOf(c)!.design);
      design.layers.push({ ...structuredClone(design.layers.find((l) => l.kind === "text")!), id: "odd", name: "Odd", held: true, text: "TWO LINES\n" } as (typeof design.layers)[number], { ...structuredClone(design.layers.find((l) => l.kind === "text")!), id: "emptied", name: "Emptied", held: undefined, text: "" } as (typeof design.layers)[number]);
      addVersion(c, { id: "ver-odd", at: new Date().toISOString(), by: "hand", said: "", design });
    });
    const odd = /version (\S+) \(the base/.exec((await claude.call("open", { id })).text)![1];
    saved(await claude.call("save", { id, base: odd, content: { edits: [{ at: "design/ground", to: "#203040" }] }, reason: "Only the ground" }));
    const left = currentOf((await readProject(projectId)).concepts.find((c) => c.id === conceptId)!)!.design;
    expect(left.ground).toBe("#203040");
    expect(left.layers.find((l) => l.id === "odd")).toMatchObject({ text: "TWO LINES\n", held: true });
    expect(left.layers.find((l) => l.id === "emptied")).toMatchObject({ text: "" });
    await changeProject(projectId, (p) => void delete currentOf(p.concepts.find((c) => c.id === conceptId)!)!.design.layers.find((l) => l.id === "odd")!.held);
    // Each state once: the design's own versions are those the history has.
    const states = [...(await claude.call("history", { id })).text.matchAll(/^- (\S+)/gm)].map((m) => m[1]);
    expect(states.length).toBeGreaterThan(3);
    expect(states.filter((s) => concept.versions.some((v) => v.id === s))).toEqual([]);
    saved(await claude.call("restore", { id, version: now }));
    expect((await claude.call("open", { id })).text).toContain("#102030");
    // The first state had other words in the locked layer.
    const first = /^- (\S+) .*: First/m.exec((await claude.call("history", { id })).text)![1];
    expect((await claude.call("restore", { id, version: first })).text).toContain("locked");
  });
});
