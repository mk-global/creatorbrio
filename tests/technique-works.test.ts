/** Described techniques become usable, or say why not, without anybody writing code (#615). */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MotionCall } from "@/lib/video/motion/assistant";
import { starterOf } from "@/lib/video/picture/starters";

let originalCwd: string;
let workdir: string;
let calls: MotionCall[];
let answer: (c: MotionCall, call: number) => unknown;

const RECIPE = { ...starterOf("starter-dissolve")!.recipe, name: "Slow melt" };
const store = () => import("@/lib/video/motion/technique-store");
const works = () => import("@/lib/video/motion/technique-works");
const make = async (name: string, area: "transition" | "effect" | "editing" = "transition") =>
  (await store()).createTechnique({
    name, area, summary: `${name} in short.`, purpose: "To let time pass.", steps: ["One picture goes.", "The next comes."], look: "Soft.", notes: [], seconds: 1,
    use: { useWhen: "Time passes.", avoidWhen: "Nothing changes.", mood: ["calm"], energy: "calm", settings: [{ name: "Length", value: "1 s" }] },
    seenIn: [],
  } as never);
const caller = async (c: MotionCall) => {
  calls.push(c);
  return answer(c, calls.length);
};
const go = async () => (await works()).makeUsable(caller as never, new AbortController().signal);
const named = async () => Object.fromEntries((await (await store()).listTechniques()).map((t) => [t.name, t.works]));
/** Answers each technique of a call by its name. */
const byName = (say: Record<string, unknown>) => (c: MotionCall) => ({ techniques: [...c.input.matchAll(/^TECHNIQUE (\d+) \[\w+\] ([^,\n.]+)/gm)].map((m) => ({ n: Number(m[1]), ...(say[m[2].trim()] as object) })) });

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-works-")));
  process.chdir(workdir);
});
afterAll(async () => {
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});
beforeEach(async () => {
  calls = [];
  for (const t of await (await store()).listTechniques()) await (await store()).deleteTechnique(t.id);
});

describe("making described techniques usable (#615)", () => {
  it("asks about each once when two ask at the same time", async () => {
    for (const name of ["Melt", "Beat"]) await make(name);
    answer = byName({ Melt: { is: "how", how: "Let it go slowly." }, Beat: { is: "how", how: "Leave silence." } });
    expect((await Promise.all([go(), go()])).sort()).toEqual([0, 2]);
    expect(calls).toHaveLength(1);
  });

  it("keeps what can be drawn, what is done by cutting and what cannot be, and asks about each once", async () => {
    for (const [name, area] of [["Melt", "transition"], ["Beat", "editing"], ["Fold", "transition"]] as const) await make(name, area);
    answer = byName({ Melt: { is: "recipe", recipe: RECIPE, misses: "The grain is not there." }, Beat: { is: "how", how: "Leave silence after the line." }, Fold: { is: "cannot", cannot: "It needs people cut out of the film." } });
    expect(await go()).toBe(3);
    expect(await named()).toEqual({
      Melt: { version: 1, recipe: RECIPE, misses: "The grain is not there." },
      Beat: { version: 1, how: "Leave silence after the line." },
      Fold: { version: 1, cannot: "It needs people cut out of the film." },
    });
    expect(calls).toHaveLength(1);
    // No picture is looked at again.
    expect(calls[0].files.size).toBe(0);
    expect(await go()).toBe(0);
    expect(calls).toHaveLength(1);
    expect(await (await works()).usableReport()).toBe("Of 3 techniques, 1 can be put on your footage, 1 are ways of cutting Claude can use, and 1 cannot be made here yet.");
    // What can be drawn is at once a look like any other.
    const { creativeLibraryOf } = await import("@/lib/video/picture/creative-library");
    const library = creativeLibraryOf(await (await store()).listTechniques());
    expect([...library.looks.values()].filter((l) => l.learned).map((l) => l.name)).toEqual(["Melt"]);
    expect(library.techniques.map((t) => t.name)).toEqual(["Beat"]);
  });

  it("sends back what cannot be read, once, with why, and stores nothing that is not a recipe", async () => {
    await make("Melt");
    await make("Trick");
    const unsafe = { ...RECIPE, shader: "void main(){}" };
    answer = (c, call) => byName({ Melt: { is: "recipe", recipe: call === 1 ? { ...RECIPE, seconds: 90 } : RECIPE }, Trick: { is: "recipe", recipe: unsafe } })(c);
    await go();
    expect(calls).toHaveLength(2);
    expect(calls[1].input).toContain("could not be used");
    const now = await named();
    expect(now.Melt).toMatchObject({ recipe: { seconds: 1 } });
    // Still unread, so it is asked about again another time and offered nowhere meanwhile.
    expect(now.Trick).toBeUndefined();
  });

  it("asks again only about what it could not make when the editor learns more", async () => {
    const [a, b] = [await make("Melt"), await make("Fold")];
    const { changeTechnique, listTechniques } = await store();
    await changeTechnique(a.id, (t) => void (t.works = { version: 0, recipe: RECIPE } as never));
    await changeTechnique(b.id, (t) => void (t.works = { version: 0, cannot: "Not yet." } as never));
    const { unread } = await works();
    expect((await listTechniques()).filter(unread).map((t) => t.name)).toEqual(["Fold"]);
  });

  it("makes no more calls than a search gives it, repairs among them, begins with what is named, and leaves the rest for the button (#615)", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 80; i++) ids.push((await make(`T${String(i).padStart(2, "0")}`)).id);
    const { makeUsable, unreadReport } = await works();
    const search = () => makeUsable(caller as never, new AbortController().signal, undefined, { calls: 12, first: new Set([ids[40], ids[41]]) });
    const all = (c: MotionCall) => ({ techniques: [...c.input.matchAll(/^TECHNIQUE (\d+) \[/gm)].map((m) => ({ n: Number(m[1]), is: "how", how: "Cut on the word." })) });
    // Every answer is of no use, so every call needs its repair, and that is counted too.
    answer = () => ({ techniques: [] });
    expect(await search()).toBe(0);
    expect(calls).toHaveLength(12);
    expect([...calls[0].input.matchAll(/^TECHNIQUE [12] \[\w+\] (T\d+),/gm)].map((m) => m[1]).sort()).toEqual(["T40", "T41"]);
    expect(await unreadReport()).toBe('80 techniques are not read yet for what your videos can use them for. "Find out which can be used in your videos", in the library, does that.');
    calls = [];
    answer = all;
    expect(await search()).toBe(72);
    expect(calls).toHaveLength(12);
    expect(await unreadReport()).toContain("8 techniques are not read yet");
    // The button has no bound.
    calls = [];
    expect(await go()).toBe(8);
    expect(calls).toHaveLength(2);
    expect(await unreadReport()).toBeNull();
  });

  it("keeps what was read when a later call fails, and says that it failed", async () => {
    for (let i = 0; i < 26; i++) await make(`T${String(i).padStart(2, "0")}`);
    answer = (c, call) => {
      if (call > 3) throw new Error("the plan is at its limit");
      return { techniques: [...c.input.matchAll(/^TECHNIQUE (\d+) \[/gm)].map((m) => ({ n: Number(m[1]), is: "how", how: "Cut on the word." })) };
    };
    await expect(go()).rejects.toThrow("the plan is at its limit");
    const read = Object.values(await named()).filter(Boolean).length;
    expect(read).toBe(18);
    answer = (c) => ({ techniques: [...c.input.matchAll(/^TECHNIQUE (\d+) \[/gm)].map((m) => ({ n: Number(m[1]), is: "how", how: "Cut on the word." })) });
    expect(await go()).toBe(8);
  });
});
