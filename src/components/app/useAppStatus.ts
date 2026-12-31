"use client";

import { useEffect, useState } from "react";

export type DesignAgentStatus =
  | { profile: "invalid" }
  /** `legacyRefusedForProviderCredentials`: a provider key is configured, so designs are refused until the contained profile is used or the key is removed (#347). */
  | { profile: "legacy"; legacyRefusedForProviderCredentials: boolean }
  | { profile: "contained"; available: true; cliVersion: string; versionWarning: string | null; qualifiedCliVersion: string }
  | { profile: "contained"; available: false; reason: string; guidance: string };

export interface AppStatus {
  /** True when Node.js was replaced under the running server, which must be restarted (#309). */
  server?: { restartRequired: boolean };
  claude: { available: boolean };
  imageGeneration: { configured: boolean };
  designAgent?: DesignAgentStatus;
  /**
   * Topic research: whether a Brave Search key is set (#252), and which web
   * search research tries first (#256): Brave or Claude's own web search, or
   * null when Claude Code is not found, because research cannot run without it.
   */
  research?: { search: { configured: boolean; provider?: "brave" | "claude" | null } };
  /** Whether a Gemini key is set, with which public videos can be studied for motion graphics (#530). */
  webVideos?: { configured: boolean };
  /** Whether a YouTube key is set, with which a channel's whole list of videos can be read (#609). */
  channelLists?: { configured: boolean };
  /** Which narration engines are set up here (#347): never a key or an address. */
  /** `local.voices`: what the local speech server offers, when it is set up and lists them (#502). */
  narration?: { engines: { elevenlabs: { configured: boolean }; local: { configured: boolean; voices?: string[] | null } } };
}

/** What `/api/status` says about this computer, or null until it answers (#175). */
export function useAppStatus(): AppStatus | null {
  const [status, setStatus] = useState<AppStatus | null>(null);
  useEffect(() => {
    let current = true;
    fetch("/api/status")
      .then((r) => (r.ok ? (r.json() as Promise<AppStatus>) : null))
      .then((s) => current && s && setStatus(s))
      .catch(() => {
        // Unknown is shown as nothing, never as "not found".
      });
    return () => {
      current = false;
    };
  }, []);
  return status;
}
