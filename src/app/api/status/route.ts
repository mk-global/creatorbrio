import { NextResponse } from "next/server";
import { isClaudeAvailable } from "@/lib/claude-path";
import { capabilityStatus, isAvailable } from "@/lib/creative-capabilities";
import { getClaudePath } from "@/lib/claude-path";
import { CONTAINED_PROFILE, designAgentProfileName } from "@/lib/design-agent-profile";
import { containedAvailability } from "@/lib/design-agent-availability";
import { agentTokenFile, tokenGuidance } from "@/lib/agent-sign-in";
import { configuredSearchProviders } from "@/lib/research/providers";
import { braveKeyConfigured } from "@/lib/research/search";
import { serverRestartRequired } from "@/lib/server-runtime";
import { providerCredentialsConfigured } from "@/lib/provider-credentials";
import { watchConfigured } from "@/lib/video/motion/gemini";
import { youtubeKey } from "@/lib/video/thumbnails/youtube";
import { localVoiceList, narrationInstallation } from "@/lib/video/narration/config";

/**
 * What Settings and Home tell a person about this computer (#175): whether
 * Claude Code can be found, and whether image generation is set up. Read-only,
 * with one network call only, to the local speech server on this computer for
 * its voices (bounded to two seconds and kept for a minute, #502), and nothing
 * in it is a path, a URL or a secret. Image
 * generation is read through the capability registry, the same answer the
 * planner gets, so no API module reaches the image client (#35). Whether the
 * image service is running is only known when a design asks it for an image,
 * so it is not claimed here.
 *
 * `designAgent` says which Design Agent profile runs (#227): for the contained
 * profile, whether it can run here, the CLI version and any version warning.
 *
 * `research.search` says whether a Brave Search key is set (#252), never the
 * key or anything derived from it, and which web search research tries first
 * (#256): "brave" or "claude" (Claude's own web search, the default). It is
 * null whenever Claude Code is not found, key or no key, because a research
 * run needs Claude Code for its synthesis and cannot start without it. Whether
 * Claude's web search works on the person's connection is only known when
 * research tries it, so it is not claimed here.
 *
 * `designAgent.legacyRefusedForProviderCredentials` is true when the legacy
 * profile runs and a provider key is configured in the environment or an
 * environment file, so designs are refused (#347). Only the boolean is sent:
 * no setting name, no file name and never a value.
 *
 * `server.restartRequired` is true when the Node.js binary this server runs
 * from was removed, for example by a Homebrew upgrade (#309): the server must
 * be restarted before routes it has not built yet can answer. Only the
 * boolean is sent, never the path or the version.
 *
 * `webVideos.configured` says whether a Gemini key is set (#530), with which
 * public videos can be studied for motion graphics; never the key.
 *
 * `channelLists.configured` says whether a YouTube key is set (#609), with
 * which the Thumbnail Library reads a channel's whole list of videos.
 *
 * `narration.engines` says which narration engines are set up (#347):
 * ElevenLabs when its key is set, the local engine when its loopback address
 * is valid and whisper.cpp, its model and FFmpeg are here to time its words
 * (#349); never the key, the address or anything derived from them. When the
 * local engine is not set up, `reason` says what is missing, naming settings
 * and tools, never a value or a path. When it is set up, `voices` lists the
 * voices its speech server offers, or is null when it offers none (#502).
 */
export async function GET() {
  // Started first, so reading the local voices runs beside the other checks and adds at most its own bound (#502).
  const narration = narrationEngines();
  const capabilities = await capabilityStatus({ referenceCount: 0, intactAssetCount: 0 });
  const claudeAvailable = isClaudeAvailable();
  return NextResponse.json({
    server: { restartRequired: serverRestartRequired() },
    claude: { available: claudeAvailable },
    imageGeneration: { configured: isAvailable(capabilities, "image-generation") },
    designAgent: await designAgentStatus(),
    research: {
      search: {
        configured: braveKeyConfigured(),
        provider: claudeAvailable ? (configuredSearchProviders({ claudeAvailable })[0]?.name ?? null) : null,
      },
    },
    webVideos: { configured: watchConfigured() },
    channelLists: { configured: youtubeKey() !== null },
    narration: { engines: await narration },
  });
}

async function narrationEngines() {
  const installation = narrationInstallation();
  if (!installation.local.configured) return installation;
  return { ...installation, local: { ...installation.local, voices: await localVoiceList(process.env, installation) } };
}

async function designAgentStatus() {
  const profile = designAgentProfileName();
  if (!profile.ok) return { profile: "invalid" as const };
  // Read now, never remembered from the server's start: a key added to an environment file changes the answer.
  if (profile.name === "legacy") return { profile: "legacy" as const, legacyRefusedForProviderCredentials: providerCredentialsConfigured().configured };
  if (!isClaudeAvailable()) {
    // Two sign-ins are needed (#246): planning (the Visual Director) uses the person's own Claude Code sign-in, so signing in once in a
    // terminal is still required, and the Design Agent uses a token of its own, made from the person's Claude account.
    const located = agentTokenFile();
    return {
      profile: "contained" as const,
      available: false,
      reason: "Claude Code was not found.",
      guidance:
        "Install Claude Code, sign in once in a terminal (planning uses that sign-in), then restart CreatorBrio. " +
        "The Design Agent also signs in with a separate token made from your Claude account, which counts against its usage; CreatorBrio checks the token file, not that the token is still valid. " +
        tokenGuidance(located.ok ? located.configured : true),
    };
  }
  const availability = await containedAvailability(getClaudePath());
  return { profile: "contained" as const, qualifiedCliVersion: CONTAINED_PROFILE.qualifiedCliVersion, ...availability };
}
