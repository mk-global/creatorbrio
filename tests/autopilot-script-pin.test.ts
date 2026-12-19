import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// A run without a source collection writes exactly the script it wrote before the source script (#477): the script step's
// inputs and fingerprint, the story director's instructions and schema, and what it reads are pinned. The values were
// recorded from main (decea78) before #477 changed anything, so a production whose script failed or was never written is
// never charged for it again under new inputs. The model is the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { Pass } from "@/lib/video/autopilot/pass";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { Ledger } from "@/lib/video/autopilot/ledger";
import type { SourceOutcome } from "@/lib/source-retrieval";
import { AT, BRAND, NARRATED_PAGE as PAGE, NARRATED_RESEARCH, SCRIPT, PRODUCTION_ID as ID, autopilotWorkspace, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";

let ws: AutopilotWorkspace;

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  await writeFile(path.join(ws.fakeDir, "output-researcher.json"), JSON.stringify(NARRATED_RESEARCH));
  await writeFile(path.join(ws.fakeDir, "output-director.json"), JSON.stringify(SCRIPT));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** The stand-in CLI behind a runtime that keeps what the story director is sent: its instructions, schema and input. */
function recordingRuntime(calls: ModelCall[]): ModelRuntime {
  const real = new ModelRuntime(DEFAULT_ROUTES);
  return Object.assign(Object.create(null), {
    route: real.route.bind(real),
    call: (call: ModelCall) => {
      if (call.role === "director.script") calls.push(call);
      return real.call(call);
    },
  }) as ModelRuntime;
}
const retrieve = async (urls: string[]): Promise<SourceOutcome[]> => urls.map((url) => ({ url, host: PAGE.host, ok: true, title: PAGE.title, text: PAGE.text, truncated: false }));

// Recorded from main at decea78, before #477.
const BEFORE = {
  fingerprint: "d87a5db40daa951d58c6783adff789f86eb974419c716a5f9ce9fc660f60a77c",
  inputs: "c6816ff0752ab39650e70d48cac6b760c598e7ed5ef9ef8c4e7ba21eaf0045bb",
  instructions: "d2839f49356dd9c7e6a3e0c39e4b6d4036676745deff4e1c6f423f26d79acc65",
  schema: "754d6e75d5c1122628e9c08a9b5d5c2f45e5973136a410aae4fabb8cbf7cdbde",
  input: "9234005e5810f890cc29280c8599799f3cc3769966d1bdb6dc0b1f8ce5c967a7",
  stdin: "9234005e5810f890cc29280c8599799f3cc3769966d1bdb6dc0b1f8ce5c967a7",
};

describe("the script of a run without a source collection (#477)", () => {
  it("has the inputs, fingerprint, instructions, schema and director input it had before the source script", { timeout: 120_000 }, async () => {
    await ws.create("Explain three habits for better sleep");
    const calls: ModelCall[] = [];
    const ledger = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
    const run = ledger.newRun(5, AT);
    run.pipeline = "narrated";
    const deps = {
      service: new ProductionService(ws.store, ws.media, ws.renders),
      ledger,
      runtime: recordingRuntime(calls),
      brand: BRAND,
      signal: new AbortController().signal,
      now: () => new Date().toISOString(),
      log: () => undefined,
      pollMs: 10,
      checkRender: async () => [],
      search: () => [{ name: "brave" as const, search: async () => ({ ok: true as const, urls: [PAGE.url] }) }],
      retrieve,
    };
    await new Pass(deps, run, ID, "test").execute();
    const record = (await ledger.listSteps()).find((r) => r.kind === "script")!;
    expect(record.status).toBe("succeeded");
    const actual = {
      fingerprint: record.fingerprint,
      inputs: sha(JSON.stringify(Object.entries(record.inputs).sort(([a], [b]) => a.localeCompare(b)))),
      instructions: sha(calls[0].systemPrompt),
      schema: sha(JSON.stringify(calls[0].schema)),
      input: sha(calls[0].input),
      stdin: sha(await readFile(path.join(ws.fakeDir, "stdin-director"), "utf8")),
    };
    expect(calls).toHaveLength(1);
    expect(actual).toEqual(BEFORE);
  });
});
