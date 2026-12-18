import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

// Automatic production narrates only narrator lines (#474, A4 of #398): a quoted line, one anchored to the words someone
// says in source footage or spoken by anyone but the narrator, is never sent to the narration engine, placed as a take,
// charged or sized at narrator pace. With the stand-in CLI and the stand-in engine: no network. ffprobe is stood in for
// on the PNG stills and WAV takes where FFmpeg is missing.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probeGenerated } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probeGenerated(file, actual.UnsupportedMedia) };
});

import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import type { Transcriber } from "@/lib/video/autopilot/narration-check";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { readTranscript } from "@/lib/video/narration/transcripts";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { RunRecord } from "@/lib/video/autopilot/types";
import type { BrandNarration } from "@/types/brand";
import type { Production } from "@/types/production";
import { AT, BRAND, NARRATED_PAGE, NARRATED_RESEARCH, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

const NARRATION: BrandNarration = { engine: "elevenlabs", voiceId: "voice-1" };

let ws: AutopilotWorkspace;
let service: ProductionService;
let engine: StandInNarrationEngine;
let heard: Transcriber;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  engine = new StandInNarrationEngine({ plan: "creator" });
  // Hears exactly the words the take's transcript names.
  heard = {
    ready: async () => ({ ok: true, identity: "stand-in-transcriber" }),
    transcribe: async (file) => (await readTranscript(ws.store.root, ID, path.basename(path.dirname(file))))!.words.map((w) => w.text).join(" "),
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: NARRATED_PAGE.host, ok: true, title: NARRATED_PAGE.title, text: NARRATED_PAGE.text, truncated: false }));

async function pass() {
  const l = ledger();
  let run: RunRecord | null = await l.readRun();
  if (!run) {
    run = l.newRun(5, AT, 100_000);
    run.pipeline = "narrated";
  }
  const deps: PassDeps = {
    service,
    ledger: l,
    runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: { ...BRAND, narration: NARRATION },
    signal: new AbortController().signal,
    now: () => new Date().toISOString(),
    log: () => undefined,
    pollMs: 10,
    checkRender: async () => [],
    search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [NARRATED_PAGE.url] }) }],
    retrieve,
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: heard },
  };
  return new Pass(deps, run, ID, "test").execute();
}

async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

async function personChange(ops: unknown[]) {
  const d = await doc();
  const result = await ws.store.apply(ID, { id: `cs-${Math.random().toString(36).slice(2)}`, baseRevision: d.revision, at: AT, by: "user", summary: "Edit", ops } as never);
  expect(result.status, JSON.stringify(result)).toBe("applied");
}

/** A target the stand-in voice's narration of the fixture's script meets, so the length warning (#402) holds nothing. */
const targetTheNarrationMeets = () => personChange([{ op: "updateBrief", patch: { targetDurationMs: { min: 20_000, max: 600_000 } } }]);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("a generated narrated run, after #474", () => {
  // Recorded from the code before #474 (524c503): every line automatic production writes is a narrator line with no
  // anchor, so what each scene's narration says, and every narrate step's fingerprint, stay as they were.
  const BEFORE = {
    narrate: [
      ["scene-1", "d61c44f2791ade31e215de96e2f87b8e79a15fba2ac8bf3290bf9a6c49f60365"],
      ["scene-2", "a0ea794a1f07e6df275f81b8d48fd1778cb632263d6e4ceb207fbd60543ba73d"],
      ["scene-3", "634952817e078eeced20329215741c369c9a6b5c21fb556fd82f6b3388ca0b46"],
      ["scene-4", "922c33a037a394f36b09ef5ecbbfa4a2a6bf9c46b786b039f23199b04eea8dae"],
    ],
    texts: [
      "8caa0e080b5524003bcc35fabdb8525e7b86fce8ce7ed0fd0aa3806ce9fcb2cd",
      "9d8f86a70d9549a3d631de0c0cf17175502bd4c73770cd9eed83d955a8cb43ce",
      "959f84decb02c79d4aa12d66dd1ec88d2d7b4b724aca6363abdd5efb0b769b37",
      "6b76a7aff38deeefdb7d4362a8ff1c6a8d10b6ec812dc4a5ee0d9b794b2cfb9b",
    ],
  };

  it("narrates the same text with the same fingerprints as before", { timeout: 60_000 }, async () => {
    await ws.create("Explain why morning light helps you sleep");
    await targetTheNarrationMeets();
    const { run } = await pass();
    expect(run.state).toBe("idle");
    const records = (await ledger().listSteps()).filter((r) => r.kind === "narrate").map((r) => [r.unit, r.fingerprint]).sort();
    const texts = engine.requests.map((r) => sha(r.text));
    expect(records).toEqual(BEFORE.narrate);
    expect(texts).toEqual(BEFORE.texts);
  });
});

