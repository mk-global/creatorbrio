/**
 * Export profiles (#144): what a deliverable must be, independent of the
 * production being rendered. The compiler refuses a production the profile
 * cannot carry; the executor encodes with these settings; the verifier checks
 * the file against them.
 */
import type { FrameRate, OutputFormat } from "@/types/production";

export interface ExportProfile {
  id: "instagram" | "youtube";
  /** Bumped whenever an encoding setting changes, and recorded in the manifest. */
  version: number;
  label: string;
  /** Canvas sizes this profile accepts, as `${width}x${height}`. */
  canvases: readonly string[];
  frameRates: readonly FrameRate[];
  video: {
    codec: "h264";
    encoder: "libx264";
    /** ffprobe's `profile` value the output must have. */
    profile: "High";
    pixelFormat: "yuv420p";
    /** `veryfast` only for a draft (`draft.ts`), which is never an export. */
    preset: "medium" | "veryfast";
    crf: number;
    /** VBV cap so a busy scene cannot exceed what the platform re-encodes well. */
    maxrateKbps: number;
    bufsizeKbps: number;
    /** Keyframe interval in seconds; the GOP is this times the frame rate. */
    keyframeSeconds: number;
    /** Encoder threads are fixed, so the encode does not follow the number of processors. Two renders of one revision are still the same bytes only while the bitrate cap is not reached. */
    threads: number;
    /** BT.709 limited range, written as frame tags and stream tags. */
    color: { primaries: "bt709"; transfer: "bt709"; matrix: "bt709"; range: "tv" };
  };
  audio: {
    codec: "aac";
    /** ffprobe's `profile` value for AAC-LC. */
    profile: "LC";
    sampleRate: 48000;
    channels: 2;
    bitrateKbps: number;
  };
  loudness: {
    /** True-peak ceiling in dBTP. The integrated target is the production's `masterLufs`. */
    truePeakDb: number;
    /** How far the measured integrated loudness may be from the target, in LU. */
    toleranceLu: number;
    /** Below this integrated loudness the mix is treated as silence and not normalised. */
    silenceLufs: number;
  };
  container: { format: "mp4"; faststart: true };
}

export const INSTAGRAM_PROFILE: ExportProfile = {
  id: "instagram",
  version: 1,
  label: "Instagram (Reels and feed video)",
  canvases: ["1080x1920", "1080x1350", "1080x1080"],
  frameRates: [24, 25, 30, 60],
  video: {
    codec: "h264",
    encoder: "libx264",
    profile: "High",
    pixelFormat: "yuv420p",
    preset: "medium",
    crf: 18,
    maxrateKbps: 20_000,
    bufsizeKbps: 40_000,
    keyframeSeconds: 2,
    threads: 4,
    color: { primaries: "bt709", transfer: "bt709", matrix: "bt709", range: "tv" },
  },
  audio: { codec: "aac", profile: "LC", sampleRate: 48000, channels: 2, bitrateKbps: 192 },
  loudness: { truePeakDb: -1, toleranceLu: 1, silenceLufs: -70 },
  container: { format: "mp4", faststart: true },
};

/**
 * YouTube 16:9 (#282, under #278): 1920x1080 with Instagram's encoding, which
 * is within what YouTube recommends for 1080p uploads (H.264 High, BT.709,
 * AAC-LC 48 kHz, faststart). Its own id and version, so a change to one
 * platform's settings never silently changes the other's deliverables.
 */
export const YOUTUBE_PROFILE: ExportProfile = {
  ...structuredClone(INSTAGRAM_PROFILE),
  id: "youtube",
  version: 1,
  label: "YouTube (16:9 video)",
  canvases: ["1920x1080"],
};

export const EXPORT_PROFILES = { instagram: INSTAGRAM_PROFILE, youtube: YOUTUBE_PROFILE } as const;
export type ExportProfileId = keyof typeof EXPORT_PROFILES;

/**
 * The profile a production's canvas is exported with: the first that takes
 * it, else Instagram, whose compiler check then reports the mismatch.
 */
export function profileFor(format: Pick<OutputFormat, "width" | "height">): ExportProfile {
  const canvas = `${format.width}x${format.height}`;
  return Object.values(EXPORT_PROFILES).find((p) => p.canvases.includes(canvas)) ?? INSTAGRAM_PROFILE;
}
