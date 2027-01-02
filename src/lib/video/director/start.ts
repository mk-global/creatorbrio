/** What a person asks for a video with: checked, and made into the production it asks for. */
import { getBrandById, getDefaultBrandId } from "@/lib/brand";
import { mixProblem, playbookSnapshot } from "@/lib/video-playbook";
import { voiceSnapshot } from "@/lib/video/narration/config";
import { checkProductionName, nameFromText, PRODUCTION_NAME_MAX } from "@/lib/video/studio/production-ids";
import { normalizeVideoInstruction, VIDEO_INSTRUCTION_MAX } from "@/lib/video/production/brief-limits";
import { readCollectionLibrary } from "@/lib/video/library/read-collection";
import { aimedSeconds, durationRange, leastRangeWidth, NEW_PRODUCTION_FORMATS, newDirectedProduction, rangeProblem, type NewProductionFormat, type SecondsRange } from "@/lib/video/production/new-production";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import type { Brand } from "@/types/brand";
import type { PlaybookMix, VideoPlaybook } from "@/types/playbook";
import type { Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import { isCollectionId } from "@/lib/video/library/collection-id";
import type { ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure } from "@/lib/video/production/api/http";
import { defaultNarrationCharacters, MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "./limits";

/** Control characters other than the line break, which an instruction keeps (#498). */
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;

const invalid = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

const NARRATION_RULE = `narrationCharacters must be a whole number of characters from 1 to ${MAX_NARRATION_CHARACTERS}`;

const validNarrationCharacters = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= MAX_NARRATION_CHARACTERS;

/** The instruction as the brief stores it (#498), by `normalizeVideoInstruction`: up to `VIDEO_INSTRUCTION_MAX` characters. */
export function normalizeInstruction(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("instruction must be text");
  const text = normalizeVideoInstruction(raw);
  if (text.length === 0) throw invalid("say what the video should be about");
  if (text.length > VIDEO_INSTRUCTION_MAX) throw invalid(`the instruction can be at most ${VIDEO_INSTRUCTION_MAX.toLocaleString("en-US")} characters`);
  if (CONTROL.test(text)) throw invalid("the instruction contains characters that cannot be stored");
  return text;
}

/** The shortest and longest length sent with a start (#558), by `rangeProblem`: exactly `{ min, max }`, around the length it came with. */
function durationBounds(raw: unknown, format: NewProductionFormat, seconds: number | undefined): SecondsRange {
  if (seconds === undefined) throw invalid("durationRange can be sent only with durationSeconds");
  const v = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (Object.keys(v).some((k) => k !== "min" && k !== "max") || !Number.isSafeInteger(v.min) || !Number.isSafeInteger(v.max)) {
    throw invalid("durationRange must be { min, max } in whole seconds");
  }
  const bounds = { min: v.min as number, max: v.max as number };
  const problem = rangeProblem(format, seconds, bounds);
  const ask = durationRange(format);
  if (problem === "format") throw invalid(`durationRange must be from ${ask.min} to ${ask.max} seconds for this format`);
  if (problem === "length") throw invalid("durationRange must hold durationSeconds: min at most it, max at least it");
  if (problem === "narrow") throw invalid(`durationRange must leave at least ${leastRangeWidth(seconds)} seconds between min and max for this length`);
  return bounds;
}

/** What a start may say of a video (#622). */
export const START_FIELDS = ["brandId", "budgetUsd", "durationSeconds", "durationRange", "narrationCharacters", "narration", "collectionId", "mediaIds", "title", "voice", "playbook", "mix"] as const;

export interface PreparedStart {
  document: Production;
  brand: Brand;
  format: NewProductionFormat;
  instruction: string;
  budgetUsd?: number;
  /** The longest it may be expected to run, in seconds. */
  length: number;
  narrationCharacters?: number;
  /** The footage it is made from: `mediaIds` only when the person chose some of the collection's. */
  source: { collectionId: string; library: SourceLibrary; chosen: string[]; mediaIds: string[] | null } | null;
}

/** Checks a start and makes the production it asks for, which nothing stores yet. */
export async function prepareStart(ctx: ApiContext, fields: Record<string, unknown>): Promise<PreparedStart> {
  const instruction = normalizeInstruction(fields.instruction);
  if (typeof fields.format !== "string" || !Object.prototype.hasOwnProperty.call(NEW_PRODUCTION_FORMATS, fields.format)) {
    throw invalid(`format must be one of: ${Object.keys(NEW_PRODUCTION_FORMATS).join(", ")}`);
  }
  const brandId = fields.brandId === undefined ? await getDefaultBrandId() : fields.brandId;
  const brand = typeof brandId === "string" ? await getBrandById(brandId) : null;
  if (!brand) throw invalid("brandId must name one of your brands");
  const budget = fields.budgetUsd;
  if (budget !== undefined && (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || budget > MAX_BUDGET_USD)) {
    throw invalid(`budgetUsd must be more than 0 and at most ${MAX_BUDGET_USD}`);
  }
  // No narration cap is the person's choice of a silent video (#348); `narration: true` without one takes the cap derived from the length (#498).
  const explicitCharacters = fields.narrationCharacters;
  if (explicitCharacters !== undefined && !validNarrationCharacters(explicitCharacters)) throw invalid(NARRATION_RULE);
  if (fields.narration !== undefined && typeof fields.narration !== "boolean") throw invalid("narration must be true or false");
  if (fields.narration === false && explicitCharacters !== undefined) throw invalid("narrationCharacters cannot be sent with narration turned off");
  // A voice for this video (#502): only the local engine, which charges nothing, so nothing sent here can turn a paid engine on.
  let localVoice: string | null = null;
  if (fields.voice !== undefined) {
    const v = fields.voice as { engine?: unknown; voiceId?: unknown } | null;
    const keys = v !== null && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : null;
    if (!keys || keys.some((k) => k !== "engine" && k !== "voiceId") || v!.engine !== "local" || typeof v!.voiceId !== "string" || !ID_PATTERN.test(v!.voiceId)) {
      throw invalid("voice must be { engine: \"local\", voiceId } with a voice identifier of letters, digits, '-' or '_' (at most 64 characters)");
    }
    if (fields.narration === false) throw invalid("voice cannot be sent with narration turned off");
    localVoice = v!.voiceId as string;
  }
  // A working title names the production (#498); without one, the name is made from the instruction as before.
  let title: string | null = null;
  if (fields.title !== undefined) {
    const checked = typeof fields.title === "string" ? checkProductionName(fields.title) : null;
    if (!checked?.ok) throw invalid(`title must be one line of 1 to ${PRODUCTION_NAME_MAX} characters`);
    title = checked.name;
  }

  // The brand's Video Playbook is copied into the brief unless the person leaves it out of this video (#512).
  if (fields.playbook !== undefined && typeof fields.playbook !== "boolean") throw invalid("playbook must be true or false");
  let playbook: VideoPlaybook | null = fields.playbook === false ? null : playbookSnapshot(brand.playbook);
  // A balance for this video only (#514) takes the place of the whole mix in the video's own copy. The brand is never
  // changed, and a video without a playbook gets one that holds nothing else.
  if (fields.mix === null) {
    if (playbook?.mix) {
      const { mix: _mix, ...rest } = playbook;
      void _mix;
      playbook = rest;
    }
  } else if (fields.mix !== undefined) {
    const problem = mixProblem(fields.mix);
    if (problem) throw invalid(`mix: ${problem}`);
    if (fields.collectionId === undefined) throw invalid("mix can be sent only with a collectionId");
    playbook = { ...playbook, mix: fields.mix as PlaybookMix };
  }

  const format = fields.format as NewProductionFormat;
  const range = durationRange(format);
  const seconds = fields.durationSeconds;
  if (seconds !== undefined && (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < range.min || seconds > range.max)) {
    throw invalid(`durationSeconds must be a whole number of seconds from ${range.min} to ${range.max} for this format`);
  }
  const bounds = fields.durationRange === undefined ? null : durationBounds(fields.durationRange, format, seconds as number | undefined);
  // A video no length was asked for keeps the format's own target, so its allowance covers the longest of that.
  const length = seconds === undefined ? NEW_PRODUCTION_FORMATS[format].targetDurationMs.max / 1000 : aimedSeconds(seconds as number, bounds);
  const narrationCharacters = explicitCharacters ?? (fields.narration === true ? defaultNarrationCharacters(length) : undefined);

  // A run made from a source collection (#471): the collection must exist, and the library must hold the analysis of at least one of its media.
  const collectionId = fields.collectionId;
  let mediaIds: string[] | null = null;
  let source: PreparedStart["source"] = null;
  const productionId = ctx.newId("auto");
  // The brand's narration default becomes the production's own voice, fixed from here on (#347); a local voice chosen
  // for this video takes its place, keeping the brand's pronunciations, its words, and nothing tuned for another voice (#502).
  const voice = localVoice === null ? voiceSnapshot(brand.narration) : voiceSnapshot({ engine: "local", voiceId: localVoice, ...(brand.narration?.pronunciations ? { pronunciations: brand.narration.pronunciations } : {}) });
  const document = newDirectedProduction({ id: productionId, name: title ?? nameFromText(instruction), at: ctx.now(), format, brandId: brand.id, instruction, voice, playbook, ...(seconds === undefined ? {} : { durationSeconds: seconds as number }), ...(bounds ? { durationRange: bounds } : {}), ...(collectionId === undefined ? {} : { fromCollection: true }) });
  if (collectionId !== undefined) {
    if (!isCollectionId(collectionId)) throw invalid("collectionId must name one of your source collections");
    const library = await readCollectionLibrary(ctx.media, collectionId);
    const collection = library.collection(collectionId);
    if (!collection) throw invalid("collectionId must name one of your source collections");
    // Footage on a drive that is away has no analysis to read either; it is said as what it is (#505).
    const chosen = Array.isArray(fields.mediaIds) ? collection.mediaIds.filter((m) => (fields.mediaIds as unknown[]).includes(m)) : collection.mediaIds;
    if ((await ctx.media.unreachable(chosen)).size > 0) throw new HttpFailure(errorResponse(409, { code: "source_unavailable", message: "the chosen footage cannot be reached; connect its drive, then start again" }));
    if (!collection.mediaIds.some((mediaId) => library.analysis(mediaId) !== null)) throw invalid("the source collection has no transcribed media yet; start once at least one of its media is transcribed");
    // The media a run is scoped to (#498): some of the collection's own, each transcribed, none twice.
    if (fields.mediaIds !== undefined) {
      const ids = fields.mediaIds;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > collection.mediaIds.length || new Set(ids).size !== ids.length || !ids.every((m) => typeof m === "string" && collection.mediaIds.includes(m))) {
        throw invalid("mediaIds must name media of the source collection, each once");
      }
      if (!ids.every((m) => library.analysis(m as string) !== null)) throw invalid("mediaIds must name transcribed media; start once each chosen media is transcribed");
      mediaIds = ids as string[];
    }
    source = { collectionId, library, chosen, mediaIds };
  } else if (fields.mediaIds !== undefined) throw invalid("mediaIds can be sent only with a collectionId");
  return { document, brand, format, instruction, ...(budget === undefined ? {} : { budgetUsd: budget as number }), length, ...(narrationCharacters === undefined ? {} : { narrationCharacters }), source };
}
