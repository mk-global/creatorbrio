import { describe, it, expect, expectTypeOf, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DataFileCorruptError } from "@/lib/data";
import {
  listBrands,
  createBrand,
  getBrand,
  getBrandById,
  updateBrand,
  resolveBrandForCarousel,
} from "@/lib/brand";
import { createCarousel, duplicateCarousel, getCarousel, listCarousels, addSlide } from "@/lib/carousels";
import { saveAsTemplate, listTemplates } from "@/lib/templates";
import { buildSystemPrompt, type PromptCarousel } from "@/lib/chat-system-prompt";
import { resolveReferenceImages } from "@/lib/reference-images";
import { GET as getBrandsRoute, POST as postBrandsRoute } from "@/app/api/brands/route";
import { GET as getBrandRoute, PUT as putBrandRoute } from "@/app/api/brands/[id]/route";
import { POST as keepLessonRoute } from "@/app/api/brands/[id]/lessons/route";
import { DELETE as removeLessonRoute } from "@/app/api/brands/[id]/lessons/[lessonId]/route";
import { GET as listCarouselsRoute, POST as postCarouselRoute } from "@/app/api/carousels/route";
import { PUT as putCarouselRoute } from "@/app/api/carousels/[id]/route";
import { GET as listTemplatesRoute, POST as saveTemplateRoute } from "@/app/api/templates/route";
import { POST as useTemplateRoute } from "@/app/api/templates/[id]/use/route";
import { narrationFromForm, voiceFormOf } from "@/lib/brand-voice";
import { narrationInstallation, resolveVoice, voiceSnapshot } from "@/lib/video/narration/config";
import type { BrandConfig, BrandNarration } from "@/types/brand";
import { NARRATION_ENGINES, type NarrationEngineName } from "@/types/production";
import type { Carousel, CarouselsData } from "@/types/carousel";
import type { TemplatesData } from "@/types/template";

// Every test runs against a throwaway data directory seeded with a synthetic
// installation from before brands existed. Nothing here touches the real ./data.
let workdir: string;
let originalCwd: string;

const dataFile = (name: string) => path.join(workdir, "data", name);

const LEGACY_BRAND: BrandConfig = {
  name: "Studio Aurora",
  colors: {
    primary: "#2b1d3a",
    secondary: "#5c3d7a",
    accent: "#f2a65a",
    background: "#fffaf3",
    surface: "#f4ece1",
  },
  fonts: { heading: "Playfair Display", body: "Inter" },
  customFonts: [],
  logoPath: "/uploads/aurora-logo.png",
  styleKeywords: ["elegant", "warm"],
  createdAt: "2026-10-27T10:09:27.957Z",
  updatedAt: "2026-10-28T11:46:48.384Z",
};

const legacyCarousel = (id: string, name: string): Carousel => ({
  id,
  name,
  aspectRatio: "4:5",
  slides: [{ id: `${id}-s1`, html: "<div>legacy</div>", previousVersions: [], order: 0, notes: "hook" }],
  referenceImages: [],
  chatSessionId: null,
  isTemplate: false,
  tags: [],
  createdAt: "2026-10-27T11:00:00.000Z",
  updatedAt: "2026-10-27T11:00:00.000Z",
});

const LEGACY_CAROUSELS: CarouselsData = {
  carousels: [legacyCarousel("legacy-1", "Launch week"), legacyCarousel("legacy-2", "Behind the scenes")],
};

const LEGACY_TEMPLATES: TemplatesData = {
  templates: [
    {
      id: "legacy-template",
      name: "Quote card",
      description: "Template from Launch week",
      aspectRatio: "4:5",
      slides: [{ id: "t1", html: "<div>quote</div>", order: 0, notes: "" }],
      tags: [],
      createdAt: "2026-10-27T12:00:00.000Z",
    },
  ],
};

async function seedLegacyInstallation(): Promise<void> {
  // Written the way the data layer writes files, so byte comparisons are fair.
  await writeFile(dataFile("brand.json"), JSON.stringify(LEGACY_BRAND, null, 2));
  await writeFile(dataFile("carousels.json"), JSON.stringify(LEGACY_CAROUSELS, null, 2));
  await writeFile(dataFile("templates.json"), JSON.stringify(LEGACY_TEMPLATES, null, 2));
}

const legacyBytes = async () =>
  Promise.all(["brand.json", "carousels.json", "templates.json"].map((f) => readFile(dataFile(f))));

beforeEach(async () => {
  originalCwd = process.cwd();
  workdir = await mkdtemp(path.join(tmpdir(), "creatorbrio-brands-"));
  await mkdir(path.join(workdir, "data"), { recursive: true });
  process.chdir(workdir);
  await seedLegacyInstallation();
});

afterEach(async () => {
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});

const json = (url: string, method: string, body?: unknown) =>
  new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

describe("migration from brand.json", () => {
  it("creates one default brand equal to brand.json and leaves every legacy file byte-identical", async () => {
    const before = await legacyBytes();

    const { brands, defaultBrandId } = await listBrands();
    // Reading carousels, templates and resolving brands must not rewrite them either.
    await listCarousels(defaultBrandId);
    await listTemplates(defaultBrandId);
    await resolveBrandForCarousel(LEGACY_CAROUSELS.carousels[0]);

    expect(brands).toHaveLength(1);
    const { id, ...config } = brands[0];
    expect(id).toBe(defaultBrandId);
    expect(config).toEqual(LEGACY_BRAND);
    expect(await legacyBytes()).toEqual(before);
  });

  it("is idempotent: later reads keep the same id and do not rewrite brands.json", async () => {
    const first = await listBrands();
    const written = await readFile(dataFile("brands.json"));

    const second = await listBrands();
    await getBrand();

    expect(second.defaultBrandId).toBe(first.defaultBrandId);
    expect(second.brands).toHaveLength(1);
    expect(await readFile(dataFile("brands.json"))).toEqual(written);
  });

  it("creates exactly one record when first accessed concurrently", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => listBrands()));

    const ids = new Set(results.map((r) => r.defaultBrandId));
    expect(ids.size).toBe(1);
    const stored = JSON.parse(await readFile(dataFile("brands.json"), "utf-8"));
    expect(stored.brands).toHaveLength(1);
    expect(stored.defaultBrandId).toBe([...ids][0]);
  });

  it("reports a corrupt brand.json, leaves it untouched and does not create brands.json", async () => {
    await writeFile(dataFile("brand.json"), '{"name": "Studio Aur');
    const damaged = await readFile(dataFile("brand.json"));

    await expect(listBrands()).rejects.toBeInstanceOf(DataFileCorruptError);
    expect(existsSync(dataFile("brands.json"))).toBe(false);
    expect(await readFile(dataFile("brand.json"))).toEqual(damaged);
  });

  it("gives the default brand the same id if brands.json is lost and recreated", async () => {
    const { defaultBrandId } = await listBrands();
    const stamped = await createCarousel("Made after the upgrade", "4:5");
    const template = await saveAsTemplate(stamped);

    // What the corrupt-file message invites: move brands.json aside and retry.
    await rm(dataFile("brands.json"));
    const recreated = await listBrands();

    expect(recreated.defaultBrandId).toBe(defaultBrandId);
    expect((await resolveBrandForCarousel(stamped)).name).toBe("Studio Aurora");
    expect((await listCarousels(recreated.defaultBrandId)).map((c) => c.id)).toContain(stamped.id);
    expect((await listTemplates(recreated.defaultBrandId)).map((t) => t.id)).toContain(template.id);
  });

  it("starts a fresh installation with one unconfigured default brand", async () => {
    await rm(dataFile("brand.json"));

    const brand = await getBrand();

    expect(brand.name).toBe("");
    expect(existsSync(dataFile("brand.json"))).toBe(false);
  });

  it("sends brand edits to brands.json and never back to brand.json", async () => {
    const before = await readFile(dataFile("brand.json"));

    await updateBrand({ name: "Studio Aurora Renamed" });

    expect((await getBrand()).name).toBe("Studio Aurora Renamed");
    expect(await readFile(dataFile("brand.json"))).toEqual(before);
  });
});

/** The carousel as the chat route gives it to the prompt: references resolved. */
async function forPrompt(carousel: Carousel): Promise<PromptCarousel> {
  return { ...carousel, referenceImages: await resolveReferenceImages(carousel) };
}

describe("legacy prompt behaviour", () => {
  const baseUrl = "http://localhost:3000";

  it("gives a carousel without brandId a prompt byte-identical to the one built from brand.json", async () => {
    const carousel = LEGACY_CAROUSELS.carousels[0];
    const before = buildSystemPrompt({ baseUrl, brand: LEGACY_BRAND, carousel: await forPrompt(carousel) });

    const after = buildSystemPrompt({
      baseUrl,
      brand: await resolveBrandForCarousel(carousel),
      carousel: await forPrompt(carousel),
    });

    expect(after).toBe(before);
  });

  it("gives a chat without a carousel the default brand's prompt", async () => {
    const before = buildSystemPrompt({ baseUrl, brand: LEGACY_BRAND });

    expect(buildSystemPrompt({ baseUrl, brand: await resolveBrandForCarousel(null) })).toBe(before);
  });

  it("keeps the design agent's prompt text unchanged (golden snapshot)", async () => {
    // Pins the creative engine's prompt for fixed inputs. A change here is a
    // change to the engine and needs its own decision, not a snapshot update.
    const carousel = await forPrompt(LEGACY_CAROUSELS.carousels[0]);
    expect(buildSystemPrompt({ baseUrl, brand: LEGACY_BRAND, carousel })).toMatchSnapshot();
  });
});

describe("brand isolation", () => {
  async function secondBrand() {
    return createBrand({ name: "Northwind Labs", colors: { ...LEGACY_BRAND.colors, primary: "#0b3d91" } });
  }

  it("generates a second brand's carousel with that brand and not the default one", async () => {
    const north = await secondBrand();
    const carousel = await createCarousel("North launch", "4:5", north.id);

    const brand = await resolveBrandForCarousel(carousel);
    const prompt = buildSystemPrompt({ baseUrl: "http://localhost:3000", brand, carousel: await forPrompt(carousel) });

    expect(brand.id).toBe(north.id);
    expect(prompt).toContain("Name: Northwind Labs");
    expect(prompt).toContain("#0b3d91");
    expect(prompt).not.toContain("Studio Aurora");
  });

  it("stamps the default brand on a carousel created without one", async () => {
    const { defaultBrandId } = await listBrands();
    const carousel = await createCarousel("Plain", "1:1");
    expect(carousel.brandId).toBe(defaultBrandId);
  });

  it("lists each brand's carousels only, with legacy carousels under the default brand", async () => {
    const { defaultBrandId } = await listBrands();
    const north = await secondBrand();
    const northCarousel = await createCarousel("North launch", "4:5", north.id);
    const auroraCarousel = await createCarousel("Aurora new", "4:5");

    const aurora = (await listCarousels(defaultBrandId)).map((c) => c.id);
    const northIds = (await listCarousels(north.id)).map((c) => c.id);

    expect(aurora.sort()).toEqual(["legacy-1", "legacy-2", auroraCarousel.id].sort());
    expect(northIds).toEqual([northCarousel.id]);
    expect(await listCarousels()).toHaveLength(4);
  });

  it("keeps a carousel's brand when it is duplicated", async () => {
    const north = await secondBrand();
    const carousel = await createCarousel("North launch", "4:5", north.id);
    const copy = await duplicateCarousel(carousel.id);
    const legacyCopy = await duplicateCarousel("legacy-1");

    expect(copy?.brandId).toBe(north.id);
    expect(legacyCopy?.brandId).toBeUndefined();
    expect((await resolveBrandForCarousel(legacyCopy)).name).toBe("Studio Aurora");
  });
});

describe("brand API", () => {
  it("lists brands with the default brand id", async () => {
    const res = await getBrandsRoute();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.brands).toHaveLength(1);
    expect(body.brands[0].id).toBe(body.defaultBrandId);
  });

  it("creates a brand from configurable fields only and requires a name", async () => {
    const missing = await postBrandsRoute(json("http://localhost:3000/api/brands", "POST", { name: "  " }));
    expect(missing.status).toBe(400);

    const res = await postBrandsRoute(
      json("http://localhost:3000/api/brands", "POST", {
        name: " Northwind Labs ",
        id: "chosen-by-client",
        createdAt: "1999-01-01T00:00:00.000Z",
        fonts: { heading: "Space Grotesk" },
      })
    );
    const brand = await res.json();
    expect(res.status).toBe(201);
    expect(brand.name).toBe("Northwind Labs");
    expect(brand.id).not.toBe("chosen-by-client");
    expect(brand.createdAt).not.toBe("1999-01-01T00:00:00.000Z");
    expect(brand.fonts).toEqual({ heading: "Space Grotesk", body: "Inter" });
  });

  it("updates only the addressed brand", async () => {
    const { defaultBrandId } = await listBrands();
    const north = await createBrand({ name: "Northwind Labs" });

    const res = await putBrandRoute(
      json(`http://localhost:3000/api/brands/${north.id}`, "PUT", { name: "Northwind", id: defaultBrandId }),
      idParams(north.id)
    );

    expect(res.status).toBe(200);
    expect((await res.json()).name).toBe("Northwind");
    expect((await getBrand()).name).toBe("Studio Aurora");
    const missing = await getBrandRoute(json("http://localhost:3000/api/brands/nope", "GET"), idParams("nope"));
    expect(missing.status).toBe(404);
  });

  it("refuses to blank a brand's name and trims it, as creation does", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const put = (body: unknown) =>
      putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", body), idParams(north.id));

    expect((await put({ name: "   " })).status).toBe(400);
    expect((await put({ name: "  Northwind  " })).status).toBe(200);
    expect((await listBrands()).brands.find((b) => b.id === north.id)?.name).toBe("Northwind");
    // Updates that do not mention the name leave it alone.
    expect((await put({ styleKeywords: ["bold"] })).status).toBe(200);
  });
  it("stores, returns, validates and removes a brand's narration default (#342)", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const put = (body: unknown) =>
      putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", body), idParams(north.id));
    const stored = async () => (await listBrands()).brands.find((b) => b.id === north.id)!;
    const narration = { engine: "elevenlabs", voiceId: "21m00Tcm4TlvDq8ikWAM", model: "eleven_multilingual_v2", pronunciations: { Lovell: "LUV-ul" } };

    const res = await put({ narration });
    expect(res.status).toBe(200);
    expect((await res.json()).narration).toEqual(narration);
    expect((await getBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "GET"), idParams(north.id)).then((r) => r.json())).narration).toEqual(narration);

    // The settings form posts the whole brand back; the narration survives unchanged.
    expect((await put({ ...(await stored()), styleKeywords: ["bold"] })).status).toBe(200);
    expect((await stored()).narration).toEqual(narration);
    // An update that does not mention it leaves it alone.
    expect((await put({ name: "Northwind" })).status).toBe(200);
    expect((await stored()).narration).toEqual(narration);

    for (const bad of [
      { engine: "cloud", voiceId: "v" },
      { engine: "local", voiceId: "has space" },
      { engine: "local", voiceId: "af_heart", model: "../x" },
      { engine: "local", voiceId: "af_heart", pronunciations: { Lovell: "line\nbreak" } },
      { engine: "local", voiceId: "af_heart", apiKey: "secret" },
      "elevenlabs",
    ]) {
      const refused = await put({ narration: bad });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error).toMatch(/narration/);
    }
    expect((await stored()).narration).toEqual(narration);

    // The engines are the production's own list, in the type and in what the route accepts, so the two cannot drift (#342).
    expectTypeOf<BrandNarration["engine"]>().toEqualTypeOf<NarrationEngineName>();
    for (const engine of NARRATION_ENGINES) {
      expect((await put({ narration: { engine, voiceId: "af_heart" } })).status, engine).toBe(200);
      expect((await stored()).narration?.engine).toBe(engine);
    }
    const unknownEngine = await put({ narration: { engine: "cloud", voiceId: "af_heart" } });
    expect(unknownEngine.status).toBe(400);
    expect((await unknownEngine.json()).error).toBe(`narration.engine must be ${NARRATION_ENGINES.join(" or ")}`);
    expect((await put({ narration })).status).toBe(200);

    // A brand default must always be usable as a production's voice: the production's own limits apply (#342).
    const voiceIdOf = (voiceId: string) => ({ engine: "local", voiceId });
    const modelOf = (model: string) => ({ engine: "local", voiceId: "af_heart", model });
    for (const bad of [voiceIdOf("kokoro.af"), voiceIdOf("a".repeat(65)), voiceIdOf(""), modelOf("m".repeat(65)), modelOf("")]) {
      const refused = await put({ narration: bad });
      expect(refused.status, JSON.stringify(bad)).toBe(400);
      expect((await refused.json()).error).toMatch(/narration/);
    }
    for (const good of [voiceIdOf("a".repeat(64)), voiceIdOf("0"), modelOf("m".repeat(64)), modelOf("eleven_v3.5-x")]) {
      expect((await put({ narration: good })).status).toBe(200);
      expect((await stored()).narration).toEqual(good);
    }
    // A default delivery is held to the production's own direction rule (#347).
    const withDirection = (direction: unknown) => ({ engine: "local", voiceId: "af_heart", direction });
    for (const bad of [{ rate: 2 }, { rate: 0.5 }, { energy: "loud" }, { tone: "shouting" }, { pitchShift: 13 }, { pausesMs: [] }, { pronunciations: {} }, [], null, "calm"]) {
      const refused = await put({ narration: withDirection(bad) });
      expect(refused.status, JSON.stringify(bad)).toBe(400);
      expect((await refused.json()).error).toMatch(/narration\.direction/);
    }
    const delivery = withDirection({ rate: 1.1, energy: "calm", tone: "dry", pitchShift: -2 });
    expect((await put({ narration: delivery })).status).toBe(200);
    expect((await stored()).narration).toEqual(delivery);
    expect((await put({ narration: withDirection({}) })).status).toBe(200);
    expect((await stored()).narration).toEqual({ engine: "local", voiceId: "af_heart" });
    // Words and respellings refuse every control character, the zero-width space and no-break mark, the bidirectional marks and the line and paragraph separators, not only line breaks.
    const unsafe = ["\u2028", "\u2029", "\u0085", "\u0080", "\u009f", "\u007f", "\u200e", "\u200f", "\u061c", "\u200b", "\ufeff", "\u202a", "\u202e", "\u2066", "\u2069", "\u0000", "\t", "\n"];
    for (const ch of unsafe) {
      for (const pronunciations of [{ [`Lov${ch}ell`]: "LUV-ul" }, { Lovell: `LUV${ch}ul` }]) {
        const refused = await put({ narration: { engine: "local", voiceId: "af_heart", pronunciations } });
        expect(refused.status, `U+${ch.charCodeAt(0).toString(16)}`).toBe(400);
        expect((await refused.json()).error).toMatch(/control, zero-width or text-direction/);
      }
    }
    // The zero-width joiners and the soft hyphen are how Persian, Indic scripts and emoji sequences are spelled, so they are kept.
    for (const ch of ["\u200c", "\u200d", "\u00ad"]) {
      const pronunciations = { [`Lov${ch}ell`]: `LUV${ch}ul` };
      expect((await put({ narration: { engine: "local", voiceId: "af_heart", pronunciations } })).status, `U+${ch.charCodeAt(0).toString(16)}`).toBe(200);
      expect((await stored()).narration?.pronunciations).toEqual(pronunciations);
    }
    expect((await put({ narration })).status).toBe(200);

    expect((await put({ narration: null })).status).toBe(200);
    expect((await stored()).narration).toBeUndefined();

    const created = await postBrandsRoute(json("http://localhost:3000/api/brands", "POST", { name: "Voice", narration: { engine: "local", voiceId: "af_heart" } }));
    expect(created.status).toBe(201);
    expect((await created.json()).narration).toEqual({ engine: "local", voiceId: "af_heart" });
    expect((await postBrandsRoute(json("http://localhost:3000/api/brands", "POST", { name: "Bad", narration: { engine: "x" } }))).status).toBe(400);
  });
});

describe("a brand's narration through the Brands screen's whole-brand save (#347)", () => {
  // Stored under an earlier rule: a space, an invisible character, a lone surrogate, and punctuation at an end.
  const stale: BrandNarration = {
    engine: "elevenlabs",
    voiceId: "voice-abc",
    pronunciations: { "Apollo 13": "apollo thirteen", "Lov\u200bell": "LUV-ul", "lone\ud800": "x", "Dr.": "Doctor", Swigert: "SWY-gurt" },
  };

  it("accepts the whole brand posted back with the narration it already stores, however it was stored", async () => {
    const north = await createBrand({ name: "Northwind Labs", narration: stale });
    const put = (body: unknown) => putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", body), idParams(north.id));
    const stored = async () => (await listBrands()).brands.find((b) => b.id === north.id)!;
    // As the browser sends it: the stored brand, through JSON.
    const whole = JSON.parse(JSON.stringify(await stored()));
    const edited = await put({ ...whole, styleKeywords: ["bold"] });
    expect(edited.status).toBe(200);
    expect((await stored()).styleKeywords).toEqual(["bold"]);
    expect((await stored()).narration).toEqual(stale);
    // The same narration with its words in another order is still the same narration.
    const reordered = { ...whole, narration: { ...whole.narration, pronunciations: Object.fromEntries(Object.entries(whole.narration.pronunciations).reverse()) } };
    expect((await put({ ...reordered, name: "Northwind" })).status).toBe(200);
    expect((await stored()).narration).toEqual(stale);
  });

  it("holds narration the request changes to the rule, and names each word it refuses", async () => {
    const north = await createBrand({ name: "Northwind Labs", narration: stale });
    const put = (body: unknown) => putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", body), idParams(north.id));
    const stored = async () => (await listBrands()).brands.find((b) => b.id === north.id)!;
    const refusing = async (narration: unknown) => {
      const res = await put({ narration });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    // Any change at all, even to the voice, makes the whole narration the request's own, held to the rule.
    expect(await refusing({ ...stale, voiceId: "voice-xyz" })).toContain('the word "Apollo 13" must be one word');
    for (const [word, shown] of [["Apollo 13", '"Apollo 13"'], ["Lov\u200bell", '"Lov\\u200bell"'], ["lone\ud800", '"lone\\ud800"'], ["Dr.", '"Dr."']]) {
      const error = await refusing({ engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { [word]: "x" } });
      expect(error, word).toBe(`narration.pronunciations: the word ${shown} must be one word of at most 100 characters, without spaces, control, zero-width or text-direction characters, and without punctuation at either end (a word is matched without the punctuation around it, so write "Dr" for "Dr.")`);
    }
    // A refused respelling names its word.
    expect(await refusing({ engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { Lovell: "line\nbreak" } })).toMatch(/^narration\.pronunciations: the pronunciation of "Lovell" must be at most \d+ characters on one line, without control, zero-width or text-direction characters$/);
    expect((await stored()).narration).toEqual(stale);
    // Correcting the words is how a person fixes it.
    const fixed: BrandNarration = { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { Apollo: "apollo", Dr: "Doctor", Swigert: "SWY-gurt" } };
    expect((await put({ narration: fixed })).status).toBe(200);
    expect((await stored()).narration).toEqual(fixed);
  });
});

describe("a brand's narration voice set on the Brands screen (#366)", () => {
  /** What the Brands screen sends: the whole stored brand through JSON, with the narration its voice form makes. */
  const screenSave = (brand: unknown, narration: BrandNarration | null | undefined) => JSON.parse(JSON.stringify({ ...(brand as object), narration }));

  it("stores the voice, model and delivery typed, keeps what the form does not show, and removes the voice when it is cleared", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const put = (body: unknown) => putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", body), idParams(north.id));
    const stored = async () => (await listBrands()).brands.find((b) => b.id === north.id)!;

    // No voice yet, and none typed: the save says nothing about narration.
    const untouched = narrationFromForm(voiceFormOf(undefined), undefined);
    expect(untouched).toEqual({ ok: true, narration: undefined });
    expect(screenSave(await stored(), undefined)).not.toHaveProperty("narration");

    const typed = narrationFromForm({ engine: "elevenlabs", voiceId: " 21m00Tcm4TlvDq8ikWAM ", model: "eleven_turbo_v2_5", rate: "1.1", energy: "calm", tone: "" }, undefined);
    if (!typed.ok) throw new Error("the form refused a valid voice");
    expect((await put(screenSave(await stored(), typed.narration))).status).toBe(200);
    expect((await stored()).narration).toEqual({ engine: "elevenlabs", voiceId: "21m00Tcm4TlvDq8ikWAM", model: "eleven_turbo_v2_5", direction: { rate: 1.1, energy: "calm" } });

    // Pronunciations and a pitch shift stored through the API are kept when the screen changes the voice.
    await put({ narration: { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { Lovell: "LUV-ul" }, direction: { pitchShift: 2 } } });
    const withExtras = (await stored()).narration!;
    const changed = narrationFromForm({ ...voiceFormOf(withExtras), voiceId: "voice-xyz" }, withExtras);
    if (!changed.ok) throw new Error("the form refused a valid voice");
    expect((await put(screenSave(await stored(), changed.narration))).status).toBe(200);
    expect((await stored()).narration).toEqual({ engine: "elevenlabs", voiceId: "voice-xyz", pronunciations: { Lovell: "LUV-ul" }, direction: { pitchShift: 2 } });

    // Saving the brand with the form as it was is no change to its narration.
    const same = narrationFromForm(voiceFormOf((await stored()).narration), (await stored()).narration);
    expect(same.ok && same.narration).toEqual((await stored()).narration);
    expect((await put(screenSave({ ...(await stored()), styleKeywords: ["calm"] }, same.ok ? same.narration : undefined))).status).toBe(200);
    expect((await stored()).narration?.voiceId).toBe("voice-xyz");

    // A cleared voice ID removes the narration default.
    const cleared = narrationFromForm({ ...voiceFormOf((await stored()).narration), voiceId: "", model: "", rate: "", energy: "" }, (await stored()).narration);
    expect(cleared).toEqual({ ok: true, narration: null });
    expect((await put(screenSave(await stored(), null))).status).toBe(200);
    expect((await stored()).narration).toBeUndefined();
  });

  it("creates a brand with the voice typed, and the server still refuses a voice the screen would not send", async () => {
    const typed = narrationFromForm({ engine: "elevenlabs", voiceId: "voice-abc", model: "", rate: "", energy: "", tone: "" }, undefined);
    if (!typed.ok) throw new Error("the form refused a valid voice");
    const created = await postBrandsRoute(json("http://localhost:3000/api/brands", "POST", screenSave({ name: "Voiced" }, typed.narration)));
    expect(created.status).toBe(201);
    expect((await created.json()).narration).toEqual({ engine: "elevenlabs", voiceId: "voice-abc" });
    // Typed past the form, a bad voice ID or model is refused with a reason, and nothing is stored.
    const north = await createBrand({ name: "Northwind Labs" });
    for (const narration of [{ engine: "elevenlabs", voiceId: "not a voice" }, { engine: "elevenlabs", voiceId: "voice-abc", model: "bad model" }, { engine: "elevenlabs", voiceId: "voice-abc", direction: { rate: 2 } }]) {
      const res = await putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", { narration }), idParams(north.id));
      expect(res.status, JSON.stringify(narration)).toBe(400);
      expect((await res.json()).error).toMatch(/^narration\./);
    }
    expect((await listBrands()).brands.find((b) => b.id === north.id)!.narration).toBeUndefined();
  });

  it("saves a local engine voice chosen on the screen as the local engine takes it, and a video names what the engine still needs (#349)", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const stored = async () => (await listBrands()).brands.find((b) => b.id === north.id)!;
    const typed = narrationFromForm({ engine: "local", voiceId: " af_heart ", model: "", rate: "0.9", energy: "", tone: "" }, undefined);
    if (!typed.ok) throw new Error("the form refused a valid local voice");
    const res = await putBrandRoute(json(`http://localhost:3000/api/brands/${north.id}`, "PUT", screenSave(await stored(), typed.narration)), idParams(north.id));
    expect(res.status).toBe(200);
    const narration = (await stored()).narration;
    expect(narration).toEqual({ engine: "local", voiceId: "af_heart", direction: { rate: 0.9 } });
    // A video takes it on the local engine when the engine is set up here.
    const voice = voiceSnapshot(narration)!;
    expect(resolveVoice({ voice }, narration, { elevenlabs: { configured: true }, local: { configured: true } })).toMatchObject({ engine: "local", voice: { voiceId: "af_heart" } });
    // Not set up: a configuration failure naming what is missing, never a switch to ElevenLabs.
    const none = narrationInstallation({ ELEVENLABS_API_KEY: "a-key" });
    expect(none.local.configured).toBe(false);
    expect(() => resolveVoice({ voice }, narration, none)).toThrow(expect.objectContaining({ failure: "configuration", code: "engine_not_configured", message: expect.stringContaining("CREATORBRIO_LOCAL_NARRATION_URL is not set") }));
  });
});

describe("carousel ownership through the API", () => {
  it("creates a carousel in a named brand and refuses an unknown one", async () => {
    const north = await createBrand({ name: "Northwind Labs" });

    const created = await postCarouselRoute(
      json("http://localhost:3000/api/carousels", "POST", { name: "North", aspectRatio: "4:5", brandId: north.id })
    );
    const unknown = await postCarouselRoute(
      json("http://localhost:3000/api/carousels", "POST", { name: "Lost", brandId: "no-such-brand" })
    );
    const wrongType = await postCarouselRoute(
      json("http://localhost:3000/api/carousels", "POST", { name: "Lost", brandId: 42 })
    );

    expect(created.status).toBe(201);
    expect((await created.json()).brandId).toBe(north.id);
    expect(unknown.status).toBe(400);
    expect(wrongType.status).toBe(400);
    // The two legacy carousels plus the one created; the refused requests created nothing.
    expect(await listCarousels()).toHaveLength(3);
  });

  it("never moves a carousel to another brand through an update", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const carousel = await createCarousel("North", "4:5", north.id);
    const { defaultBrandId } = await listBrands();

    const res = await putCarouselRoute(
      json(`http://localhost:3000/api/carousels/${carousel.id}`, "PUT", { name: "Renamed", brandId: defaultBrandId }),
      idParams(carousel.id)
    );
    const legacy = await putCarouselRoute(
      json("http://localhost:3000/api/carousels/legacy-1", "PUT", { brandId: north.id }),
      idParams("legacy-1")
    );

    expect(res.status).toBe(200);
    expect((await getCarousel(carousel.id))?.brandId).toBe(north.id);
    expect((await getCarousel(carousel.id))?.name).toBe("Renamed");
    expect(legacy.status).toBe(200);
    expect((await getCarousel("legacy-1"))?.brandId).toBeUndefined();
  });

  it("filters the carousel list by ?brandId=", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    await createCarousel("North", "4:5", north.id);

    const res = await listCarouselsRoute(new Request(`http://localhost:3000/api/carousels?brandId=${north.id}`));
    const all = await listCarouselsRoute(new Request("http://localhost:3000/api/carousels"));

    expect((await res.json()).carousels.map((c: Carousel) => c.name)).toEqual(["North"]);
    expect((await all.json()).carousels).toHaveLength(3);
  });
});

describe("brand-specific templates", () => {
  it("stamps the source carousel's brand and lists the template only under it", async () => {
    const { defaultBrandId } = await listBrands();
    const north = await createBrand({ name: "Northwind Labs" });
    const carousel = await createCarousel("North", "4:5", north.id);
    await addSlide(carousel.id, "<div>north</div>");

    const saved = await saveTemplateRoute(
      json("http://localhost:3000/api/templates", "POST", { carouselId: carousel.id })
    );
    const template = await saved.json();
    const northList = await (
      await listTemplatesRoute(new Request(`http://localhost:3000/api/templates?brandId=${north.id}`))
    ).json();
    const defaultList = await (
      await listTemplatesRoute(new Request(`http://localhost:3000/api/templates?brandId=${defaultBrandId}`))
    ).json();

    expect(template.brandId).toBe(north.id);
    expect(northList.templates.map((t: { id: string }) => t.id)).toEqual([template.id]);
    expect(defaultList.templates.map((t: { id: string }) => t.id)).toEqual(["legacy-template"]);
  });

  it("creates a carousel from a template in the template's brand", async () => {
    const north = await createBrand({ name: "Northwind Labs" });
    const carousel = await createCarousel("North", "4:5", north.id);
    const template = await saveAsTemplate(carousel);
    const { defaultBrandId } = await listBrands();

    const fromNorth = await (await useTemplateRoute(new Request("http://localhost:3000"), idParams(template.id))).json();
    const fromLegacy = await (
      await useTemplateRoute(new Request("http://localhost:3000"), idParams("legacy-template"))
    ).json();

    expect(fromNorth.brandId).toBe(north.id);
    expect(fromLegacy.brandId).toBe(defaultBrandId);
  });
});

describe("a brand's Video Playbook (#512)", () => {
  const params = <P extends Record<string, string>>(p: P) => ({ params: Promise.resolve(p) });
  const put = (id: string, body: unknown) => putBrandRoute(new Request("http://127.0.0.1:3000/x", { method: "PUT", body: JSON.stringify(body) }), params({ id }));
  const keep = (id: string, body: unknown) => keepLessonRoute(new Request("http://127.0.0.1:3000/x", { method: "POST", body: JSON.stringify(body) }), params({ id }));

  it("is stored per brand, keeps its lessons through a form saved from before them, and is removed without them", async () => {
    const mix = { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 } };
    const graphics = { energy: "calm", pace: "faster", kinds: { quote: "never" } };
    const post = await postBrandsRoute(new Request("http://127.0.0.1:3000/x", { method: "POST", body: JSON.stringify({ name: "Second Look", playbook: { tone: "Dry", mix, graphics } }) }));
    expect(post.status).toBe(201);
    const { id } = await post.json();
    expect((await getBrandById(id))!.playbook).toEqual({ tone: "Dry", mix, graphics });
    const other = await createBrand({ name: "Quiet Hour", playbook: { tone: "Tender" } });

    const kept = await keep(id, { text: " Name the person first. ", example: "" });
    expect(kept.status).toBe(201);
    const lesson = await kept.json();
    expect(lesson).toMatchObject({ text: "Name the person first." });
    expect(lesson).not.toHaveProperty("example");
    // Pressed twice, it is one lesson.
    expect((await (await keep(id, { text: "Name the person first." })).json()).id).toBe(lesson.id);

    expect((await put(id, { name: "Second Look", playbook: { tone: "Deadpan" } })).status).toBe(200);
    expect((await getBrandById(id))!.playbook).toEqual({ tone: "Deadpan", lessons: [lesson] });
    // A save that does not mention the playbook, as an older client's, leaves it.
    expect((await put(id, { name: "Second Look 2" })).status).toBe(200);
    expect((await getBrandById(id))!.playbook).toEqual({ tone: "Deadpan", lessons: [lesson] });
    expect((await getBrandById(other.id))!.playbook).toEqual({ tone: "Tender" });
    // What is on disk is what a restarted server reads.
    const stored = JSON.parse(await readFile(dataFile("brands.json"), "utf-8"));
    expect(stored.brands.find((b: { id: string }) => b.id === id).playbook).toEqual({ tone: "Deadpan", lessons: [lesson] });

    const remove = (lessonId: string) => removeLessonRoute(new Request("http://127.0.0.1:3000/x", { method: "DELETE" }), params({ id, lessonId }));
    expect((await remove("nope")).status).toBe(404);
    expect((await remove(lesson.id)).status).toBe(200);
    expect((await put(id, { playbook: null })).status).toBe(200);
    expect(await getBrandById(id)).not.toHaveProperty("playbook");
  });

  it("refuses a malformed playbook or lesson with the reason and stores nothing of it", async () => {
    const before = JSON.stringify(await getBrandById("default"));
    const refused = await put("default", { name: "Changed", playbook: { mix: { dialogueSeconds: 300, breathingSeconds: 0 } } });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain("narration");
    // Picture shares that are not a whole are refused the same way (#514).
    const shares = await put("default", { name: "Changed", playbook: { mix: { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 10, stills: 10, graphics: 10, other: 10 } } } });
    expect(shares.status).toBe(400);
    expect((await shares.json()).error).toContain("add up to 50%");
    const graphics = await put("default", { name: "Changed", playbook: { graphics: { size: "huge" } } });
    expect([graphics.status, (await graphics.json()).error]).toEqual([400, "playbook: the motion graphics' size is smaller, as-designed or larger"]);
    for (const body of [{}, { text: "" }, { text: "x".repeat(401) }, { text: "ok", example: "x".repeat(601) }, null]) expect((await keep("default", body)).status).toBe(400);
    expect((await keep("no-such-brand", { text: "ok" })).status).toBe(404);
    expect(JSON.stringify(await getBrandById("default"))).toBe(before);
    for (let i = 0; i < 30; i++) expect((await keep("default", { text: `Lesson ${i}` })).status).toBe(201);
    expect((await keep("default", { text: "One more" })).status).toBe(409);
  });

  it("never reaches the carousel design agent, and a brand's voice keeps the name it was given", async () => {
    await put("default", { playbook: { tone: "PLAYBOOK-ONLY-WORDS" }, narration: { engine: "elevenlabs", voiceId: "v1", voiceName: " June, warm ", model: "eleven_v4" } });
    const brand = (await getBrandById("default"))!;
    expect(brand.narration).toEqual({ engine: "elevenlabs", voiceId: "v1", voiceName: "June, warm", model: "eleven_v4" });
    expect(narrationFromForm(voiceFormOf(brand.narration), brand.narration)).toEqual({ ok: true, narration: brand.narration });
    // The name is the creator's label: a production's voice is what the engine is sent.
    expect(JSON.stringify(voiceSnapshot(brand.narration!))).not.toContain("June");
    const carousel = await createCarousel("Deck", "4:5");
    expect(buildSystemPrompt({ baseUrl: "http://localhost:3000", brand, carousel: { ...carousel, referenceImages: [] } as PromptCarousel })).not.toContain("PLAYBOOK-ONLY-WORDS");
    expect((await put("default", { narration: { engine: "local", voiceId: "a", voiceName: "two\nlines" } })).status).toBe(400);
  });
});
