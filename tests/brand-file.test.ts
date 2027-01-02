/**
 * A brand as one JSON file (#522): what is exported can be imported and saved
 * as the same brand, and what cannot be imported says why. The screen's own
 * part is in tests/app-brand-file.test.ts.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PUT } from "@/app/api/brands/[id]/route";
import { POST } from "@/app/api/brands/route";
import { addBrandLesson, createBrand, getBrandById } from "@/lib/brand";
import { BRAND_FILE_VERSION, brandFile, brandFileName, brandFileText, readBrandFile, withoutAField, type BrandSettings } from "@/lib/brand-file";
import { DEFAULT_BRAND, type Brand } from "@/types/brand";
import { GRAPHIC_KINDS, PLAYBOOK_KEYS } from "@/types/playbook";

/** Every setting a brand can have, each with a value of its own. */
const FULL: BrandSettings = {
  name: "Second Look",
  colors: { primary: "#101010", secondary: "#202020", accent: "#303030", background: "#404040", surface: "#505050" },
  fonts: { heading: "Space Grotesk", body: "Lora" },
  customFonts: [{ name: "House Sans", path: "/uploads/fonts/house.woff2" }],
  logoPath: "/uploads/logo.png",
  styleKeywords: ["bold", "Quiet"],
  narration: {
    engine: "elevenlabs",
    voiceId: "voice-june",
    voiceName: "June, warm",
    model: "eleven_v4",
    direction: { rate: 1.1, energy: "calm", tone: "dry", pitchShift: -2 },
    pronunciations: { Nguyen: "win", Siobhan: "shi-vawn" },
  },
  playbook: {
    channelName: "Second Look TV",
    channelUrl: "https://example.com/second-look",
    ...Object.fromEntries(PLAYBOOK_KEYS.map((key) => [key, `How ${key} goes.\nAnd a second line.`])),
    mix: { dialogueSeconds: 0, breathingSeconds: 20, pictures: { dialogue: 0, moving: 35, stills: 30, graphics: 20, other: 15 } },
    music: { mediaId: "0123456789abcdef".repeat(4), name: "Slow morning.wav", level: "present" },
    graphics: { energy: "medium", pace: "faster", size: "as-designed", kinds: Object.fromEntries(GRAPHIC_KINDS.map((kind, i) => [kind, i % 2 ? "never" : "allowed"])) },
    rules: [{ id: "rule-1", text: "The narrator carries it.", strength: "must", measure: { what: "narration_of_speech", min: 85, max: 95 } }],
    lessons: [{ text: "Name the person before the clip.", example: "This is Mara." }, { text: "End on an image." }],
  },  thumbnails: { direction: "One face.\nThree words at most.", prefer: [{ id: "pat-1", name: "Two rivals" }], avoid: [{ id: "pat-2", name: "A red arrow" }], kept: ["Words stay on the left."], automatic: true },
};

const read = (value: unknown, before?: BrandSettings) => readBrandFile(typeof value === "string" ? value : JSON.stringify(value), before);
const imported = (value: unknown, before?: BrandSettings) => {
  const reading = read(value, before);
  if (!reading.ok) throw new Error(reading.problems.join("\n"));
  return reading;
};
const problems = (value: unknown): string => {
  const reading = read(value);
  expect(reading.ok).toBe(false);
  return reading.ok ? "" : reading.problems.join("\n");
};
const file = (changes: Record<string, unknown>) => ({ formatVersion: BRAND_FILE_VERSION, name: "A", ...changes });

describe("a brand file", () => {
  it("holds every setting, and gives the same brand back", () => {
    expect(imported(brandFileText(FULL)).brand).toEqual(FULL);
    expect(imported(brandFileText(FULL), FULL).leftOut).toEqual([]);
    // FULL sets everything, so nothing in its file is empty but the example its second lesson does without.
    const whole = { ...brandFile(FULL), help: undefined };
    expect(JSON.stringify(whole).match(/:(""|null|\[\]|\{\})/g)).toEqual([':""']);
  });

  it("starts a new brand with every setting to fill in, and no more than the form starts with", () => {
    const starter = brandFile({ ...DEFAULT_BRAND, name: "" });
    expect(Object.keys(starter.playbook)).toEqual(["channelName", "channelUrl", ...PLAYBOOK_KEYS, "mix", "music", "graphics", "rules", "lessons"]);
    expect(starter.narration).toMatchObject({ engine: "elevenlabs", voiceId: "", model: "eleven_v4" });
    const { brand, leftOut } = imported(starter);
    expect(leftOut).toEqual([]);
    expect(brand).toEqual({ name: "", colors: DEFAULT_BRAND.colors, fonts: DEFAULT_BRAND.fonts, customFonts: [], logoPath: null, styleKeywords: [] });
  });

  it("leaves out ids and dates, whatever the stored brand carries", () => {
    const stored = { ...FULL, id: "brand-id-1", createdAt: "2026-01-01", updatedAt: "2026-01-02", playbook: { lessons: [{ id: "lesson-id-1", text: "One.", at: "2026-01-03" }] } } as Brand;
    expect(brandFileText(stored)).not.toMatch(/brand-id-1|lesson-id-1|2026-01-0/);
  });

  it("puts back defaults for what a file leaves out, and names what an existing brand would lose", () => {
    const { brand, leftOut } = imported({ formatVersion: 1, name: "Second Look", colors: { accent: "#ABCDEF" }, narration: { engine: "elevenlabs", voiceId: "voice-june", pronunciations: { Nguyen: "win" } }, playbook: { tone: "Dry." } }, FULL);
    expect(brand).toEqual({ name: "Second Look", colors: { ...DEFAULT_BRAND.colors, accent: "#ABCDEF" }, fonts: DEFAULT_BRAND.fonts, customFonts: [], logoPath: null, styleKeywords: [], narration: { engine: "elevenlabs", voiceId: "voice-june", pronunciations: { Nguyen: "win" } }, playbook: { tone: "Dry." } });
    for (const lost of ["colors.primary", "fonts", "customFonts", "logoPath", "styleKeywords", "narration.voiceName", "narration.direction", "narration.pronunciations.Siobhan", "playbook.hooks", "playbook.mix", "playbook.lessons"]) expect(leftOut).toContain(lost);
    for (const kept of ["name", "colors.accent", "narration.voiceId", "playbook.tone"]) expect(leftOut).not.toContain(kept);
    // What is at its default already loses nothing.
    expect(imported({ formatVersion: 1, name: "B" }, { ...DEFAULT_BRAND, name: "B" }).leftOut).toEqual([]);
  });

  it("reads a file from before picture shares, and says when that clears the brand's own (#514)", () => {
    const older = file({ playbook: { mix: { dialogueSeconds: 30, breathingSeconds: 15 } } });
    const { brand, leftOut } = imported(older, FULL);
    expect(brand.playbook).toEqual({ mix: { dialogueSeconds: 30, breathingSeconds: 15 } });
    expect(leftOut).toContain("playbook.mix.pictures");
    expect(imported(older).leftOut).toEqual([]);
  });

  it("reads a file from before motion graphics preferences, and one that names only some (#531)", () => {
    const { graphics: _graphics, ...older } = brandFile(FULL).playbook;
    void _graphics;
    const { brand, leftOut } = imported(file({ playbook: older }), FULL);
    expect(brand.playbook).not.toHaveProperty("graphics");
    expect(leftOut).toContain("playbook.graphics");
    const some = brandFile({ ...DEFAULT_BRAND, name: "A", playbook: { graphics: { pace: "slower", kinds: { quote: "never" } } } });
    // Every kind is there to be seen, and what is empty is not set.
    expect(Object.keys(some.playbook.graphics.kinds)).toEqual([...GRAPHIC_KINDS]);
    expect(imported(some).brand.playbook).toEqual({ graphics: { pace: "slower", kinds: { quote: "never" } } });
  });

  it("says what is wrong, and where", () => {
    expect(problems("{ not json")).toContain("not valid JSON");
    for (const other of [[], "text", null, { name: "A" }]) expect(problems(JSON.stringify(other))).toContain("not a CreatorBrio brand file");
    expect(problems({ formatVersion: 2 })).toContain("reads version 1");
    expect(problems(file({ colours: {} }))).toContain('"colours" is not a brand setting');
    expect(problems(file({ playbook: { humour: "Dry" } }))).toContain('"playbook.humour" is not a brand setting');
    expect(problems(file({ id: "x", apiKey: "y" }))).toMatch(/"id"[\s\S]*"apiKey"/);
    expect(problems(file({ narration: "June" }))).toContain("narration must be a group");
    // Everything wrong is said at once.
    const several = problems(file({ colors: { accent: "red" }, playbook: { hooks: "x".repeat(601) } }));
    expect(several).toContain("colors.accent");
    expect(several).toContain("playbook.hooks is 601 characters, and may have at most 600");
  });

  it.each([
    ["a name of two lines", { name: "A\nB" }, "name must be"],
    ["a font that is not text", { fonts: { heading: 3 } }, "fonts.heading"],
    ["style words that are not a list", { styleKeywords: "bold" }, "styleKeywords"],
    ["another site's logo", { logoPath: "https://example.com/logo.png" }, "logoPath"],
    ["a logo outside the uploads", { logoPath: "/uploads/../data/brands.json" }, "logoPath"],
    ["a font outside the uploads", { customFonts: [{ name: "A", path: "/etc/font.ttf" }] }, "customFonts"],
    ["an unknown engine", { narration: { engine: "other", voiceId: "v" } }, "narration.engine"],
    ["an unknown engine and no voice", { narration: { engine: "other" } }, "narration.engine"],
    ["a delivery without a voice", { narration: { direction: { rate: 1 } } }, "no voice"],
    ["a rate out of range", { narration: { engine: "local", voiceId: "v", direction: { rate: 3 } } }, "rate from 0.8 to 1.25"],
    ["an unknown tone", { narration: { engine: "local", voiceId: "v", direction: { tone: "smug" } } }, "a tone of curious"],
    ["a mix longer than the video", { playbook: { mix: { dialogueSeconds: 299, breathingSeconds: 200 } } }, "leave at least"],
    ["picture shares that are not a whole", { playbook: { mix: { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 5 } } } }, "add up to 90%"],
    ["a picture share left empty", { playbook: { mix: { dialogueSeconds: 30, breathingSeconds: 15, pictures: { dialogue: 50, moving: 50, stills: null, graphics: null, other: null } } } }, "one each for"],
    ["music without its file", { playbook: { music: { name: "Slow morning.wav" } } }, "playbook.music has a name but no mediaId"],
    ["an unknown kind of picture", { playbook: { mix: { pictures: { music: 100 } } } }, '"playbook.mix.pictures.music" is not a brand setting'],
    ["an unknown pace of motion graphics", { playbook: { graphics: { pace: "fast" } } }, "pace is slower, as-designed or faster"],
    ["an unknown kind of motion graphic", { playbook: { graphics: { kinds: { memes: "never" } } } }, '"playbook.graphics.kinds.memes" is not a brand setting'],
    ["a kind that is neither never nor allowed", { playbook: { graphics: { kinds: { quote: "sometimes" } } } }, "never or allowed"],
    ["a lesson without words", { playbook: { lessons: [{ example: "x" }] } }, "lesson 1"],
    ["too many lessons", { playbook: { lessons: Array.from({ length: 31 }, (_, i) => ({ text: `L${i}` })) } }, "at most 30"],
  ])("refuses %s", (_, changes, said) => {
    expect(problems(file(changes))).toContain(said);
  });

  it("says what the form cannot show, and names its file after the brand", () => {
    expect(withoutAField(FULL)).toEqual(["pronunciations: Nguyen as “win”, Siobhan as “shi-vawn”", "a pitch shift of -2", "custom fonts: House Sans"]);
    expect(withoutAField(DEFAULT_BRAND)).toEqual([]);
    expect([brandFileName(" Second Look! "), brandFileName("मनीष"), brandFileName("../..")]).toEqual(["second-look-brand.json", "मनीष-brand.json", "new-brand.json"]);
  });

  it("is documented with an example that imports and uses every setting", () => {
    const doc = readFileSync(path.resolve(__dirname, "../docs/architecture/brand-file.md"), "utf-8");
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(doc)![1]);
    const { brand } = imported(example);
    expect(brand.playbook?.lessons).toHaveLength(1);
    expect(example).toEqual({ ...brandFile(brand), help: undefined });
  });
});

describe("saving an imported brand", () => {
  const previous = process.cwd();
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "brand-file-"));
    process.chdir(dir);
  });
  afterEach(async () => {
    process.chdir(previous);
    await rm(dir, { recursive: true, force: true });
  });

  const request = (method: string, body: unknown) => new Request("http://127.0.0.1:3000/x", { method, body: JSON.stringify(body) });
  const put = (id: string, body: unknown) => PUT(request("PUT", body), { params: Promise.resolve({ id }) });
  /** As the screen sends an import: lessons apart from the playbook. */
  const body = ({ playbook: { lessons = [], ...playbook } = {}, ...rest }: BrandSettings) => ({ ...rest, playbook, lessons });
  const settings = (brand: Brand) => imported(brandFileText(brand)).brand;

  it("stores the same settings in a new brand and in one that had others, which stays the brand it was", async () => {
    const created = await POST(request("POST", body(FULL)));
    expect(created.status).toBe(201);
    const first = (await getBrandById(((await created.json()) as Brand).id))!;
    expect(settings(first)).toEqual(FULL);

    const other = await createBrand({ name: "Quiet Hour", playbook: { tone: "Tender" }, narration: { engine: "local", voiceId: "af_heart" } });
    await addBrandLesson(other.id, { text: "An old lesson." });
    expect((await put(other.id, body(settings(first)))).status).toBe(200);
    const second = (await getBrandById(other.id))!;
    expect(settings(second)).toEqual(FULL);
    expect([second.id, second.createdAt]).toEqual([other.id, other.createdAt]);
    // Each brand's lessons are its own.
    expect(second.playbook!.lessons![0].id).not.toBe(first.playbook!.lessons![0].id);
    expect(JSON.parse(await readFile(path.join(dir, "data", "brands.json"), "utf-8")).brands).toHaveLength(3);
  });

  it("replaces lessons only when they are sent, and keeps the ones that are the same", async () => {
    const { id } = await createBrand({ name: "A", lessons: [{ text: "One." }, { text: "Two." }] });
    const [one, two] = (await getBrandById(id))!.playbook!.lessons!;
    expect((await put(id, { name: "A", playbook: { tone: "Dry" } })).status).toBe(200);
    expect((await getBrandById(id))!.playbook).toEqual({ tone: "Dry", lessons: [one, two] });

    expect((await put(id, { lessons: [{ text: "Two." }, { text: "Three." }, { text: " Three. " }] })).status).toBe(200);
    const kept = (await getBrandById(id))!.playbook!;
    expect(kept.tone).toBe("Dry");
    expect(kept.lessons!.map((l) => l.text)).toEqual(["Two.", "Three."]);
    expect(kept.lessons![0]).toEqual(two);

    for (const lessons of [null, "x", [{ text: "" }], [{ text: "ok", id: "mine" }], Array.from({ length: 31 }, (_, i) => ({ text: `L${i}` }))]) expect((await put(id, { name: "Changed", lessons })).status).toBe(400);
    expect((await getBrandById(id))!.name).toBe("A");
    expect((await put(id, { playbook: {}, lessons: [] })).status).toBe(200);
    expect(await getBrandById(id)).not.toHaveProperty("playbook");
  });
});
