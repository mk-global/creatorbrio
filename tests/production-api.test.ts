/**
 * The Production API (WS1 #120) through its real route modules, against
 * isolated storage: authority and forgery, request validation, typed errors,
 * revision conflicts, agent runs, confirmation gates, recovery and restart.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { proxy } from "@/proxy";
import { admitProduction } from "@/lib/video/production";
import { claimBasis, heldLines } from "@/lib/video/production/claims";
import { planTrim } from "@/lib/video/studio/edits";
import type { Production } from "@/types/production";
import { registerFixtureMedia } from "./helpers/media-fixtures";
import { footageProduction, handBuiltProduction, hybridProduction, scriptProduction } from "./helpers/production-fixtures";
import { restartApi } from "./helpers/api-contexts";

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Routes = Record<string, Record<string, Handler | undefined>>;

let workdir: string;
let originalCwd: string;
let routes: Routes;
let key: string;
const ORIGIN = "http://127.0.0.1:3000";

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-video-api-")));
  process.chdir(workdir);
  const base = "@/app/api/video/productions";
  routes = {
    collection: await import(`${base}/route`),
    production: await import(`${base}/[id]/route`),
    changes: await import(`${base}/[id]/changes/route`),
    undo: await import(`${base}/[id]/undo/route`),
    redo: await import(`${base}/[id]/redo/route`),
    labels: await import(`${base}/[id]/labels/route`),
    restore: await import(`${base}/[id]/labels/[name]/restore/route`),
    runs: await import(`${base}/[id]/runs/route`),
    decision: await import(`${base}/[id]/runs/[runId]/decision/route`),
    recover: await import(`${base}/[id]/recover/route`),
  } as Routes;
  const { apiContext } = await import("@/lib/video/production/api/handlers");
  key = await apiContext().authority.humanKey();
});

afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

/** A server restart over the same files; see `restartApi`. */
const restart = restartApi;

beforeEach(async () => {
  await restart();
  await rm(path.join(workdir, "data", "video"), { recursive: true, force: true });
  await registerFixtureMedia(path.join(workdir, "data"));
});

interface CallOptions {
  human?: boolean;
  humanKey?: string;
  token?: string;
  body?: unknown;
  raw?: string;
  contentType?: string;
  origin?: string;
  host?: string;
  params?: Record<string, string>;
  method?: string;
}

async function call(route: string, options: CallOptions = {}) {
  const method = options.method ?? (options.body !== undefined || options.raw !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { host: options.host ?? "127.0.0.1:3000" };
  if (options.human !== false && (options.human || options.humanKey)) headers["x-creatorbrio-human-key"] = options.humanKey ?? key;
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.origin) headers.origin = options.origin;
  let body: string | undefined;
  if (options.raw !== undefined || options.body !== undefined) {
    body = options.raw ?? JSON.stringify(options.body);
    headers["content-type"] = options.contentType ?? "application/json";
  }
  const handler = routes[route][method];
  if (!handler) throw new Error(`${route} has no ${method}`);
  const response = await handler(new Request(`${ORIGIN}/api/video/productions`, { method, headers, body }), { params: Promise.resolve(options.params ?? {}) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text, headers: response.headers };
}

const human = (route: string, options: CallOptions = {}) => call(route, { human: true, ...options });
const id = (productionId = "prod-footage") => ({ params: { id: productionId } });

async function create(doc = footageProduction()) {
  const res = await human("collection", { body: { production: doc } });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function read(productionId = "prod-footage", options: CallOptions = { human: true }) {
  const res = await call("production", { ...options, ...id(productionId) });
  return res;
}

const rename = (baseRevision: number, name: string) => ({ baseRevision, summary: `Rename to ${name}`, ops: [{ op: "renameProduction", name }] });

async function generation(productionId = "prod-footage"): Promise<number> {
  return (await read(productionId)).body.generation;
}

// ---------------------------------------------------------------------------

describe("authority comes from a credential, never from the body", () => {
  it("refuses every operation without a credential, and with a wrong or doubled one", async () => {
    await create();
    for (const [route, options] of [
      ["collection", {}],
      ["collection", { body: { production: footageProduction() } }],
      ["production", id()],
      ["changes", { ...id(), body: rename(7, "x") }],
    ] as [string, CallOptions][]) {
      const res = await call(route, options);
      expect(res.status, route).toBe(401);
      expect(res.body.error.code).toBe("authority_required");
    }
    expect((await call("production", { ...id(), humanKey: "0".repeat(64) })).body.error.code).toBe("invalid_credential");
    expect((await call("production", { ...id(), token: "cbrun_" + "a".repeat(64) })).body.error.code).toBe("invalid_credential");
    expect((await call("production", { ...id(), human: true, token: "cbrun_" + "a".repeat(64) })).body.error.code).toBe("ambiguous_credential");
  });

  it("keeps the human key in an owner-only file and never returns it", async () => {
    const file = path.join(workdir, "data", "video-studio.key");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    await create();
    const run = await human("runs", { ...id(), body: {} });
    for (const res of [await read(), await human("collection"), run]) expect(res.text).not.toContain(key);
  });

  it("refuses actor, role, run, id, time and approval fields instead of trusting them", async () => {
    await create();
    const before = await generation();
    for (const forged of [{ by: "user" }, { actor: "human" }, { role: "admin" }, { userId: "u1" }, { runId: "run-x" }, { approved: true }, { id: "cs-mine" }, { at: "2030-01-01T00:00:00.000Z" }, { override: true }]) {
      const res = await human("changes", { ...id(), body: { ...rename(7, "Forged"), ...forged } });
      expect(res.status, JSON.stringify(forged)).toBe(400);
      expect(res.body.error).toMatchObject({ code: "server_owned_field", fields: Object.keys(forged) });
    }
    expect((await human("changes", { ...id(), body: { ...rename(7, "x"), extra: 1 } })).body.error.code).toBe("unknown_field");
    expect(await generation()).toBe(before);
  });

  it("gives an agent only its own run's changes on its own production, as an agent", async () => {
    await create();
    await create(scriptProduction());
    const { token, runId } = (await human("runs", { ...id(), body: {} })).body;
    expect(runId).toMatch(/^run-[0-9a-f]{16}$/);

    const edit = await call("changes", { ...id(), token, body: rename(7, "Agent name") });
    expect(edit.status, edit.text).toBe(200);
    const state = (await read()).body;
    expect(state.run).toMatchObject({ runId, changeSetIds: [edit.body.changeSetId], interrupted: false });

    // The engine refuses an agent approval however the request is phrased.
    const approve = await call("changes", { ...id(), token, body: { baseRevision: 8, summary: "approve", ops: [{ op: "setSceneStatus", sceneId: "scene-hook", status: "final" }] } });
    expect(approve.status).toBe(422);
    expect(approve.body.error.issues[0]).toMatchObject({ code: "forbidden" });
    expect((await call("changes", { ...id(), token, body: { ...rename(8, "x"), by: "user" } })).body.error.code).toBe("server_owned_field");
    // Nor can it say that a clip it lays is the person's (#622).
    const claimed = { baseRevision: 8, summary: "theirs", ops: [{ op: "insertClip", trackId: "t", clip: {}, theirs: true }] };
    expect((await call("changes", { ...id(), token, body: claimed })).body.error).toMatchObject({ code: "server_owned_field", fields: ["theirs"] });

    // Nothing else is open to an agent, and nothing on another production.
    const g = await generation();
    for (const [route, options] of [
      ["collection", {}],
      ["undo", { ...id(), body: { expectedGeneration: g } }],
      ["labels", { ...id(), body: { name: "v1" } }],
      ["runs", { ...id(), body: {} }],
      ["decision", { params: { id: "prod-footage", runId }, body: { decision: "keep", expectedGeneration: g } }],
      ["recover", { ...id(), body: { fromGeneration: 1, expectedGeneration: g } }],
      ["production", id("prod-script")],
      ["changes", { ...id("prod-script"), body: rename(3, "x") }],
    ] as [string, CallOptions][]) {
      const res = await call(route, { ...options, token });
      expect(res.status, route).toBe(403);
      expect(res.body.error.code).toBe("forbidden");
    }
    expect((await call("collection", { token, body: { production: hybridProduction() } })).status).toBe(403);
  });
});

describe("requests are validated before anything is read or written", () => {
  beforeEach(async () => void (await create()));

  it("refuses malformed, wrongly typed and oversized bodies", async () => {
    const send = (options: CallOptions) => human("changes", { ...id(), ...options });
    expect((await send({ raw: "{not json" })).body.error.code).toBe("invalid_json");
    expect((await send({ raw: "[1,2]" })).body.error.code).toBe("invalid_body");
    expect((await send({ raw: JSON.stringify(rename(7, "x")), contentType: "text/plain" })).status).toBe(415);
    const big = JSON.stringify({ ...rename(7, "x"), summary: "x".repeat(2 * 1024 * 1024) });
    const tooBig = await send({ raw: big });
    expect([tooBig.status, tooBig.body.error.code]).toEqual([413, "body_too_large"]);
    expect((await send({ body: { summary: "x", ops: [] } })).body.error).toMatchObject({ code: "missing_field", fields: ["baseRevision"] });
    expect(await generation()).toBe(1);
  });

  it("refuses ids that could reach outside the store, in every encoding", async () => {
    for (const bad of ["../etc", "..%2Fetc", "..\\etc", "prod/../../x", "%2e%2e", "prod\u0000x", "a".repeat(65), ".hidden", ""]) {
      for (const route of ["production", "changes"]) {
        const res = await human(route, { params: { id: bad }, ...(route === "changes" ? { body: rename(7, "x") } : {}) });
        expect(res.status, `${route} ${JSON.stringify(bad)}`).toBe(400);
        expect(res.body.error.code).toBe("invalid_id");
      }
    }
    expect(await readdir(path.join(workdir, "data", "video"))).toEqual(["prod-footage"]);
  });

  it("answers only the methods each route defines", () => {
    expect(Object.keys(routes.collection).filter((k) => /^[A-Z]+$/.test(k)).sort()).toEqual(["GET", "POST"]);
    expect(Object.keys(routes.production).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["GET"]);
    for (const name of ["changes", "undo", "redo", "labels", "restore", "runs", "decision", "recover"]) {
      expect(Object.keys(routes[name]).filter((k) => /^[A-Z]+$/.test(k)), name).toEqual(["POST"]);
    }
  });

  it("keeps the loopback Host and cross-site Origin protections, in the proxy and in each route", async () => {
    const refused = await human("changes", { ...id(), body: rename(7, "x"), origin: "https://evil.example" });
    expect([refused.status, refused.body.error.code]).toEqual([403, "request_refused"]);
    expect((await human("production", { ...id(), host: "evil.example:3000" })).status).toBe(403);
    expect((await human("changes", { ...id(), body: rename(7, "Same origin"), origin: ORIGIN })).status).toBe(200);

    const viaProxy = (method: string, headers: Record<string, string>) =>
      proxy(new NextRequest(`${ORIGIN}/api/video/productions/prod-footage/changes`, { method, headers }));
    expect(viaProxy("POST", { host: "127.0.0.1:3000", origin: "https://evil.example" }).status).toBe(403);
    expect(viaProxy("GET", { host: "rebound.example:3000" }).status).toBe(403);
    expect(viaProxy("POST", { host: "127.0.0.1:3000" }).status).toBe(200);
  });
});

describe("revision handling and typed errors", () => {
  beforeEach(async () => void (await create()));

  it("rejects a stale change set with the revisions involved, and nothing is written", async () => {
    expect((await human("changes", { ...id(), body: rename(7, "First") })).status).toBe(200);
    const stale = await human("changes", { ...id(), body: rename(7, "Second") });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: "stale_revision", expectedRevision: 7, actualRevision: 8 });
    expect((await read()).body.production.name).toBe("First");
  });

  it("accepts exactly one of several parallel change sets against one revision", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => human("changes", { ...id(), body: rename(7, `Writer ${i}`) })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409 && r.body.error.code === "stale_revision")).toHaveLength(5);
    expect(await generation()).toBe(2);
  });

  it("maps engine and store failures to stable codes", async () => {
    expect((await read("prod-missing")).body.error.code).toBe("not_found");
    expect((await human("collection", { body: { production: footageProduction() } })).body.error.code).toBe("already_exists");
    const invalid = await human("collection", { body: { production: { ...scriptProduction(), revision: -1 } } });
    expect([invalid.status, invalid.body.error.code, invalid.body.error.stage]).toEqual([422, "rejected", "admission"]);
    const badOp = await human("changes", { ...id(), body: { baseRevision: 7, summary: "x", ops: [{ op: "setPath", path: "revision", value: 1 }] } });
    expect([badOp.status, badOp.body.error.issues[0].code]).toEqual([422, "unknown_op"]);
  });
});

describe("a created document carries nothing only automatic production records (#342)", () => {
  const QUOTE = "Agents alternate between planning their next step and acting on it";
  const ADVANCE = { policy: "autopilot.realize@1", runId: "svc-1", at: "2026-12-04T10:00:00.000Z", evidence: [] };

  /** The script fixture with a claim that quotes its source, as a client might build it. */
  function withEvidence(): Production {
    const doc = scriptProduction();
    const claims = doc.research!.claims.map((c, i) => (i === 0 ? { ...c, evidence: [{ sourceId: c.sourceIds[0], quote: QUOTE }] } : c));
    return { ...doc, research: { ...doc.research!, claims } };
  }

  /** The same document with a verdict whose basis is correct, which anyone can compute: a content hash. */
  function withVerdict(): Production {
    const doc = withEvidence();
    const [first, ...rest] = doc.research!.claims;
    const verification = { verdict: "supported", reason: "The passage states it directly.", quoteCheck: "found", basis: claimBasis(doc, first) } as const;
    return { ...doc, research: { ...doc.research!, claims: [{ ...first, verification }, ...rest] } };
  }

  const notStored = async () => expect((await read("prod-script")).body.error.code).toBe("not_found");

  it("refuses a claim's verdict, however correct its basis, and writes nothing", async () => {
    const doc = withVerdict();
    // Admission alone would accept it, and `currentVerification` would call it current: only the route's rule refuses it.
    expect(admitProduction(doc).ok).toBe(true);
    const res = await human("collection", { body: { production: doc } });
    expect([res.status, res.body.error.code, res.body.error.stage]).toEqual([422, "rejected", "admission"]);
    expect(res.body.error.issues).toEqual([{ opIndex: null, path: "research.claims[0].verification", code: "forbidden", message: "a claim's verdict is recorded only by automatic production" }]);
    await notStored();
  });

  it("refuses a production's automatic advance and a scene's, by path", async () => {
    const doc = scriptProduction();
    const scenes = doc.storyboard!.scenes.map((s, i) => (i === 0 ? { ...s, advance: ADVANCE } : s));
    const both = { ...doc, stageAdvance: ADVANCE, storyboard: { ...doc.storyboard!, scenes } };
    expect(admitProduction(both).ok).toBe(true);
    const res = await human("collection", { body: { production: both } });
    expect([res.status, res.body.error.code]).toEqual([422, "rejected"]);
    expect(res.body.error.issues.map((i: { path: string; code: string }) => [i.path, i.code])).toEqual([
      ["stageAdvance", "forbidden"],
      ["storyboard.scenes[0].advance", "forbidden"],
    ]);
    await notStored();
  });

  it("refuses a line's authorship stamp, whoever it names, and writes nothing (#380)", async () => {
    for (const by of ["system", "user"] as const) {
      const doc = scriptProduction();
      const [section, ...rest] = doc.script!.sections;
      const stamped = { ...doc, script: { ...doc.script!, sections: [{ ...section, lines: section.lines.map((l, i) => (i === 0 ? { ...l, author: { by, changeSetId: "cs-made-up" } } : l)) }, ...rest] } };
      // Admission alone would accept it: only the route's rule refuses it.
      expect(admitProduction(stamped).ok).toBe(true);
      const res = await human("collection", { body: { production: stamped } });
      expect([res.status, res.body.error.code, res.body.error.stage]).toEqual([422, "rejected", "admission"]);
      expect(res.body.error.issues).toEqual([{ opIndex: null, path: "script.sections[0].lines[0].author", code: "forbidden", message: "a line's authorship stamp is recorded only by the engine, from the change set that decides the line" }]);
      await notStored();
    }
    // The same document without a stamp is created, and its lines stay unstamped until a change set decides them.
    expect((await human("collection", { body: { production: scriptProduction() } })).status).toBe(201);
    for (const section of (await read("prod-script")).body.production.script.sections) for (const line of section.lines) expect(line.author).toBeUndefined();
  });

  it("still creates an ordinary document, including claims with evidence and no verdict", async () => {
    expect((await human("collection", { body: { production: withEvidence() } })).status).toBe(201);
    const stored = (await read("prod-script")).body.production;
    expect(stored.research.claims[0].evidence).toEqual([{ sourceId: "src-1", quote: QUOTE }]);
    expect(stored.research.claims[0].verification).toBeUndefined();
  });
});

describe("the lines a production made by hand holds from narration (#357)", () => {
  const HAND = "hand-built";
  const change = async (ops: unknown[]) => {
    const { revision } = (await read(HAND)).body;
    const res = await human("changes", { body: { baseRevision: revision, summary: "Release a held line", ops }, ...id(HAND) });
    expect(res.status, res.text).toBe(200);
    return (await read(HAND)).body;
  };

  it("names each held line with the claims that hold it and why, where only automatic production could assess them", async () => {
    await create(handBuiltProduction(HAND));
    const view = (await read(HAND)).body;
    expect(view.heldLineIds).toEqual(["line-2"]);
    expect(view.heldLines).toEqual([{ lineId: "line-2", claims: [{ claimId: "claim-1", reason: "not_assessed" }] }]);
  });

  it("releases a line when an edit leaves its claims out, as the Studio's Outline sends a rewrite", async () => {
    await create(handBuiltProduction(HAND));
    const view = await change([{ op: "editScriptLine", lineId: "line-2", text: "I sleep better after a walk in the morning.", claimIds: [] }]);
    expect([view.heldLineIds, view.heldLines]).toEqual([[], []]);
  });

  it("releases a line when the person marks the claim their own assertion", async () => {
    await create(handBuiltProduction(HAND));
    const { production } = (await read(HAND)).body as { production: Production };
    const claim = production.research!.claims[0];
    const view = await change([{ op: "upsertClaim", claim: { ...claim, status: "user-asserted" } }]);
    expect([view.heldLineIds, view.heldLines]).toEqual([[], []]);
  });

  it("says a claim whose current verdict is not supported holds a line for that reason, apart from one with no current verdict", () => {
    const doc = handBuiltProduction(HAND);
    const [claim] = doc.research!.claims;
    const verification = { verdict: "contradicted", reason: "The passage says the opposite.", quoteCheck: "found", basis: claimBasis(doc, claim) } as const;
    const other = { ...claim, id: "claim-2", text: "Another claim, judged for other words.", verification: { ...verification, verdict: "supported", basis: "0".repeat(64) } } as const;
    doc.research!.claims = [{ ...claim, verification }, other];
    doc.script!.sections[0].lines[1].claimIds = ["claim-1", "claim-2"];
    expect(heldLines(doc)).toEqual([{ lineId: "line-2", claims: [{ claimId: "claim-1", reason: "not_supported" }, { claimId: "claim-2", reason: "not_assessed" }] }]);
  });
});

describe("who wrote each automatic caption's stored words, from the journal (#372)", () => {
  const AUTO = "auto-captions";
  const LINE_1 = "Start the evening an hour earlier.";

  /** Automatic production writes scene 1's caption from line 1 in its own run; the person then trims it and rewrites line 1. */
  async function automaticCaptionRewritten(): Promise<void> {
    const doc = handBuiltProduction(AUTO);
    doc.timeline.tracks[0].clips = [];
    await create(doc);
    const { apiContext } = await import("@/lib/video/production/api/handlers");
    const store = apiContext().store;
    const runId = `svc-${randomUUID()}`;
    const at = new Date().toISOString();
    expect((await store.beginRun(AUTO, { runId })).status).toBe("applied");
    const clip = { kind: "graphics", id: "scene-1-cap", start: 0, duration: 90, layer: "front", sceneId: "scene-1", capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 90, text: LINE_1 }] } } };
    const realized = await store.apply(AUTO, { id: "cs-realize", baseRevision: (await read(AUTO)).body.revision, at, by: "system", runId, summary: "Realize scene 1", ops: [{ op: "insertClip", trackId: "t-captions", clip }] });
    expect(realized.status, JSON.stringify(realized)).toBe("applied");
    expect((await store.endRun(AUTO, { runId, decision: "keep", changeSetId: "cs-keep", at })).status).toBe("applied");
    for (const ops of [planTrim((await read(AUTO)).body.production, "scene-1-cap", "out", 80)!.ops, [{ op: "editScriptLine", lineId: "line-1", text: "Start the evening two hours earlier." }]]) {
      const res = await human("changes", { body: { baseRevision: (await read(AUTO)).body.revision, summary: "Edit", ops }, ...id(AUTO) });
      expect(res.status, res.text).toBe(200);
    }
  }

  it("says automatic production wrote words a rewritten line no longer says, and that the journal cannot say for words a production made by hand came with", async () => {
    await automaticCaptionRewritten();
    const view = (await read(AUTO)).body;
    expect(view.production.timeline.tracks[0].clips[0].provenance.by).toBe("system");
    expect(view.captionAuthors).toEqual([{ clipId: "scene-1-cap", writtenBy: "system" }]);
    await create(handBuiltProduction("hand-built"));
    expect((await read("hand-built")).body.captionAuthors).toEqual([{ clipId: "scene-1-cap", writtenBy: "unknown" }]);
    // A production with no such caption names none, and its journal is not read.
    await create();
    expect((await read()).body.captionAuthors).toEqual([]);
  });

  it("answers unknown, and still serves the production, when an older record cannot be read", async () => {
    await automaticCaptionRewritten();
    const journal = path.join(workdir, "data", "video", AUTO, "journal");
    const names = (await readdir(journal)).sort();
    for (const name of names.slice(0, -1)) await writeFile(path.join(journal, name), "{ damaged");
    const res = await read(AUTO);
    expect(res.status, res.text).toBe(200);
    expect(res.body.captionAuthors).toEqual([{ clipId: "scene-1-cap", writtenBy: "unknown" }]);
  });
});

describe("a created document's pronunciations are held to the entry rule (#342)", () => {
  /** The script fixture with these pronunciations in its voice, a line's delivery and a scene's voice direction. */
  function withPronunciations(pronunciations: Record<string, string>): Production {
    const doc: Production = JSON.parse(JSON.stringify(scriptProduction()));
    doc.voice = { ...doc.voice!, defaultDirection: { ...doc.voice!.defaultDirection, pronunciations } };
    doc.script!.sections[0].lines[0].delivery = { rate: 0.9, pronunciations };
    doc.storyboard!.scenes[0].audio.voiceDirection = { rate: 0.85, pronunciations };
    return doc;
  }

  const notStored = async () => expect((await read("prod-script")).body.error.code).toBe("not_found");
  const PATHS = ["voice.defaultDirection.pronunciations", "script.sections[0].lines[0].delivery.pronunciations", "storyboard.scenes[0].audio.voiceDirection.pronunciations"];

  it("refuses a control, invisible or text-direction character, by path, and writes nothing", async () => {
    // Admission alone accepts these, as it does for every stored document: only the route's entry rule refuses them.
    for (const ch of ["\t", "\n", "\u202e", "\u200b", "\u2028", "\ufeff"]) {
      const doc = withPronunciations({ [`Lov${ch}ell`]: "LUV-ul" });
      expect(admitProduction(doc).ok, `U+${ch.charCodeAt(0).toString(16)}`).toBe(true);
      const res = await human("collection", { body: { production: doc } });
      expect([res.status, res.body.error.code, res.body.error.stage], `U+${ch.charCodeAt(0).toString(16)}`).toEqual([422, "rejected", "admission"]);
      expect(res.body.error.issues.map((i: { path: string; code: string }) => [i.path, i.code])).toEqual(PATHS.map((path) => [path, "invalid_value"]));
      await notStored();
    }
    // A respelling is held to it too.
    const respelling = await human("collection", { body: { production: withPronunciations({ Lovell: "LUV\nul" }) } });
    expect([respelling.status, respelling.body.error.code]).toEqual([422, "rejected"]);
    await notStored();
  });

  it("refuses a word with punctuation at either end, which could never match, by path, naming it, and writes nothing (#347)", async () => {
    for (const word of ["Dr.", "U.S.", "&"]) {
      const doc = withPronunciations({ [word]: "x" });
      expect(admitProduction(doc).ok, word).toBe(true);
      const res = await human("collection", { body: { production: doc } });
      expect([res.status, res.body.error.code, res.body.error.stage], word).toEqual([422, "rejected", "admission"]);
      expect(res.body.error.issues.map((i: { path: string; code: string }) => [i.path, i.code])).toEqual(PATHS.map((path) => [path, "invalid_value"]));
      expect(res.body.error.issues.every((i: { message: string }) => i.message.includes(JSON.stringify(word)))).toBe(true);
      await notStored();
    }
    // The same word without its punctuation is the one that matches, and is accepted.
    expect((await human("collection", { body: { production: withPronunciations({ Dr: "Doctor", "U.S": "you ess" }) } })).status).toBe(201);
  });

  it("reports an automatic record and a pronunciation together, and creates a document with the joiners and a soft hyphen", async () => {
    const both = { ...withPronunciations({ "Lov\tell": "LUV-ul" }), stageAdvance: { policy: "autopilot.realize@1", runId: "svc-1", at: "2026-12-04T10:00:00.000Z", evidence: [] } };
    const res = await human("collection", { body: { production: both } });
    expect(res.body.error.issues.map((i: { path: string; code: string }) => [i.path, i.code])).toEqual([["stageAdvance", "forbidden"], ...PATHS.map((path) => [path, "invalid_value"])]);
    await notStored();

    const joiners = { "Lov\u200cell": "LUV\u200dul", "soft\u00adhyphen": "SOFT-hy-fen" };
    expect((await human("collection", { body: { production: withPronunciations(joiners) } })).status).toBe(201);
    expect((await read("prod-script")).body.production.voice.defaultDirection.pronunciations).toEqual(joiners);
  });
});

describe("undo, redo and named versions need a confirmed generation", () => {
  beforeEach(async () => void (await create(hybridProduction())));
  const hx = id("prod-hybrid");

  it("refuses an unconfirmed or outdated command and applies a confirmed one", async () => {
    await human("changes", { ...hx, body: rename(9, "Edited") });
    expect((await human("undo", { ...hx, body: {} })).status).toBe(428);
    const g = await generation("prod-hybrid");
    const outdated = await human("undo", { ...hx, body: { expectedGeneration: g - 1 } });
    expect(outdated.body.error).toMatchObject({ code: "generation_mismatch", expectedGeneration: g - 1, actualGeneration: g });
    expect((await human("undo", { ...hx, body: { expectedGeneration: g } })).status).toBe(200);
    expect((await read("prod-hybrid")).body.production.name).toBe(hybridProduction().name);
    expect((await human("redo", { ...hx, body: { expectedGeneration: g + 1 } })).status).toBe(200);
    expect((await read("prod-hybrid")).body.production.name).toBe("Edited");
  });

  it("labels and restores versions, and never resolves a label from the object prototype", async () => {
    expect((await human("labels", { ...hx, body: { name: "v1-sent" } })).status).toBe(200);
    await human("changes", { ...hx, body: rename(9, "Later") });
    const g = await generation("prod-hybrid");
    expect((await human("restore", { params: { id: "prod-hybrid", name: "v1-sent" }, body: {} })).status).toBe(428);
    expect((await human("restore", { params: { id: "prod-hybrid", name: "v1-sent" }, body: { expectedGeneration: g } })).status).toBe(200);
    expect((await read("prod-hybrid")).body.production.name).toBe(hybridProduction().name);
    for (const name of ["constructor", "toString", "missing"]) {
      const res = await human("restore", { params: { id: "prod-hybrid", name }, body: { expectedGeneration: g + 1 } });
      expect([res.status, res.body.error.code], name).toEqual([422, "rejected"]);
    }
    expect((await read("prod-hybrid")).body.history.labels).toEqual([{ name: "v1-sent", revision: 9 }]);
  });

  it("keeps the auto- label prefix for automatic production (#280)", async () => {
    const res = await human("labels", { ...hx, body: { name: "auto-script-1" } });
    expect([res.status, res.body.error.code]).toEqual([400, "reserved_label"]);
    expect((await read("prod-hybrid")).body.history.labels).toEqual([]);
  });
});

describe("agent runs across a server restart", () => {
  beforeEach(async () => void (await create()));

  it("blocks other writers during a run and ends it only on a confirmed decision", async () => {
    const { token, runId } = (await human("runs", { ...id(), body: {} })).body;
    expect((await call("changes", { ...id(), token, body: rename(7, "By agent") })).status).toBe(200);
    expect((await human("changes", { ...id(), body: rename(8, "By person") })).body.error.code).toBe("run_in_progress");
    const decide = (body: object) => human("decision", { params: { id: "prod-footage", runId }, body });
    expect((await decide({ decision: "keep" })).status).toBe(428);
    expect((await decide({ decision: "resume", expectedGeneration: 3 })).body.error.code).toBe("run_not_interrupted");
    expect((await decide({ decision: "keep", expectedGeneration: 2 })).body.error.code).toBe("generation_mismatch");
    expect((await human("decision", { params: { id: "prod-footage", runId: "run-other" }, body: { decision: "keep", expectedGeneration: 3 } })).status).toBe(404);
    const kept = await decide({ decision: "keep", expectedGeneration: 3 });
    expect(kept.status, kept.text).toBe(200);
    expect((await read()).body.history.undo.at(-1)).toMatchObject({ runId });
    // The run's token ended with the run.
    expect((await call("changes", { ...id(), token, body: rename(8, "x") })).body.error.code).toBe("invalid_credential");
  });

  it("after a restart: the old token is dead, the run is interrupted, and only a person decides", async () => {
    const { token, runId } = (await human("runs", { ...id(), body: {} })).body;
    await call("changes", { ...id(), token, body: rename(7, "Half-finished agent edit") });
    await restart();

    expect((await call("changes", { ...id(), token, body: rename(8, "x") })).body.error.code).toBe("invalid_credential");
    const state = (await read()).body;
    expect(state).toMatchObject({ recoveryRequired: true, run: { runId, interrupted: true, ownerAlive: true } });
    expect(state.production.name).toBe("Half-finished agent edit");
    const blocked = await human("changes", { ...id(), body: rename(8, "Person") });
    expect([blocked.status, blocked.body.error.code]).toEqual([423, "recovery_required"]);

    const resumed = await human("decision", { params: { id: "prod-footage", runId }, body: { decision: "resume", expectedGeneration: state.generation } });
    expect(resumed.status, resumed.text).toBe(200);
    expect(resumed.body.token).toMatch(/^cbrun_/);
    expect((await call("changes", { ...id(), token: resumed.body.token, body: rename(8, "Resumed agent edit") })).status).toBe(200);

    const g = await generation();
    const discarded = await human("decision", { params: { id: "prod-footage", runId }, body: { decision: "discard", expectedGeneration: g } });
    expect(discarded.status, discarded.text).toBe(200);
    const after = (await read()).body;
    expect(after.production.name).toBe(footageProduction().name);
    expect(after.run).toBeNull();
  });
});

describe("damaged productions are reported and recovered only explicitly", () => {
  it("reports corruption without paths, refuses writes, and recovers on a confirmed request", async () => {
    await create();
    await human("changes", { ...id(), body: rename(7, "One") });
    const journal = path.join(workdir, "data", "video", "prod-footage", "journal");
    const newest = path.join(journal, (await readdir(journal)).sort().at(-1)!);
    await writeFile(newest, "{ torn");

    const res = await read();
    expect([res.status, res.body.error.code, res.body.error.generation]).toEqual([500, "production_corrupt", 2]);
    expect(res.text).not.toContain(workdir);
    expect((await human("changes", { ...id(), body: rename(8, "x") })).body.error.code).toBe("production_corrupt");
    const listed = (await human("collection")).body.productions;
    expect(listed).toEqual([expect.objectContaining({ productionId: "prod-footage", status: "corrupt" })]);
    expect(JSON.stringify(listed)).not.toContain(workdir);

    expect((await human("recover", { ...id(), body: { fromGeneration: 1 } })).status).toBe(428);
    expect((await human("recover", { ...id(), body: { fromGeneration: 1, expectedGeneration: 1 } })).body.error.code).toBe("generation_mismatch");
    const recovered = await human("recover", { ...id(), body: { fromGeneration: 1, expectedGeneration: 2 } });
    expect(recovered.status, recovered.text).toBe(200);
    expect((await read()).body.production.name).toBe(footageProduction().name);
    expect(await readFile(newest, "utf-8")).toBe("{ torn");
  });
});

describe("end to end for every workflow, across a restart", () => {
  for (const build of [footageProduction, scriptProduction, hybridProduction]) {
    it(`${build().workflow}: create, edit, label, undo, redo and restore survive a restart`, async () => {
      const doc = build();
      const p = id(doc.id);
      await create(doc);
      expect((await human("changes", { ...p, body: rename(doc.revision, "Draft two") })).status).toBe(200);
      expect((await human("labels", { ...p, body: { name: "draft-two" } })).status).toBe(200);
      expect((await human("changes", { ...p, body: rename(doc.revision + 1, "Draft three") })).status).toBe(200);
      await restart();
      let g = await generation(doc.id);
      expect((await human("undo", { ...p, body: { expectedGeneration: g } })).status).toBe(200);
      await restart();
      expect((await human("redo", { ...p, body: { expectedGeneration: g + 1 } })).status).toBe(200);
      await restart();
      g = await generation(doc.id);
      expect((await human("restore", { params: { id: doc.id, name: "draft-two" }, body: { expectedGeneration: g } })).status).toBe(200);
      await restart();
      const final = (await read(doc.id)).body;
      expect(final.production.name).toBe("Draft two");
      expect(final.history.undo.map((s: { label: string }) => s.label)).toEqual(["Rename to Draft two", "Rename to Draft three", "Restore draft-two"]);
      expect(final.history.labels).toEqual([{ name: "draft-two", revision: doc.revision + 1 }]);
    });
  }
});
