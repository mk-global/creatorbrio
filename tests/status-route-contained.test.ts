/**
 * What the status route tells a person when the contained Design Agent cannot
 * run because Claude Code is not installed (#246): two steps, both required.
 * Planning (the Visual Director) uses their own Claude Code sign-in, so they
 * still sign in once in a terminal, and the Design Agent uses a separate token
 * made from their Claude account, saved in its token file.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { AGENT_TOKEN_FILE_ENV } from "@/lib/agent-sign-in";

vi.mock("@/lib/claude-path", () => ({
  isClaudeAvailable: () => false,
  getClaudePath: () => "",
}));

const { GET: statusRoute } = await import("@/app/api/status/route");

afterEach(() => {
  delete process.env.CREATORBRIO_DESIGN_AGENT_PROFILE;
  delete process.env[AGENT_TOKEN_FILE_ENV];
});

describe("the app status without Claude Code, under the contained profile (#246)", () => {
  it("asks for both steps: signing in once in a terminal for planning, and the Design Agent's token file", async () => {
    process.env.CREATORBRIO_DESIGN_AGENT_PROFILE = "contained";
    const body = await (await statusRoute()).json();
    expect(body.claude).toEqual({ available: false });
    // No image-service token exists in the run's synthetic home, so a token in the person's own home is never read (#246).
    expect(body.imageGeneration).toEqual({ configured: false });
    expect(body.designAgent).toMatchObject({ profile: "contained", available: false, reason: "Claude Code was not found." });
    const { guidance } = body.designAgent as { guidance: string };
    // Step one: Claude Code installed and signed in, which planning uses.
    expect(guidance).toMatch(/Install Claude Code, sign in once in a terminal \(planning uses that sign-in\), then restart CreatorBrio/);
    // Step two: the Design Agent's separate token, made from the person's account, counted against their usage, its file checked and not its validity.
    expect(guidance).toMatch(/separate token made from your Claude account, which counts against its usage/);
    expect(guidance).toMatch(/checks the token file, not that the token is still valid/);
    expect(guidance).toMatch(/claude setup-token.*~\/\.creatorbrio\/design-agent-token.*chmod 600.*CREATORBRIO_DESIGN_AGENT_TOKEN_FILE/);
    expect(guidance).not.toMatch(/does not use your own Claude Code sign-in/);
  });

  it("names a configured token file by its setting, not its path", async () => {
    process.env.CREATORBRIO_DESIGN_AGENT_PROFILE = "contained";
    process.env[AGENT_TOKEN_FILE_ENV] = "/srv/synthetic-secrets/design-agent-token";
    const body = await (await statusRoute()).json();
    expect(body.designAgent.guidance).toMatch(/the file CREATORBRIO_DESIGN_AGENT_TOKEN_FILE names/);
    expect(JSON.stringify(body)).not.toContain("synthetic-secrets");
  });

  it("is unchanged for the legacy profile", async () => {
    const body = await (await statusRoute()).json();
    expect(body.designAgent).toEqual({ profile: "legacy", legacyRefusedForProviderCredentials: false });
  });

  it("says the legacy profile is refused while a provider key is configured, with a boolean only, and not under the contained profile (#347)", async () => {
    process.env.ELEVENLABS_API_KEY = "sk_test_status_key_0123456789";
    try {
      const legacy = await (await statusRoute()).text();
      expect(JSON.parse(legacy).designAgent).toEqual({ profile: "legacy", legacyRefusedForProviderCredentials: true });
      expect(legacy).not.toContain("sk_test_status_key");
      expect(legacy).not.toContain("ELEVENLABS_API_KEY");
      process.env.CREATORBRIO_DESIGN_AGENT_PROFILE = "contained";
      expect((await (await statusRoute()).json()).designAgent).not.toHaveProperty("legacyRefusedForProviderCredentials");
    } finally {
      delete process.env.ELEVENLABS_API_KEY;
    }
  });

  it("says which narration engines are set up, never the key or the address (#347)", async () => {
    process.env.ELEVENLABS_API_KEY = "sk_test_status_key_0123456789";
    process.env.CREATORBRIO_LOCAL_NARRATION_URL = "http://127.0.0.1:8880";
    const model = process.env.CREATORBRIO_WHISPER_MODEL;
    delete process.env.CREATORBRIO_WHISPER_MODEL;
    try {
      // An address alone does not set up the local engine (#349): whisper.cpp, its model and FFmpeg must be here to time its words.
      const text = await (await statusRoute()).text();
      const engines = JSON.parse(text).narration.engines;
      expect(engines).toEqual({ elevenlabs: { configured: true }, local: { configured: false, reason: expect.stringMatching(/; the local engine needs whisper\.cpp, its model and FFmpeg to time its words$/) } });
      expect(text).not.toContain("sk_test_status_key");
      expect(text).not.toContain("8880");
      expect(text).not.toContain("127.0.0.1");
    } finally {
      delete process.env.ELEVENLABS_API_KEY;
      delete process.env.CREATORBRIO_LOCAL_NARRATION_URL;
      if (model !== undefined) process.env.CREATORBRIO_WHISPER_MODEL = model;
    }
  });

  it("says the local engine is set up when its address and its alignment are, and names no path (#349)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-status-local-"));
    const names = ["CREATORBRIO_LOCAL_NARRATION_URL", "CREATORBRIO_WHISPER_CLI", "CREATORBRIO_FFMPEG", "CREATORBRIO_WHISPER_MODEL"] as const;
    const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    let speech: Server | null = null;
    try {
      // Stand-ins that pass the tools' version probe, and a model file.
      for (const tool of ["whisper-cli", "ffmpeg"]) {
        await writeFile(path.join(dir, tool), "#!/bin/sh\nexit 0\n");
        await chmod(path.join(dir, tool), 0o755);
      }
      await writeFile(path.join(dir, "ggml-model.bin"), "model");
      // A stand-in speech server on a free loopback port, never one running on this computer: it lists one voice (#502).
      speech = createServer((req, res) => {
        res.writeHead(req.url === "/v1/audio/voices" ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify({ voices: ["af_heart"] }));
      });
      await new Promise<void>((resolve) => speech!.listen(0, "127.0.0.1", resolve));
      const port = String((speech.address() as AddressInfo).port);
      Object.assign(process.env, {
        CREATORBRIO_LOCAL_NARRATION_URL: `http://127.0.0.1:${port}/v1`,
        CREATORBRIO_WHISPER_CLI: path.join(dir, "whisper-cli"),
        CREATORBRIO_FFMPEG: path.join(dir, "ffmpeg"),
        CREATORBRIO_WHISPER_MODEL: path.join(dir, "ggml-model.bin"),
      });
      vi.resetModules();
      const { GET } = await import("@/app/api/status/route");
      const text = await (await GET()).text();
      expect(JSON.parse(text).narration.engines.local).toEqual({ configured: true, voices: ["af_heart"] });
      expect(text).not.toContain(dir);
      expect(text).not.toContain(port);
    } finally {
      if (speech) await new Promise<void>((resolve) => speech!.close(() => resolve()));
      for (const n of names) {
        if (before[n] === undefined) delete process.env[n];
        else process.env[n] = before[n];
      }
      vi.resetModules();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
