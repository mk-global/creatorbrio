/**
 * A brand as one JSON file (#522): what the Brands screen downloads and
 * imports. The file is the stored brand itself, `BrandConfig` without its
 * timestamps and ids, plus a format version; every setting is there, empty
 * when it is not set, so a person or an assistant can see all there is to
 * fill in. It is checked by the save routes' own rules, so an imported brand
 * can be saved. Pure, with no server imports.
 *
 * The format is documented in docs/architecture/brand-file.md.
 */
import { readBrandNarration } from "@/lib/brand-narration";
import { pickBrandThumbnails, THUMBNAIL_LIMITS } from "@/lib/brand-thumbnails";
import { ELEVENLABS_V4_MODEL } from "@/lib/video/narration/models";
import { maxOf, MIX_SECONDS, pickBrandLessons, pickBrandPlaybook, PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { DEFAULT_BRAND, type BrandColors, type BrandConfig, type BrandFonts, type BrandNarration, type BrandNarrationDirection, type BrandPattern, type BrandThumbnails, type CustomFont } from "@/types/brand";
import { GRAPHIC_ENERGIES, GRAPHIC_KINDS, GRAPHIC_PACES, GRAPHIC_SIZES, PICTURE_KEYS, PLAYBOOK_KEYS, RULE_MEASURES, RULE_STRENGTHS, type BrandPlaybook, type DirectionRule, type GraphicKind, type LessonNote, type PictureKey, type PlaybookGraphics, type PlaybookKey, type PlaybookMix, type PlaybookMusic } from "@/types/playbook";
import { NARRATION_ENGINES, NARRATION_TONES } from "@/types/production";

export const BRAND_FILE_VERSION = 1;
/** Far more than a brand can hold; a larger file is not one. */
export const BRAND_FILE_MAX_BYTES = 1024 * 1024;
export const BRAND_NAME_MAX = 120;
const STYLE_WORD_MAX = 40;
const FONT_NAME_MAX = 100;

/** Everything about a brand a person can set. A stored brand is one. */
export type BrandSettings = Omit<BrandConfig, "createdAt" | "updatedAt" | "playbook"> & {
  playbook?: Omit<BrandPlaybook, "lessons"> & { lessons?: LessonNote[] };
};

/** Every setting of `T`, none left out: a setting added to the brand and not to the file does not compile. */
type Every<T> = { [K in keyof Required<T>]: unknown };
type Json = Record<string, unknown>;

/** Read by whoever edits the file, a person or an assistant; ignored when it is imported. */
const HELP = [
  "A CreatorBrio brand. Import it on the Brands screen, check the form, then save.",
  'Keep every setting and formatVersion. A setting that is empty ("", null, [] or {}) or left out is not set, and importing clears it or puts its default back.',
  "colors: # and six digits. fonts: Google Fonts family names. styleKeywords: a few words, each at most 40 characters.",
  "logoPath and customFonts name files uploaded to one CreatorBrio. The files are not in here: upload them again on another computer.",
  `narration: engine is ${NARRATION_ENGINES.join(" or ")}; voiceId is the engine's own id for the voice; pronunciations maps one word to how it is said, like "Nguyen": "win".`,
  `narration.direction: rate 0.8 to 1.25; energy calm, neutral or energetic; tone ${NARRATION_TONES.join(", ")}; pitchShift -12 to 12 semitones.`,
  `playbook: each text at most ${PLAYBOOK_LIMITS.text} characters, examples ${PLAYBOOK_LIMITS.examples}. mix: whole seconds of a ${MIX_SECONDS}-second video, the rest is narration. mix.pictures: whole percents that add up to 100, all five or none; dialogue is the film with its own words, moving the film with the sound off, stills held frames of it, graphics original cards and drawings, other any other original or licensed pictures. graphics, for the motion graphics chosen for a video: energy ${GRAPHIC_ENERGIES.join(", ")}; pace ${GRAPHIC_PACES.join(", ")}; size ${GRAPHIC_SIZES.join(", ")}; each of kinds never or allowed. lessons: at most ${PLAYBOOK_LIMITS.lessons} of { "text": at most ${PLAYBOOK_LIMITS.lesson} characters, "example": at most ${PLAYBOOK_LIMITS.example} }.`,
  `playbook.rules: what the creator asks of every video, each { text, strength, measure }. strength: ${RULE_STRENGTHS.join(", ")}. measure is only for what can be counted, and may stay empty: what is ${RULE_MEASURES.join(", ")}; min and max whole percents.`,
  `thumbnails: direction, at most ${THUMBNAIL_LIMITS.direction} characters, says what makes a thumbnail recognisably this channel's. prefer and avoid: patterns of the Thumbnail Library as { "id", "name" }; an id belongs to one CreatorBrio. kept: at most ${THUMBNAIL_LIMITS.kept} decisions its next thumbnails follow. automatic: true prepares concepts by itself when a video of the brand is finished.`,
];

/** The file of a brand, as the object it holds. */
export function brandFile({ name, colors, fonts, customFonts, logoPath, styleKeywords, narration, playbook, thumbnails }: BrandSettings) {
  const { rate = null, energy = "", tone = "", pitchShift = null } = narration?.direction ?? {};
  const { dialogueSeconds = null, breathingSeconds = null } = playbook?.mix ?? {};
  const pictures = Object.fromEntries(PICTURE_KEYS.map((key) => [key, playbook?.mix?.pictures?.[key] ?? null])) as Record<PictureKey, number | null>;
  const { energy: graphicEnergy = "", pace = "", size = "", kinds } = playbook?.graphics ?? {};
  return {
    formatVersion: BRAND_FILE_VERSION,
    help: HELP,
    ...({
      name,
      colors: { primary: colors.primary, secondary: colors.secondary, accent: colors.accent, background: colors.background, surface: colors.surface } satisfies Every<BrandColors>,
      fonts: { heading: fonts.heading, body: fonts.body } satisfies Every<BrandFonts>,
      customFonts: customFonts.map((f) => ({ name: f.name, path: f.path }) satisfies Every<CustomFont>),
      logoPath,
      styleKeywords,
      narration: {
        engine: narration?.engine ?? "elevenlabs",
        voiceId: narration?.voiceId ?? "",
        voiceName: narration?.voiceName ?? "",
        // As in the form: a new voice starts on the recommended model, and one stored without a model keeps none.
        model: narration ? (narration.model ?? "") : ELEVENLABS_V4_MODEL,
        direction: { rate, energy, tone, pitchShift } satisfies Every<BrandNarrationDirection>,
        pronunciations: narration?.pronunciations ?? {},
      } satisfies Every<BrandNarration>,
      playbook: {
        channelName: playbook?.channelName ?? "",
        channelUrl: playbook?.channelUrl ?? "",
        ...(Object.fromEntries(PLAYBOOK_KEYS.map((key) => [key, playbook?.[key] ?? ""])) as Record<PlaybookKey, string>),
        mix: { dialogueSeconds, breathingSeconds, pictures } satisfies Every<PlaybookMix>,
        music: { mediaId: playbook?.music?.mediaId ?? "", name: playbook?.music?.name ?? "", level: playbook?.music?.level ?? "quiet" } satisfies Every<PlaybookMusic>,
        graphics: { energy: graphicEnergy, pace, size, kinds: Object.fromEntries(GRAPHIC_KINDS.map((kind) => [kind, kinds?.[kind] ?? ""])) as Record<GraphicKind, string> } satisfies Every<PlaybookGraphics>,
        rules: (playbook?.rules ?? []).map((r) => ({ text: r.text, strength: r.strength, measure: { what: r.measure?.what ?? "", min: r.measure?.min ?? null, max: r.measure?.max ?? null } }) satisfies Every<Omit<DirectionRule, "id">>),
        lessons: (playbook?.lessons ?? []).map((l) => ({ text: l.text, example: l.example ?? "" }) satisfies Every<LessonNote>),
      } satisfies Every<BrandPlaybook>,
      thumbnails: {
        direction: thumbnails?.direction ?? "",
        prefer: (thumbnails?.prefer ?? []).map((p) => ({ id: p.id, name: p.name }) satisfies Every<BrandPattern>),
        avoid: (thumbnails?.avoid ?? []).map((p) => ({ id: p.id, name: p.name }) satisfies Every<BrandPattern>),
        kept: thumbnails?.kept ?? [],
        automatic: thumbnails?.automatic ?? false,
      } satisfies Every<BrandThumbnails>,
    } satisfies Every<BrandSettings>),
  };
}

export const brandFileText = (brand: BrandSettings): string => `${JSON.stringify(brandFile(brand), null, 2)}\n`;

/** The download's name: the brand's own, as far as a file name can hold it. */
export function brandFileName(name: string): string {
  const slug = name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "new"}-brand.json`;
}

export type BrandFileReading = { ok: true; brand: BrandSettings; leftOut: string[] } | { ok: false; problems: string[] };

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0);

/** `value` with every empty setting taken out, which is what empty means in the file. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutEmpty(v)] as const).filter(([, v]) => !isEmpty(v)));
}

const TEMPLATE = brandFile(DEFAULT_BRAND) as Json;

/** What is in `value` that the file has no place for, and groups that are not groups, in words. */
function misplaced(value: Json, template: Json, path = ""): string[] {
  return Object.entries(value).flatMap(([key, v]) => {
    const at = `${path}${key}`;
    if (!Object.hasOwn(template, key)) return [`"${at}" is not a brand setting. ${path ? `In ${path.slice(0, -1)} there are` : "A brand has"} ${Object.keys(template).filter((k) => k !== "help" && k !== "formatVersion").join(", ")}.`];
    const expected = template[key];
    if (!isObject(expected) || isEmpty(v)) return [];
    if (!isObject(v)) return [`${at} must be a group of settings in { }.`];
    return at === "narration.pronunciations" ? [] : misplaced(v, expected, `${at}.`);
  });
}

/** The settings `before` has that the file does not and the import changes, by their names in the file. */
function missing(before: Json, file: Json, result: Json, path = ""): string[] {
  return Object.entries(before).flatMap(([key, v]) => {
    const now = result[key];
    if (!Object.hasOwn(file, key)) return JSON.stringify(v) === JSON.stringify(now) ? [] : [`${path}${key}`];
    const given = file[key];
    return isObject(v) && isObject(given) ? missing(v, given, isObject(now) ? now : {}, `${path}${key}.`) : [];
  });
}

const isLine = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.trim().length <= max && !/[\p{Cc}\u2028\u2029]/u.test(v.trim());
const HEX = /^#[0-9a-fA-F]{6}$/;
/** A file this CreatorBrio serves: never another site's, and never a path out of the uploads. */
const UPLOAD = /^\/uploads\/(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/**
 * The brand in a file's text, or everything that is wrong with it. `before` is
 * the brand the import replaces; `leftOut` names what it has set and the file
 * does not, so that nothing goes without a word.
 */
export function readBrandFile(text: string, before: BrandSettings = DEFAULT_BRAND): BrandFileReading {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { ok: false, problems: [`It is not valid JSON: ${error instanceof Error ? error.message : "it could not be read"}`] };
  }
  if (!isObject(raw) || raw.formatVersion === undefined) return { ok: false, problems: [`It is not a CreatorBrio brand file, which has "formatVersion": ${BRAND_FILE_VERSION}. Download one to start from.`] };
  if (raw.formatVersion !== BRAND_FILE_VERSION) return { ok: false, problems: [`Its formatVersion is ${JSON.stringify(raw.formatVersion)}, and this CreatorBrio reads version ${BRAND_FILE_VERSION}.`] };

  const problems = misplaced(raw, TEMPLATE);
  if (problems.length > 0) return { ok: false, problems };
  const file = withoutEmpty(raw) as Json;
  const refuse = (problem: string) => void problems.push(problem);

  if (file.name !== undefined && !isLine(file.name, BRAND_NAME_MAX)) refuse(`name must be one line of at most ${BRAND_NAME_MAX} characters.`);

  const colors = { ...DEFAULT_BRAND.colors, ...(file.colors as Partial<BrandColors> | undefined) };
  for (const [role, value] of Object.entries(colors)) if (typeof value !== "string" || !HEX.test(value)) refuse(`colors.${role} must be # and six digits, like #1A1A2E.`);
  const fonts = { ...DEFAULT_BRAND.fonts, ...(file.fonts as Partial<BrandFonts> | undefined) };
  for (const [role, value] of Object.entries(fonts)) if (!isLine(value, FONT_NAME_MAX)) refuse(`fonts.${role} must be the name of a font, like Inter.`);

  const customFonts = (file.customFonts ?? []) as CustomFont[];
  if (!Array.isArray(customFonts) || customFonts.some((f) => !isObject(f) || Object.keys(f).some((k) => k !== "name" && k !== "path") || !isLine(f.name, FONT_NAME_MAX) || typeof f.path !== "string" || !UPLOAD.test(f.path))) refuse('customFonts must be a list of { "name", "path" }, each path a font uploaded to this CreatorBrio, like /uploads/fonts/….woff2.');
  const logoPath = (file.logoPath ?? null) as string | null;
  if (logoPath !== null && (typeof logoPath !== "string" || !UPLOAD.test(logoPath))) refuse("logoPath must be an image uploaded to this CreatorBrio, like /uploads/….png, or null. Upload the logo on this screen instead.");
  const words = (file.styleKeywords ?? []) as string[];
  if (!Array.isArray(words) || words.some((w) => !isLine(w, STYLE_WORD_MAX))) refuse(`styleKeywords must be a list of words, each at most ${STYLE_WORD_MAX} characters.`);

  const narration = readNarration(file.narration as Json | undefined);
  if (typeof narration === "string") refuse(`${narration}.`);
  const playbook = readPlaybook((file.playbook ?? {}) as Json, refuse);
  const thumbnails = pickBrandThumbnails({ thumbnails: file.thumbnails ?? null });
  if (!thumbnails.ok) refuse(`${thumbnails.error}.`);
  if (problems.length > 0) return { ok: false, problems };

  const brand: BrandSettings = {
    name: ((file.name as string | undefined) ?? "").trim(),
    colors,
    fonts: { heading: fonts.heading.trim(), body: fonts.body.trim() },
    customFonts: customFonts.map((f) => ({ name: f.name.trim(), path: f.path })),
    logoPath,
    styleKeywords: [...new Set(words.map((w) => w.trim()))],
    ...(narration ? { narration: narration as BrandNarration } : {}),
    ...(Object.keys(playbook).length > 0 ? { playbook } : {}),
    ...(thumbnails.ok && thumbnails.thumbnails ? { thumbnails: thumbnails.thumbnails } : {}),
  };
  return { ok: true, brand, leftOut: missing(settingsIn(before), file, settingsIn(brand)) };
}

/** What is set in a brand, under its names in the file. Without a voice, the engine and model are only where a new one would start. */
function settingsIn(brand: BrandSettings): Json {
  const settings: Json = { ...brandFile(brand), formatVersion: null, help: null };
  if (!brand.narration) delete settings.narration;
  return withoutEmpty(settings) as Json;
}

/** The file's voice, undefined when it names none, or what is wrong with it. */
function readNarration(value: Json | undefined): BrandNarration | string | undefined {
  if (!value) return undefined;
  const { engine, model, ...rest } = value;
  if (rest.voiceId === undefined) {
    if (Object.keys(rest).length > 0) return `narration has settings but no voice: add its voiceId, or empty ${Object.keys(rest).join(", ")}`;
    // An engine and a model without a voice are where a voice would start. A wrong one is still a mistake to name.
    const start = engine === undefined && model === undefined ? { ok: true as const } : readBrandNarration({ engine: engine ?? "elevenlabs", ...(model === undefined ? {} : { model }), voiceId: "none" });
    return start.ok ? undefined : start.error;
  }
  const read = readBrandNarration(value);
  return read.ok ? read.narration : read.error;
}

/** The file's playbook with its lessons, naming each part by its name in the file. */
function readPlaybook(value: Json, refuse: (problem: string) => void): NonNullable<BrandSettings["playbook"]> {
  const { lessons, music, rules, ...parts } = value;
  // The file has no ids; a rule's place in it is enough.
  if (Array.isArray(rules)) parts.rules = rules.map((r, i) => (isObject(r) ? { ...r, id: `rule-${i + 1}` } : r));
  else if (rules !== undefined) parts.rules = rules;
  // A level without a file is where music would start, as in an empty file.
  if (isObject(music) && music.mediaId !== undefined) parts.music = music;
  else if (isObject(music) && typeof music.name === "string" && music.name.trim() !== "") refuse("playbook.music has a name but no mediaId: choose the file on the Brands screen after the import, and empty name.");
  let wrong = false;
  for (const key of PLAYBOOK_KEYS) {
    const part = parts[key];
    if (part === undefined) continue;
    const length = typeof part === "string" ? part.trim().length : null;
    if (length !== null && length <= maxOf(key)) continue;
    wrong = true;
    refuse(length === null ? `playbook.${key} must be text.` : `playbook.${key} is ${length.toLocaleString("en-US")} characters, and may have at most ${maxOf(key).toLocaleString("en-US")}.`);
  }
  const picked = pickBrandPlaybook({ playbook: parts });
  if (!picked.ok && !wrong) refuse(`${picked.error}.`);
  const kept = pickBrandLessons({ lessons: lessons ?? [] });
  if (!kept.ok) refuse(`playbook.lessons: ${kept.error}.`);
  return { ...(picked.ok ? picked.playbook : {}), ...(kept.ok && kept.lessons?.length ? { lessons: kept.lessons } : {}) };
}

/** What an imported brand holds that the form has no field for, in words, so a review misses nothing. */
export function withoutAField(brand: BrandSettings): string[] {
  const words = Object.entries(brand.narration?.pronunciations ?? {}).map(([word, said]) => `${word} as “${said}”`);
  const shift = brand.narration?.direction?.pitchShift;
  return [
    ...(words.length > 0 ? [`pronunciations: ${words.slice(0, 5).join(", ")}${words.length > 5 ? ` and ${words.length - 5} more` : ""}`] : []),
    ...(shift !== undefined ? [`a pitch shift of ${shift}`] : []),
    ...(brand.customFonts.length > 0 ? [`custom fonts: ${brand.customFonts.map((f) => f.name).join(", ")}`] : []),
  ];
}
