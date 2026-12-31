import type { BrandPlaybook } from "./playbook";
import type { NarrationEngineName, NarrationTone } from "./production";

export interface BrandColors {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
}

export interface BrandFonts {
  heading: string;
  body: string;
}

export interface CustomFont {
  name: string;
  path: string;
}

/**
 * The brand's default narration voice (#342, under #274): the voice of a video
 * automatic production makes for the brand is a snapshot of it, taken when the
 * production is created (#347), so changing it never changes an existing video. Secrets never live here; the engine's key stays
 * in the server's environment.
 */
export interface BrandNarration {
  /** One of the production's narration engines, so the default can become a production's voice. */
  engine: NarrationEngineName;
  /** The engine's own voice identifier. */
  voiceId: string;
  /** What the creator calls the voice (#512); shown, never sent to an engine. */
  voiceName?: string;
  model?: string;
  /** Word to respelling or phonemes, applied wherever the word is narrated. */
  pronunciations?: Record<string, string>;
  /**
   * How the brand's videos are delivered by default (#347): the voice-wide
   * parts of a production's narration direction, held to the production's own
   * rule. Pauses and emphasis name words of one line, so they are never here.
   */
  direction?: BrandNarrationDirection;
}

export interface BrandNarrationDirection {
  /** 0.8 to 1.25; absent means 1. */
  rate?: number;
  energy?: "calm" | "neutral" | "energetic";
  /** The tone a section opens in when its script gives none (#510); applied by Eleven v4 only. */
  tone?: NarrationTone;
  /** Semitones, -12 to 12. */
  pitchShift?: number;
}

/** A pattern of the Thumbnail Library, by its id there and its name. */
export interface BrandPattern {
  id: string;
  name: string;
}

/** What the brand wants of its thumbnails (#609), beside its colours, fonts and style words. */
export interface BrandThumbnails {
  /** What makes a thumbnail recognisably this channel's, in the person's words. */
  direction?: string;
  prefer?: BrandPattern[];
  avoid?: BrandPattern[];
  /** What the person decided while making thumbnails and chose to keep for the next ones (#614). */
  kept?: string[];
  /** Concepts are prepared by themselves when a video of the brand is finished (#614); absent, only when asked for. */
  automatic?: true;
}

export interface BrandConfig {
  name: string;
  colors: BrandColors;
  fonts: BrandFonts;
  customFonts: CustomFont[];
  logoPath: string | null;
  styleKeywords: string[];
  narration?: BrandNarration;
  /** How the channel's videos tell their stories (#512), copied into each video when it is made. */
  playbook?: BrandPlaybook;
  thumbnails?: BrandThumbnails;
  createdAt: string;
  updatedAt: string;
}

/** A stored brand: its configuration plus a stable id that never changes. */
export interface Brand extends BrandConfig {
  id: string;
}

export interface BrandsData {
  /** The brand that carousels and templates without a `brandId` belong to. */
  defaultBrandId: string;
  brands: Brand[];
}

export const DEFAULT_BRAND: BrandConfig = {
  name: "",
  colors: {
    primary: "#1a1a2e",
    secondary: "#16213e",
    accent: "#e94560",
    background: "#ffffff",
    surface: "#f5f5f5",
  },
  fonts: {
    heading: "Inter",
    body: "Inter",
  },
  customFonts: [],
  logoPath: null,
  styleKeywords: [],
  createdAt: "",
  updatedAt: "",
};
