/**
 * Giving Claude a video over HTTP (#622), through the real route modules
 * against isolated storage, with a stand-in for Claude: what the page sends
 * becomes the brief, only a person can start, read, speak and stop, a video
 * of automatic production keeps its own assistant, and one made by hand gains
 * a helper with the first thing said.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { updateBrand } from "@/lib/brand";
import { setDirectorStandIns } from "@/lib/video/director/api";
import type { StretchRequest } from "@/lib/claude-session/stretch";
import type { DirectedState, DirectorView } from "@/lib/video/director/types";
import { newEditProduction } from "@/lib/video/production/new-production";
import { restartApi } from "./helpers/api-contexts";

const ORIGIN = "http://127.0.0.1:3000";
type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Record<string, Handler | undefined>;

let workdir: string;
let cwd: string;
let routes: Record<"all" | "one" | "work" | "tools" | "productions" | "old" | "automatic" | "stopOld", Module>;
let asked: StretchRequest[];

beforeAll(async () => {
  cwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-director-api-")));
  process.chdir(workdir);
  const base = "@/app/api/video";
  routes = {
    all: await import(`${base}/director/route`),
    one: await import(`${base}/productions/[id]/director/route`),
    work: await import(`${base}/productions/[id]/director/work/route`),
    tools: await import(`${base}/director/mcp/route`),
    productions: await import(`${base}/productions/route`),
    old: await import(`${base}/productions/[id]/autopilot/route`),
    automatic: await import(`${base}/autopilot/route`),
    stopOld: await import(`${base}/productions/[id]/autopilot/stop/route`),
  } as typeof routes;
});
afterAll(async () => {
  await restartApi();
  setDirectorStandIns({});
  process.chdir(cwd);
  await rm(workdir, { recursive: true, force: true });
});
beforeEach(async () => {
  await restartApi();
  await rm(path.join(workdir, "data"), { recursive: true, force: true });
  asked = [];
  setDirectorStandIns({
    run: (r) => {
      asked.push(r);
      return new Promise((resolve) => r.signal.addEventListener("abort", () => resolve({ how: "stopped", usd: 1, begun: true }), { once: true }));
    },
  });
});

async function call(route: keyof typeof routes, body?: unknown, id?: string, headers: Record<string, string> = {}) {
  const method = body === undefined ? "GET" : "POST";
  const res = await routes[route][method]!(
    new Request(`${ORIGIN}/api/video`, { method, headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", ...(body === undefined ? {} : { origin: ORIGIN, "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
    id ? { params: Promise.resolve({ id }) } : undefined
  );
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> & { code?: string; productionId: string; director: DirectorView; videos: Record<string, DirectedState> } };
}
const start = (more: Record<string, unknown> = {}) => call("all", { instruction: "Explain why we sleep.", format: "youtube", narration: true, ...more });

describe("giving Claude a video", () => {
  it("hands over what the person asked for, the brand's rules and this video's own, and begins", async () => {
    await updateBrand({ playbook: { tone: "Dry.", rules: [{ id: "rule-1", text: "The narrator carries it.", strength: "must", measure: { what: "narration_of_speech", min: 85 } }] } } as never);
    const made = await start({ durationSeconds: 180, rules: [{ id: "rule-1", text: "End on a question.", strength: "prefer" }] });
    expect(made).toMatchObject({ status: 201, body: { status: "started" } });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const { brief, spent, narration, working } = made.body.director;
    expect(brief).toMatchObject({ task: "make", instruction: "Explain why we sleep.", narrated: true, source: null, length: { seconds: 180, asked: false } });
    expect(brief.rules.map((r) => [r.id, r.strength, r.text])).toEqual([["rule-1", "must", "The narrator carries it."], ["video-rule-1", "prefer", "End on a question."]]);
    expect(spent).toEqual({ usd: 0, allowanceUsd: 30 });
    expect(narration!.cap).toBeGreaterThan(1_000);
    expect(working).toBe(true);
    expect(asked[0].input).toContain("MUST: The narrator carries it.");
    expect(asked[0].input).toContain("End on a question.");
    // Automatic production knows nothing of it.
    expect((await call("old", undefined, made.body.productionId)).body).toMatchObject({ run: null });
    expect((await call("all")).body.videos[made.body.productionId]).toEqual({ task: "make", state: "working", working: true, finished: null, collectionId: null });
  });

  it("leaves the length to Claude when none is asked for, with room for the longest", async () => {
    const { body } = await start();
    expect(body.director.brief.length).toBeNull();
    expect(body.director.spent.allowanceUsd).toBe(100);
  });

  it("leaves the brand's rules out with its playbook, and begins a silent video without a narrator", async () => {
    await updateBrand({ playbook: { rules: [{ id: "rule-1", text: "No music.", strength: "must" }] } } as never);
    const { body } = await start({ playbook: false, narration: false });
    expect(body.director.brief).toMatchObject({ rules: [], narrated: false });
    expect(body.director.narration).toBeNull();
  });

  it("refuses what it cannot take, before anything is made", async () => {
    for (const wrong of [{ instruction: "" }, { format: "film" }, { rules: [{ id: "r", text: "", strength: "must" }] }, { rules: [{ id: "r", text: "x", strength: "always" }] }, { collectionId: "nothing-here" }, { budgetUsd: -1 }, { budgetUsd: 0.3 }, { steps: [] }]) {
      expect((await start(wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await call("all")).body.videos).toEqual({});
    expect(asked).toEqual([]);
  });

  it("is only for a person: not for an agent, another site or Claude's own tools' token", async () => {
    const { body } = await start();
    const id = body.productionId;
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const token = asked[0].token;
    const agent = { authorization: `Bearer ${token}` };
    const site = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
    for (const headers of [agent, site]) {
      for (const refused of [await call("all", { instruction: "x", format: "youtube" }, undefined, headers), await call("one", undefined, id, headers), await call("one", { text: "Hi" }, id, headers), await call("work", { action: "stop" }, id, headers)]) {
        expect([401, 403]).toContain(refused.status);
      }
    }
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    expect((await call("tools", list)).status).toBe(401);
    expect((await call("tools", list, undefined, agent)).status).toBe(200);
    await call("work", { action: "stop" }, id);
    expect((await call("tools", list, undefined, agent)).status).toBe(401);
  });
});

describe("working together on it", () => {
  it("takes a message with what the person looks at, stops, and goes on with more", async () => {
    const id = (await start({ durationSeconds: 60 })).body.productionId;
    const said = await call("one", { text: " Slower,\r\nplease. ", context: { frame: 90, words: "the  middle" } }, id);
    expect(said.status).toBe(202);
    expect(said.body.director.messages.at(-1)).toMatchObject({ from: "person", text: "Slower,\nplease.", context: { seconds: 3, words: "the middle" }, waiting: true });
    expect((await call("work", { action: "stop" }, id)).body.director).toMatchObject({ state: "stopped", working: false });
    expect((await call("work", { action: "continue", allowanceUsd: 45, narrationCharacters: 9_000 }, id)).body.director).toMatchObject({ working: true, spent: { allowanceUsd: 45 }, narration: { cap: 9_000 } });
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1].input).toContain("Slower,\nplease.");
    for (const wrong of [{ text: "" }, { text: "x", context: { frame: -1 } }, { text: "x", to: "y" }, { text: "x".repeat(6_001) }]) expect((await call("one", wrong, id)).status).toBe(400);
    for (const wrong of [{ action: "go" }, { action: "continue", allowanceUsd: 0 }, { action: "continue", narrationCharacters: 1.5 }]) expect((await call("work", wrong, id)).status).toBe(400);
  });

  it("helps with a video made by hand from the first thing said", async () => {
    const made = await call("productions", { production: newEditProduction({ id: "by-hand", name: "Mine", at: new Date().toISOString(), format: "youtube" }) });
    expect(made.status).toBe(201);
    expect((await call("one", undefined, "by-hand")).body.director).toBeNull();
    expect((await call("work", { action: "stop" }, "by-hand"))).toMatchObject({ status: 404 });
    const { body } = await call("one", { text: "Write an opening." }, "by-hand");
    expect(body.director).toMatchObject({ working: true, brief: { task: "help" } });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].input).toContain("Write an opening.");
    expect((await call("one", { text: "Hello?" }, "nobody")).status).toBe(404);
    // No price was shown, so no voice that costs money may be used until the person allows it.
    expect(body.director.narration).toEqual({ cap: 0, used: 0, uncertain: 0 });
    expect((await call("work", { action: "continue", narrationCharacters: 2_000 }, "by-hand")).body.director.narration!.cap).toBe(2_000);
  });

  it("gives no paid narration to a start that says nothing of a voice, and the usual amount to one that asks for it", async () => {
    const cap = async (more: Record<string, unknown>) => (await start(more)).body.director.narration?.cap;
    expect(await cap({ narration: undefined })).toBe(0);
    expect(await cap({ narration: true })).toBeGreaterThan(1_000);
    expect(await cap({ narration: undefined, narrationCharacters: 500 })).toBe(500);
  });

  it("leaves a video of automatic production to its own assistant", async () => {
    const made = await routes.automatic.POST!(new Request(`${ORIGIN}/api/video`, { method: "POST", headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ instruction: "Explain why we sleep.", format: "youtube" }) }));
    const { productionId } = (await made.json()) as { productionId: string };
    expect(productionId).toBeTruthy();
    await routes.stopOld.POST!(new Request(`${ORIGIN}/api/video`, { method: "POST", headers: { host: "127.0.0.1:3000", "x-creatorbrio-request": "studio", "sec-fetch-site": "same-origin", origin: ORIGIN, "content-type": "application/json" }, body: "{}" }), { params: Promise.resolve({ id: productionId }) });
    expect(await call("one", { text: "Write an opening." }, productionId)).toMatchObject({ status: 409, body: { error: { code: "already_directed" } } });
    expect(asked).toHaveLength(0);
  });
});
