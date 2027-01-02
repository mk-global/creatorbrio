/**
 * How Claude is kept at work on a video (#622), with a stand-in that does what
 * each test says: it decides, is told what happened meanwhile and changes its
 * mind; it is stopped, interrupted, out of its allowance and brought back; and
 * what a person made stays theirs. No FFmpeg, no model and no network.
 */
import { hostname } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";

import { directedLine } from "@/lib/video/studio/director";
import { stepLabel } from "@/lib/video/studio/history-labels";
import { Desk } from "@/lib/video/director/desk";
import { newEditProduction } from "@/lib/video/production/new-production";
import type { StretchEnd } from "@/lib/claude-session/stretch";
import { NOT_FINISHED } from "@/lib/video/director/prompt";
import type { SessionState } from "@/lib/claude-session/types";
import type { ProductionOp } from "@/lib/video/production/changes";
import type { Clip } from "@/types/production";
import { directorWorkspace, ID, scripted, textOf, toolsFor, type Act, type DirectorWorkspace, type WorkspaceOptions } from "./helpers/director-fixtures";

let ws: DirectorWorkspace;
afterEach(async () => {
  await ws?.dispose();
  vi.restoreAllMocks();
});

async function start(acts: Act[], options: WorkspaceOptions = {}) {
  const claude = scripted((token) => ws.directors.servedTo(token), acts);
  ws = await directorWorkspace({ ...options, run: claude.run });
  await ws.create();
  return claude;
}
const part = (id: string, say: string, film = ws.film.slice(0, 8)) => ({ part: { id, title: id, beats: [{ say, pictures: [{ film, from: 0, sound: "silent" }] }] } });
const settled = async (state: SessionState) => {
  await vi.waitFor(async () => expect((await ws.files.read(ID))!.state).toBe(state), { timeout: 10_000 });
  await ws.directors.settled(ID);
  return (await ws.directors.view(ID))!;
};
/** A change somebody makes on the page. */
async function byHand(ops: ProductionOp[]) {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  const made = await ws.store.apply(ID, { id: `hand-${Math.random().toString(36).slice(2)}`, baseRevision: loaded.state.history.current.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops });
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
}
const clip = async (id: string) => (await ws.doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id);
const scenes = async () => (await ws.doc()).storyboard?.scenes.map((s) => s.id) ?? [];

describe("Claude at work on a video", () => {
  it("is given the brief whole, decides the order of things itself and changes its mind", async () => {
    const claude = await start([
      async ({ call, request }) => {
        expect(request.input).toContain("Make a short video about the signal");
        expect(request.input).toContain("MUST: No music");
        // It begins at the end, which no fixed order of steps would.
        await call("write_part", part("ending", "They left it open."));
        await call("write_part", { ...part("middle", "Nobody had answered."), after: "start" });
        await call("arrange_parts", { parts: ["ending", "middle"] });
        await call("write_part", part("middle", "Somebody had answered after all."));
        return "WAIT";
      },
    ]);
    await ws.begin({ rules: [{ id: "r1", text: "No music", strength: "must" }] });
    const view = await settled("waiting");
    expect(claude.requests).toHaveLength(1);
    expect(await scenes()).toEqual(["ending", "middle"]);
    expect((await ws.doc()).script?.sections.flatMap((s) => s.lines.map((l) => l.text))).toContain("Somebody had answered after all.");
    expect(view.activity.filter((a) => a.kind === "changed").length).toBe(4);
    // Nothing of automatic production ran, and each change is one step to undo.
    expect((await import("node:fs")).existsSync(`${ws.dir}/data/video/${ID}/autopilot`)).toBe(false);
  });

  it("hears the person in the middle of its work and is not stopped for it", async () => {
    let speak!: () => void;
    const spoken = new Promise<void>((resolve) => (speak = resolve));
    let ready!: () => void;
    const begun = new Promise<void>((resolve) => (ready = resolve));
    let answer = "";
    await start([
      async ({ call }) => {
        await call("write_part", part("open", "First words."));
        ready();
        await spoken;
        answer = await call("read_video");
        return "WAIT";
      },
    ]);
    await ws.begin();
    await begun;
    await byHand([{ op: "renameProduction", name: "The door" }]);
    await ws.directors.say(ID, "Make it funnier please.", { frame: 60 });
    speak();
    const view = await settled("waiting");
    expect(answer).toContain("THE PERSON SAYS (with the player at 2.0 s):\nMake it funnier please.");
    expect(answer).toContain("The person changed the video since you last looked");
    expect(view.messages.filter((m) => m.waiting)).toEqual([]);
  });

  it("tells it once more that the video is not finished, and then leaves it to the person", async () => {
    const claude = await start([async () => "I think that is a good start.", async () => "It stands as it is.", async () => "Nothing more to do."]);
    await ws.begin();
    const view = await settled("waiting");
    expect(claude.requests.map((r) => r.resume)).toEqual([false, true, true]);
    expect(claude.requests[1].input).toBe(NOT_FINISHED);
    expect(view.messages.map((m) => m.text)).toEqual(["I think that is a good start.", "It stands as it is.", "Nothing more to do."]);
  });

  it("goes on in the same session when the person writes again", async () => {
    const claude = await start([async () => "WAIT", async ({ call }) => (await call("write_part", part("open", "As you asked.")), "WAIT")]);
    await ws.begin();
    await settled("waiting");
    await ws.directors.say(ID, "Begin with the door.", {});
    await vi.waitFor(() => expect(claude.requests).toHaveLength(2));
    await settled("waiting");
    expect(claude.requests[1]).toMatchObject({ resume: true, sessionId: claude.requests[0].sessionId });
    expect(claude.requests[1].input).toContain("Begin with the door.");
    expect(await scenes()).toEqual(["open"]);
  });

  it("only helps in a video somebody makes by hand, and is not told to finish it", async () => {
    const claude = await start([async () => "Done: the title is shorter now."]);
    await ws.begin({ task: "help", instruction: "" });
    expect(claude.requests).toHaveLength(0);
    await ws.directors.say(ID, "Make the title shorter.", {});
    await vi.waitFor(() => expect(claude.requests).toHaveLength(1));
    await settled("waiting");
    expect(claude.requests[0].input).toContain("THE PERSON MAKES THIS VIDEO THEMSELVES");
    expect(claude.requests[0].input).toContain("Make the title shorter.");
    expect(claude.requests).toHaveLength(1);
  });
});

describe("what a person made", () => {
  it("is not written over, unless the person said so in words of their own", async () => {
    await start([]);
    await ws.begin({ task: "help" });
    const { call } = ws.tools();
    await call("write_part", part("open", "One two three four five six."));
    const shot = (await clip("open-p1"))!;
    await byHand([{ op: "trimClip", clipId: shot.id, edge: "out", toFrame: shot.start + shot.duration - 5 } as ProductionOp]);
    const mine = JSON.stringify(await clip("open-p1"));

    expect(await call("edit_timeline", { ops: [{ op: "removeClip", clipId: "open-p1", ripple: false }], why: "Tidier" })).toContain("the person made");
    expect(await call("edit_timeline", { ops: [{ op: "removeClip", clipId: "open-p1", ripple: false }], why: "Tidier", they_asked: "take my picture out" })).toContain("the person made");
    expect(JSON.stringify(await clip("open-p1"))).toBe(mine);
    // Writing the part again works round it.
    await call("write_part", part("open", "One two three four five six seven."));
    expect(await clip("open-p1")).toMatchObject({ provenance: { by: "user" } });

    await ws.files.update(ID, (r) => void r.messages.push({ id: "m1", from: "person", text: "Please take my picture out again.", at: new Date().toISOString() }));
    // A few words out of what they said allow nothing.
    expect(await call("edit_timeline", { ops: [{ op: "removeClip", clipId: "open-p1", ripple: false }], why: "As asked", they_asked: "take my picture out" })).toContain("the person made");
    expect(await call("edit_timeline", { ops: [{ op: "removeClip", clipId: "open-p1", ripple: false }], why: "As asked", they_asked: "Please take my picture out again" })).not.toContain("Nothing was changed");
    expect(await clip("open-p1")).toBeUndefined();
  });

  it("tells of a timeline begun as footage alone, which can have no narrator, and edits it without one", async () => {
    await start([]);
    await ws.store.create({ ...newEditProduction({ id: "older", name: "Older", at: new Date().toISOString(), format: "youtube" }), workflow: "footage" });
    const desk = new Desk(ws.options, "older", new AbortController().signal);
    await ws.directors.begin("older", { task: "help", instruction: "", format: "youtube", length: null, narrated: true, source: null, rules: [] }, { allowanceUsd: 5, narrationCharacters: 100 });
    const box = toolsFor(desk);
    expect(textOf(await box.call("write_part", { part: { id: "a", title: "A", beats: [{ say: "Hello.", pictures: [{ black: true }] }] } }))).toContain("cannot have a narrator");
    expect(textOf(await box.call("write_part", { part: { id: "a", title: "A", beats: [{ card: "Hello", seconds: 2 }] } }))).toContain("2.00 s");
  });

  it("is moved along when something before it grows, and stays theirs", async () => {
    await start([]);
    await ws.begin({ task: "help" });
    const { call } = ws.tools();
    await call("write_part", part("open", "One two three."));
    await call("write_part", part("close", "Four five six."));
    const was = (await clip("close-p1"))!;
    await byHand([{ op: "trimClip", clipId: was.id, edge: "out", toFrame: was.start + was.duration - 6 } as ProductionOp]);
    const theirs = (await clip("close-p1"))!;
    await call("write_part", part("open", "One two three four five six seven eight nine ten."));
    const now = (await clip("close-p1"))!;
    expect(now.start).toBeGreaterThan(theirs.start);
    expect(theirs.provenance.by).toBe("user");
    expect(now.provenance).toEqual(theirs.provenance);
  });

  it("can take any step of Claude's back with one undo", async () => {
    await start([]);
    await ws.begin({ task: "help" });
    const { call } = ws.tools();
    await call("write_part", part("open", "One two three."));
    await call("write_part", part("close", "Four five six."));
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    const { history } = loaded.state;
    expect(history.undo.map((s) => stepLabel(s))).toEqual(["Claude's change", "Claude's change"]);
    expect((await ws.store.undo(ID, { changeSetId: "undo-1", at: new Date().toISOString(), baseRevision: history.current.revision } as never)).status).toBe("applied");
    expect(await scenes()).toEqual(["open"]);
    expect(await call("read_video")).toContain("The person changed the video");
  });
});

describe("stopping and going on", () => {
  it("stops at once, keeps what was made and goes on in the same session", async () => {
    let ready!: () => void;
    const begun = new Promise<void>((resolve) => (ready = resolve));
    const claude = await start([
      async ({ call, request }) => {
        await call("write_part", part("open", "First words."));
        ready();
        await new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("stopped"))));
      },
      async () => "WAIT",
    ]);
    await ws.begin();
    await begun;
    await ws.directors.stop(ID);
    expect(await ws.directors.view(ID)).toMatchObject({ state: "stopped", working: false });
    expect(await scenes()).toEqual(["open"]);
    await ws.directors.goOn(ID);
    await vi.waitFor(() => expect(claude.requests).toHaveLength(2));
    await settled("waiting");
    expect(claude.requests[1]).toMatchObject({ resume: true, sessionId: claude.requests[0].sessionId });
  });

  it("waits for the person after a restart, and its tools are closed to the old session", async () => {
    let token = "";
    await start([async ({ request }) => ((token = request.token), new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("stopped")))))]);
    await ws.begin();
    await vi.waitFor(() => expect(token).not.toBe(""));
    const before = ws.directors;
    // The process that worked on it is gone.
    await ws.files.update(ID, (r) => void (r.owner = { pid: 2 ** 22 + 1, host: r.owner!.host, instance: "gone" }));
    const after = ws.restart();
    expect(await after.view(ID)).toMatchObject({ state: "held", held: { code: "interrupted" }, working: false });
    expect(after.servedTo(token)).toBeNull();
    await before.stop(ID);
    expect(before.servedTo(token)).toBeNull();
  });

  it("leaves a video alone that another CreatorBrio works on", async () => {
    await start([async () => "WAIT"]);
    await ws.begin({ task: "help" });
    await ws.files.update(ID, (r) => {
      r.state = "working";
      r.owner = { pid: process.pid, host: hostname(), instance: "other" };
    });
    await expect(ws.directors.say(ID, "Hello?", {})).rejects.toMatchObject({ code: "elsewhere" });
  });

  it("holds when the allowance is used, and goes on when the person allows more", async () => {
    const claude = await start([async () => ({ how: "cap", usd: 2 }) as StretchEnd, async () => "WAIT"]);
    await ws.begin({}, { allowanceUsd: 2 });
    const held = await settled("held");
    expect(held).toMatchObject({ held: { code: "allowance" }, spent: { usd: 2, allowanceUsd: 2 } });
    await ws.directors.say(ID, "Go on.", {});
    expect(claude.requests).toHaveLength(1);
    const { cap } = (await ws.files.read(ID))!.narration;
    await expect(ws.directors.goOn(ID, { narrationCharacters: 5_000 })).rejects.toMatchObject({ code: "invalid" });
    // What started nothing changed nothing but what was said.
    expect((await ws.files.read(ID))!.narration).toMatchObject({ cap });
    expect((await ws.files.read(ID))!.narration.unheard).toBeUndefined();
    await ws.directors.goOn(ID, { allowanceUsd: 10 });
    await vi.waitFor(() => expect(claude.requests).toHaveLength(2));
    await settled("waiting");
    // What the session says it used counts from its beginning, so only what is left is given.
    expect(claude.requests[1].capUsd).toBe(8);
    expect(claude.requests[1].input).toContain("Go on.");
  });

  it("says that it is the end when the most a video may use is used", async () => {
    await start([async () => ({ how: "cap", usd: 100 }) as StretchEnd]);
    await ws.begin({}, { allowanceUsd: 100 });
    expect((await settled("held")).held?.message).toContain("the most one video may use");
    await expect(ws.directors.goOn(ID, { allowanceUsd: 101 })).rejects.toMatchObject({ code: "invalid" });
  });

  it("tells Claude what paid narration the person allows now, while it works and after it was refused an answer", async () => {
    const heard: string[] = [];
    const claude = await start([
      async ({ call }) => {
        await ws.directors.goOn(ID, { narrationCharacters: 700 });
        heard.push(await call("notes", { text: "One." }), await call("notes", { text: "Two." }));
        return "WAIT";
      },
      async () => ({ how: "refused", code: "paid_usage", usd: null, begun: false }) as StretchEnd,
      async () => "WAIT",
      async () => "WAIT",
    ]);
    await ws.begin({ task: "help" }, { narrationCharacters: 0 });
    await ws.directors.say(ID, "Write an opening.", {});
    await settled("waiting");
    expect(heard[0]).toContain("now allows 700 characters");
    expect(heard[1]).not.toContain("now allows");
    await ws.directors.goOn(ID, { narrationCharacters: 900 });
    await settled("held");
    await ws.directors.goOn(ID);
    await vi.waitFor(() => expect(claude.requests).toHaveLength(3));
    await settled("waiting");
    expect(claude.requests[2].input).toContain("now allows 900 characters");
    await ws.directors.goOn(ID);
    await vi.waitFor(() => expect(claude.requests).toHaveLength(4));
    expect(claude.requests[3].input).not.toContain("now allows");
  });

  it("goes on by itself when the plan answers again", async () => {
    const claude = await start([async () => ({ how: "plan_limit", usd: 1, until: Date.now() - 120_000 }) as StretchEnd, async () => "WAIT"]);
    await ws.begin();
    await vi.waitFor(() => expect(claude.requests).toHaveLength(2), { timeout: 5_000 });
    expect((await settled("waiting")).held).toBeNull();
  });

  it("never uses anything but the plan: it holds and says why", async () => {
    await start([async () => ({ how: "refused", code: "paid_usage", usd: null, begun: false }) as StretchEnd]);
    await ws.begin();
    expect((await settled("held")).held).toMatchObject({ code: "paid_usage" });
  });

  it("tries a broken connection again, then starts a session that knows what was done, then asks the person", async () => {
    const broke = { how: "broke", usd: null, begun: false } as StretchEnd;
    const claude = await start([async ({ call }) => (await call("notes", { text: "The idea: the door." }), { how: "broke", usd: 1, begun: true } as StretchEnd), async () => broke, async () => broke, async () => broke]);
    await ws.begin();
    const view = await settled("held");
    expect(view.held?.code).toBe("failed");
    expect(claude.requests).toHaveLength(4);
    const last = claude.requests[3];
    expect(last.resume).toBe(false);
    expect(last.sessionId).not.toBe(claude.requests[0].sessionId);
    expect(last.input).toContain("The idea: the door.");
  });

  it("goes on at once in a new session that knows what was done when the old one is not there any more", async () => {
    const claude = await start([async ({ call }) => (await call("notes", { text: "The idea: the door." }), "WAIT"), async () => ({ how: "lost", usd: null, begun: false }) as StretchEnd, async () => "WAIT"]);
    await ws.begin();
    await settled("waiting");
    await ws.directors.say(ID, "Shorter, please.", {});
    await vi.waitFor(() => expect(claude.requests).toHaveLength(3));
    expect((await settled("waiting")).held).toBeNull();
    expect(claude.requests.map((r) => r.resume)).toEqual([false, true, false]);
    expect(claude.requests[2].sessionId).not.toBe(claude.requests[1].sessionId);
    expect(claude.requests[2].input).toContain("The idea: the door.");
    expect(claude.requests[2].input).toContain("Shorter, please.");
  });

  it("gives what the person said again when nobody heard it", async () => {
    const claude = await start([async () => "WAIT", async () => ({ how: "broke", usd: null, begun: false }) as StretchEnd, async () => "WAIT"]);
    await ws.begin();
    await settled("waiting");
    await ws.directors.say(ID, "Shorter, please.", {});
    await vi.waitFor(() => expect(claude.requests).toHaveLength(3));
    await settled("waiting");
    expect(claude.requests[2].input).toContain("Shorter, please.");
  });

  it("counts what a stretch had used when it is stopped before it says so", async () => {
    let begun = false;
    await start([async ({ call, answer, request }) => {
      await call("read_video");
      answer(0.7);
      begun = true;
      await new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("stopped"))));
    }]);
    await ws.begin();
    await vi.waitFor(() => expect(begun).toBe(true));
    await vi.waitFor(async () => expect((await ws.directors.view(ID))!.spent.usd).toBeCloseTo(0.7));
    await ws.directors.stop(ID);
    expect((await ws.directors.view(ID))!.spent.usd).toBeCloseTo(0.7);
  });

  it("stops when its allowance is used up in the middle of a stretch", async () => {
    const claude = await start([async ({ call, answer }) => {
      await call("read_video");
      answer(50);
      for (let i = 0; i < 200; i++) await call("read_video", { part: `p${i}` });
    }]);
    await ws.begin();
    expect((await settled("held")).held?.code).toBe("allowance");
    expect(claude.requests).toHaveLength(1);
  });

  it("does not begin again and again with an allowance nothing can be done with", async () => {
    const claude = await start([async () => ({ how: "cap", usd: 0, begun: true }) as StretchEnd]);
    await ws.begin();
    expect((await settled("held")).held?.code).toBe("allowance");
    expect(claude.requests).toHaveLength(1);
  });

  it("keeps what the person said waiting until Claude has answered after it", async () => {
    const claude = await start([
      // It is handed over with a tool's answer, and the connection breaks before Claude says anything to it.
      async ({ call }) => {
        await ws.directors.say(ID, "Shorter, please.", {});
        expect(await call("read_video")).toContain("Shorter, please.");
        return { how: "broke", usd: 1, begun: false } as StretchEnd;
      },
      async () => "WAIT",
    ]);
    await ws.begin();
    await settled("waiting");
    expect(claude.requests[1].input).toContain("Shorter, please.");
    expect((await ws.directors.view(ID))!.messages.filter((m) => m.waiting)).toEqual([]);
  });

  it("is worked on by one server at a time", async () => {
    await start([async ({ request }) => new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("stopped"))))]);
    await ws.begin();
    await vi.waitFor(async () => expect((await ws.files.read(ID))!.owner).not.toBeNull());
    const first = ws.directors;
    const second = ws.restart();
    await expect(second.goOn(ID)).rejects.toMatchObject({ code: "elsewhere" });
    await first.stop(ID);
    await second.goOn(ID).catch((e: unknown) => expect(e).toBeUndefined());
    await second.stop(ID);
  });

  it("says why it stands still, also after it had finished", async () => {
    await start([async () => ({ how: "refused", code: "no_subscription", usd: null, begun: false }) as StretchEnd]);
    await ws.begin({ task: "help" });
    await ws.files.update(ID, (r) => void (r.finished = { revision: 1, at: "2027-01-01T00:00:00.000Z", summary: "A short one." }));
    await ws.directors.say(ID, "One more thing.", {});
    const view = await settled("held");
    expect(directedLine(view)).toBe(view.held!.message);
  });

  it("ends going round in circles", async () => {
    await start([async ({ call }) => { for (;;) await call("read_video"); }]);
    await ws.begin();
    expect((await settled("held")).held?.code).toBe("repeating");
  });

  it("ends asking to finish what is not finished, over and over with nothing changed", async () => {
    let told = "";
    await start([async ({ call }) => {
      await call("write_part", part("open", "One."));
      for (;;) told = await call("finish", { summary: "Done." });
    }]);
    await ws.begin();
    expect((await settled("held")).held?.code).toBe("repeating");
    expect(told).toContain("nothing changed in between");
  });

  it("finishes only what was watched and measured", async () => {
    let first = "";
    await start([async ({ call }) => (await call("write_part", part("open", "One.")), (first = await call("finish", { summary: "Done." })), "WAIT")]);
    await ws.begin();
    expect((await settled("waiting")).finished).toBeNull();
    expect(first).toContain("you have not watched this as it is now");
  });
});
