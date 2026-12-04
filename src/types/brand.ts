import type { NarrationEngineName } from "./production";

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
 * The brand's default narration voice (#342, under #274): a new video's voice
 * is a snapshot of it, taken when the production starts, so changing it never
 * changes an existing video. Secrets never live here; the engine's key stays
 * in the server's environment.
 */
export interface BrandNarration {
  /** One of the production's narration engines, so the default can become a production's voice. */
  engine: NarrationEngineName;
  /** The engine's own voice identifier. */
  voiceId: string;
  model?: string;
  /** Word to respelling or phonemes, applied wherever the word is narrated. */
  pronunciations?: Record<string, string>;
}

export interface BrandConfig {
  name: string;
  colors: BrandColors;
  fonts: BrandFonts;
  customFonts: CustomFont[];
  logoPath: string | null;
  styleKeywords: string[];
  narration?: BrandNarration;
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
