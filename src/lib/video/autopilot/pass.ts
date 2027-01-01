/**
 * One reconcile pass (#283, under #278): decide, for every step of the
 * walking skeleton, whether its recorded evidence still holds, run only the
 * steps whose inputs changed or whose output is missing, and commit what they
 * produce in one short service run per phase.
 *
 * Rules (docs/architecture/video-autopilot.md):
 * - A step is reused only when a succeeded record has the same fingerprint and
 *   the output it recorded is still what the production holds.
 * - Output present with no matching record (a person's work, an edit, or a
 *   lost ledger) is verified, recorded and never regenerated.
 * - A hand-edited (diverged) realization is never re-realized; when its
 *   inputs changed since, that is a material finding naming the scene.
 * - Model calls and renders happen outside any run, so a person's edits are
 *   refused only while a short commit section holds the production.
 * - Nothing commits after a person's undo, redo, label restore or recovery
 *   until they continue (a forward edit, or Continue).
 *
 * Parts one to four (#297 to #300) make the whole pass; the rules document
 * arrives with the controller, and nothing in the app starts a pass yet.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";

import type { DraftLook } from "@/lib/video/assistant/editor";
import { ASSISTANT_MODEL, lookLimits, DIRECT_CAP_USD, WATCH_CAP_USD, type DraftReview, type LookLimits } from "@/lib/video/assistant/types";
import { loudnessOf, picturesShown } from "@/lib/video/assistant/watch";
import { DRAFT_VERSION } from "@/lib/video/render/draft";
import { LAST_FILE, lastFacts, MEASURED_BY, takenBack, type LastFact, type Unmeasured } from "./last-file";
import { AUTO_LABEL_PREFIX, heldBy, isGoingBack, picturesKept, type ProductionOp, type ScopeTarget } from "@/lib/video/production/changes";
import { CAPTIONS as CAPTION_CAP, BACKGROUND_GENERATOR, BACKGROUND_LABEL, TITLE_CARD, backgroundInput, backgroundMediaId, inTheWay, inTheWayFinding, layoutOps, ownedClips, realizeBlockers, realizeOps, realizedAsDesired, MOMENT_EDGE_MS, sceneMs, strayGraphics, clipsTakenFirst, writeBackground, desiredClips, FOOTAGE_PIECE_MS, footagePieces, framesFor, groundOf, roomForLabel, shownLabel, type SceneFootage } from "./materialize";
import { playbookFacts, withPlaybookJudgeRule, withPlaybookRule } from "@/lib/video-playbook";
import { footageCandidates, snapRange } from "@/lib/video/library/composition";
import { DEFAULT_FOCUS, framingFor, type PictureSize, type StillMove } from "@/lib/video/still-motion";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import { FORBIDDEN_TEXT, textLength } from "@/lib/video/capabilities/params";
import { FilmLooks, keptClear, type FilmMeasurer } from "@/lib/video/media/blank-picture";
import type { FilmCue, FilmHearing } from "@/lib/video/media/film-hearing";
import { clearestMoment, measureBlur, stretchAround, type FrameMeasurer } from "./held-frames";
import { aroundEvidence, asideRanges, candidatesPerLine, chosenFilm, editorCandidates, FOOTAGE_CHOICE_VERSION, FOOTAGE_EDITOR_SCHEMA, FOOTAGE_EDITOR_SYSTEM_PROMPT, FOOTAGE_SEARCH_SCHEMA, FOOTAGE_SEARCH_SYSTEM_PROMPT, footageCalls, footageCuts, footageEditorInput, footageSearchInput, inTurn, isFootageWords, isLineFootage, offeredPictures, parseFootageChoice, parseFootageSearch, picturesOf, roomForNotes, shotLasts, shotsAround, stillsWish, titleRanges, type ChosenMoment, type FootageScene, type LineFootage } from "./footage-choice";
import type { MomentFinder } from "@/lib/video/library/understanding/find";
import { eventsOffered, picturesIn, picturesOffered, type AloneIn, type OfferedPicture } from "./graphics-pictures";
import { aloneAmong, shotsOnScreen, shotsSeen, timesAlone } from "./people-on-screen";
import { notShownFinding, placeGraphics, plannedIn, reachOf, shownGraphics, type GraphicsLayout, type PeopleSeen, type SaidLine } from "./graphics-layout";
import { asOfferedAll, graphicsCheckInput, GRAPHICS_CHECK_BY_SHOT_PROMPT, GRAPHICS_CHECK_SCHEMA, GRAPHICS_CHECK_SYSTEM_PROMPT, GRAPHICS_CHOICE_VERSION, GRAPHICS_EDITOR_BY_SHOT_PROMPT, GRAPHICS_EDITOR_SCHEMA, GRAPHICS_ONLY_ADDENDUM, WISHED_GRAPHICS_ADDENDUM, GRAPHICS_EDITOR_SYSTEM_PROMPT, graphicsEditorInput, graphicsInReach, onScreen, parseGraphicsCheck, parseGraphicsChoice, type CitedClaim, type GraphicsRequest, type GraphicsScene, type GraphicVerdict, type OfferedGraphic, type ProposedGraphic } from "./graphics-choice";
import { filmChangedFinding, isGraphicsRecord, leftBehind, notPassed, plannedEntry, planGraphics, withChosen, withGivenBack, withTheirChanges, wishesOn, wishesRefused, wishRefusedFinding, wordsKeptFinding, type GraphicsPlan, type GraphicsRecord } from "./graphics-plan";
import { judgeGraphic, offeredGraphics, shapesShown } from "./graphics-rules";
import { imagesOf } from "@/lib/video/motion/design";
import { besideFilm, filmStyle, type FilmStyle, lookBesideFilm } from "@/lib/video/motion/film-look";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { drawnWords } from "@/lib/video/motion/measure";
import { twoEvents } from "@/lib/video/motion/starters/two-events";
import { canonicalJson } from "@/lib/video/production/changes/realization";
import { fillTime, layoutPictures, lineTimes, shotRanges, wordTimes, type PictureLayout, type SceneShot, type ShownPicture } from "./picture-layout";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { captionSpans, CHECK_POLICY, checkRender, checkScene, filmSpans, RENDER_VALIDATOR, RENDER_VERSION_ACCEPTED, SCENE_VALIDATOR, sceneMiddles, settledByPerson, type RenderEvidence } from "./checks";
import { changedInputs, clipSlice, digest, fingerprint, productionSlice, sceneSlice } from "./fingerprint";
import { remainingNarrationCharacters, remainingUsd, type KeptTake, type Ledger } from "./ledger";
import { expectedCharacters, FAINT_FILM_SOUND, FILM_SOUND_NOT_READ, hasQuotedLine, isNarratorLine, earlierNarrateInputs, JOIN_HEARD_MS, joinOf, joinTailMs, narrateInputs, narrationFile, narrationLabel, narratedWords, narrationText, NARRATION_GENERATOR, NO_FILM_SHOWN, NO_FILM_SOUND, sectionDirection, spokenLines, takeTranscript, textSent, voiceToFix, writeNarration, type SceneNarration } from "./narration";
import { expectedLengthFinding, expectedNarratedMs, lengthFinding, lengthsAllowed, madeTo, scenesMs, shorterLength, stillAccepted, takenFurther } from "./narration-length";
import { MAX_WORD_DIFFERENCE, NARRATION_CHECK, wordDifference, type Transcriber } from "./narration-check";
import { DEFAULT_NARRATION_MODELS, defaultEngine, LOCAL_ENGINE_ENV, NARRATION_ENGINE_CHARGES, requestChanges, voiceSnapshot, type NarrationInstallation } from "@/lib/video/narration/config";
import { ELEVENLABS_DIALOGUE_VERSION } from "@/lib/video/narration/elevenlabs";
import { NarrationError, type NarrationEngine, type NarrationTake, type SectionDirection } from "@/lib/video/narration/types";
import { wordsOf } from "@/lib/video/narration/transcripts";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { OUTLINE_SCHEMA, OUTLINE_SYSTEM_PROMPT, outlineInput, outlineOps, parseOutline } from "./outline";
import { grownCapUsd, type ModelRole, type ModelRuntime } from "./runtime";
import { ProductionService } from "./service";
import type { AttemptRecord, Finding, ReconcileReport, ReportStep, RunRecord, StepKind, StepRecord } from "./types";
import { profileFor } from "@/lib/video/render/profile";
import { candidatePages, MAX_RESEARCH_LINKS, selectPages, untilAborted } from "@/lib/research/run";
import { searchQuery, type SearchOutcome, type SearchProvider } from "@/lib/research/search";
import { textHash } from "@/lib/research/synthesis";
import { findSourceLinks, retrieveLinks, withoutSourceLinks, type SourceOutcome } from "@/lib/source-retrieval";
import { claimBasis, currentVerification, lineNarratable, narratableClaimIds, needsVerification } from "@/lib/video/production/claims";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { directsCut, sceneCaption, sceneCaptionSource, type TakeWord } from "@/lib/video/production/narration";
import { scriptShape } from "./script-limits";
import { HEARD_DIALOGUE_LIMITS, correctionInput, isLineRevision, isScriptProposal, lineDigest, narratableClaims, parseScript, proposedLines, SCRIPT_PROMPT_VERSION, SCRIPT_SCHEMA, shapedPrompt, shapedSchema, SCRIPT_SYSTEM_PROMPT, scriptBudget, scriptInput, scriptOps, type LinePicture, type NarratableClaim, type ScriptBudget, type ScriptLineProposal, type ScriptProposal } from "./script";
import { settleFilm } from "./script-film";
import type { Correction } from "@/lib/video/assistant/lasted";
import { captionFits, shownWords } from "./caption-words";
import { claimsOf, parseSourceScript, quotedSpan, resolveEvidence, sourceOffer, sourceScriptInput, sourceScriptInputs, sourceScriptPrompt, SOURCE_SCRIPT_BEFORE_SPACE, SOURCE_SCRIPT_PROMPT_VERSION, SOURCE_SCRIPT_SCHEMA, type SourceOffer } from "./source-script";
import { isStoryNotes, materialNotes, parseStoryNotes, STORY_REWRITE_VERSION, storyEditorPrompt, storyReviewInput, storyReviewSchema, storyReviewVersion, storyRewriteInput, storyRewritePrompt, storySeconds, type StoryNote } from "./story-review";
import { expectedSceneMs, speechMs } from "./scene-length";
import { DEFAULT_RATE, measuredRate, type VoiceRate } from "./voice-rate";
import { automaticMayRevise, citesOf, isWrittenLine, judgeLine, LINE_WRITERS, lineMemories, linksDigest, memoryOutputs, type ClaimBases, type LineMemory } from "./line-memory";
import { parseRevision, REVISE_PROMPT_VERSION, REVISE_SCHEMA, REVISE_SYSTEM_PROMPT, reviseInput, SOURCE_REVISE_PROMPT_VERSION, SOURCE_REVISE_SYSTEM_PROMPT } from "./revise";
import { chapterViews, CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT, CORRECTS_ONLY_PROMPT_VERSION, CRITIC_SCHEMA, CRITIC_SYSTEM_PROMPT, criticInput, EDITORIAL_PROMPT_VERSION, EDITORIAL_RUBRIC_VERSION, editorialPromptVersion, editorialRubricVersion, previousEditorialPromptVersions, SOURCE_EDITORIAL_PROMPT_VERSION, INTERPRETATION_RUBRIC_VERSION, failsClosed, isStoredFindings, keepsOrder, MAX_REPAIR_ROUNDS, parseFindings, repairChanges, RUBRIC_ITEMS, SOURCE_CRITIC_SCHEMA, SOURCE_CRITIC_SYSTEM_PROMPT, SOURCE_RUBRIC_ITEMS, takenOn, type ChapterRepair, type ChapterView, type EditorialFinding, type RepairedLine } from "./editorial";
import { labelled as lineLabelled, canCommit, correctable, correctedBefore, CORRECTION_SCHEMA, CORRECTION_SYSTEM_PROMPT, correctionReport, isChapterRepair, linesWritten, parseCorrection, parseRepair, REPAIR_SCHEMA, REPAIR_SYSTEM_PROMPT, repairInput, repairOps, roomMs, sectionsOf, SOURCE_REPAIR_SYSTEM_PROMPT, tooLong, withoutOpenLines } from "./editorial-repair";
import { chunksByBlob, contextAround, isFootageSource, isSeenWindow, isStoredVerification, isTranscriptSource, locateQuote, MISSING_PLACE, parseVerdict, sameVerification, TRANSCRIPT_LAYOUT_VERSION, transcriptWindow, unsupportedWithoutPassages, verificationOf, VERIFY_CONCURRENCY, VERIFY_PROMPT_VERSION, VERIFY_RUBRIC_VERSION, VERIFY_SCHEMA, verifierPrompt, verifyInput, evidenceSpan, type LocatedPassage, type MissingFrom, type TranscriptWindows } from "./verification";
import { fit, hasResearch, isResearchProposal, parseResearch, RESEARCH_PROMPT_VERSION, RESEARCH_SCHEMA, RESEARCHER_SYSTEM_PROMPT, researchInput, researchOps, SEARCH_CAP_USD, storableUrl, type ResearchProposal } from "./research";
import { briefPart, collectionTexts, MAX_TREATED_CLAIMS, parseSourceResearch, readFound, readWhole, SOURCE_RESEARCH_SCHEMA, TREATED_RESEARCH_SCHEMA, sourceResearcherPrompt, sourceResearchInputs, unreadRecord, type SeenDocument, type SourceReading, type Watched } from "./source-research";
import { FIND_FOOTAGE_SCHEMA, FIND_FOOTAGE_SYSTEM_PROMPT, FIND_FOOTAGE_VERSION, findFootageInput, footageCandidatesFor, isFootagePlan, isFoundFootage, parseFootagePlan, parseFoundFootage, PLAN_FOOTAGE_SCHEMA, PLAN_FOOTAGE_SYSTEM_PROMPT, planFootageInput, READS_MOMENTS, type FoundScene } from "./find-footage";
import { argumentNote, IDEA_SCHEMA, IDEA_SYSTEM_PROMPT, isChosenIdea, isTreatment, LISTENER_GRAPHICS_ADDENDUM, momentsToRead, parseIdea, parseTreatment, readingOrder, TREATMENT_GRAPHICS_ADDENDUM, TREATMENT_SCHEMA, TREATMENT_SYSTEM_PROMPT, TREATMENT_VERSION, treatmentInput, treatmentPart, type Treatment } from "./treatment";
import { CRAFT_TREATMENT_VERSION, craftIdeaPrompt, craftIdeaSchema, craftTreatmentPrompt, craftTreatmentSchema, storyRoom } from "./treatment-craft";
import { craftClaims, craftResearcherPrompt, craftResearchSchema, joinedResearch, readForTreatment, supportReading } from "./treatment-reading";
import { isRemembered, notesIn, REMEMBERED_VERSION, withRememberedRule } from "./remembered";
import { accountTitle } from "./who-is-who";
import { CRAFT_SCRIPT_SCHEMA, CRAFT_SCRIPT_VERSION, craftScriptPrompt } from "./script-craft";
import { asksRewrite, countedPart, CRAFT_REVIEW_VERSION, craftStoryEditorPrompt, namedPeople } from "./story-review-craft";
import { arguesPart, askedSupport, chapterClaims, CRAFT_CORRECTION_SCHEMA, CRAFT_CORRECTION_SYSTEM_PROMPT, CRAFT_CORRECTS_VERSION, CRAFT_CRITIC_SCHEMA, CRAFT_CRITIC_SYSTEM_PROMPT, isBoughtCorrection, settledCorrections, SUPPORT_CHARS, supportPart, type BoughtCorrection } from "./editorial-craft";
import { isSeenSource, SEEN_LAYOUT_VERSION, SeenNotes, seenRange, seenTitle, withSeenRule, type SeenMoment } from "./seen";
import type { ResearchSource } from "@/types/research";
import type { MediaAnalysis, Shot, SourceLibrary, TranscriptChunk } from "@/types/source-library";
import { LIMITS } from "@/lib/video/production/limits";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { GRAPHIC_KINDS } from "@/types/playbook";
import { CLAIM_VERDICTS, PRODUCTION_STAGES, type Claim, type ClaimVerification, type Clip, type FilmSound, type Keyframe, type NarrationEngineName, type PlannedGraphic, type Production, type ProductionStage, type Rect, type Scene, type SourceRange, type VideoMusic, type VoiceSettings } from "@/types/production";
import type { Brand, BrandNarration } from "@/types/brand";
import { printedDuring, type MomentIndex } from "@/lib/video/library/understanding/moment-index";
import type { LoadedProduction } from "@/lib/video/production/store/store";
import { captionTexts } from "@/lib/video/production/caption-source";
import { after, before, BLOW_BEFORE_US, isFilmCut, isMusic, leadIn, levelFor, momentEdges, trailOut, voiceDown, type FilmCut } from "./film-cut";
import { AROUND_US, quotationEdges } from "./film-edges";
import { filmGain, releaseHolds, voiceSpans } from "./film-sound";
import { filmWordsFingerprint, keptFilmWords, libraryOf, readFilmWords, stretchesToRead } from "./film-words-read";
import { episodeNamer, type SceneLabel } from "./episode-labels";
import { episodeNamerByRun } from "./episode-runs";
import { withTurns } from "./film-turns";
import { unfitFilms, WORD_EDITOR_SCHEMA, WORD_EDITOR_SYSTEM_PROMPT, WORD_EDITOR_VERSION } from "./word-editor";
import { filmOnWords, WORD_LAYOUT_VERSION } from "./word-layout";
import { graphicBasis } from "@/lib/video/production/planned-graphics";
import { afterWordsMs, DEFAULT_DIRECTION, DEFAULT_ROOM, directionOf, holdOf, momentOf, pausesOf, quotedFilm, roomOf, withPinned, wordsHeard, wordsSaid } from "./scene-cut";
import { mediaLabel, musicByHand } from "@/lib/video/studio/media-placement";
import { musicOps, musicStretches, USUAL_VOICE_LUFS } from "./music";
import { freeStretches, roomUnder, songRanges, type FreeStretch, type Heard, type RoomBed } from "./room-tone";
import { earlierScenes, sameSubject, spansFrom, spansKept, spansText } from "./earlier-work";
import { cutsCleanly, piecesUs, quietIn, takePieces, withHeardEnd, wordsInPieces, type Quiet, type WordSpan } from "./take-pieces";

/** A treatment settled for a run (#585): its step, the length asked for then, as a digest, and how many of the collection's videos it was chosen from. */
interface SettledTreatment {
  treatment: Treatment;
  fingerprint: string;
  target: string;
  watched: number;
  collection: number;
}

const settledIn = (step: StepRecord | null): SettledTreatment | null =>
  step?.status === "succeeded" && isTreatment(step.proposal) ? { treatment: step.proposal, fingerprint: step.fingerprint, target: step.inputs.target, watched: Number(step.outputs.watched), collection: Number(step.outputs.collection) } : null;

/** Whether a locked scene shows this script line, which then cannot change (the engine refuses it, #372). */
function lockedScriptLine(doc: Production, lineId: string): boolean {
  return (doc.storyboard?.scenes ?? []).some((s) => s.status === "locked" && s.scriptLineIds.includes(lineId));
}

/** How long a picture held under narration is there before it is moved in on, at least, in seconds. */
const LEAST_MOVE_SECONDS = 2;

/** The film a scene's footage shows, held frames as the moment they hold. */
const filmOf = (footage: SceneFootage): SourceRange[] => (footage.kind === "footage" ? footage.pieces : footage.kind === "shots" ? shotRanges(footage.shots) : [footage.source]);

/** The videos a scene's footage plays, by picture or by sound (#582). */
const mediaOf = (footage: SceneFootage): string[] => [...filmOf(footage).map((r) => r.mediaId), ...(footage.kind === "shots" && footage.room ? [footage.room.source.mediaId] : [])];

/** How the person settles a change under a line automatic production leaves alone: rewrite it, unless a locked scene shows it. */
function settleAdvice(doc: Production, lineId: string): string {
  return lockedScriptLine(doc, lineId) ? "the line stays as it is: a locked scene shows it, which cannot change unless you undo the lock or restore a version from before it" : "rewrite the line in the Outline to settle this";
}

/** What a stretch of film is cut with (#600), so a better way cuts it again. */
const FILM_CUT_VERSION = "film-cut@2";
const isVoiceLevel = (v: unknown): v is { lufs: number; downDb: number } => typeof v === "object" && v !== null && Number.isFinite((v as { lufs?: unknown }).lufs) && Number.isFinite((v as { downDb?: unknown }).downDb);
/** The room under a moment whose own sound is a song (#600); null when the film has none. */
const isMomentRoom = (v: unknown): v is { room: RoomBed | null } => typeof v === "object" && v !== null && "room" in v;

/** Model attempts allowed per step fingerprint, uncertain ones included. */
export const MAX_ATTEMPTS = 3;
/** Model calls are started only with at least this much budget left (and never below their role's whole per-call cap). */
export const MIN_CALL_USD = 0.02;
/** The name an earlier background the service made is kept under when the colours change. */
const EARLIER_BACKGROUND_LABEL = "Brand background (earlier)";
/** Automatic labels kept; older ones the service created are removed. */
export const AUTO_LABELS_RETAINED = 10;
const OUTLINE_PROMPT_VERSION = 1;
const RENDER_POLL_MS = 500;
/** How many held pictures are measured at once (#513). */
const FRAME_CONCURRENCY = 3;
/** How many pieces of film are measured at once, and how often a pass lays film out again to leave out what had no picture in it (#581). */
const FILM_CONCURRENCY = 4;
const FILM_ROUNDS = 6;
/** Held lines a finding quotes; the Outline marks every one. */
const HELD_LINES_NAMED = 5;
/** The shortest breath between two words that the steady sound does not begin again in, in seconds (#582). */
const BREATH_S = 0.1;
/** What the run says when a research attempt limit is reached, naming the part that failed. */
const RESEARCHER_EXHAUSTED = `the researcher's answers were not usable after ${MAX_ATTEMPTS} tries; change the instruction to try again`;
const SEARCH_EXHAUSTED = `web search found no pages research could read after ${MAX_ATTEMPTS} tries; start a new production with a link to a source in its instruction`;
/** Resume reads the same stored proposal again, so the message names what does get past it. */
const SCRIPT_RETRY = "start a new production to write it again, or change the instruction or the target length through the Production API and then press Resume";
const STORED_SCRIPT_INVALID = `the stored script is not valid, so Resume would stop here again; ${SCRIPT_RETRY}`;
/** A run made from a source collection researches only that collection: with no library to read it from, it waits for the person. */
const NO_SOURCE_LIBRARY = "this run researches a source collection, but no source library is available to read it from; Resume once the library is set up";
const NO_SOURCE_LIBRARY_SCRIPT = "this run writes its script from a source collection, but no source library is available to read it from; Resume once the library is set up";
const NO_SOURCE_COLLECTION_SCRIPT = "this run writes its script from a source collection that is no longer in the source library; Resume once the collection is back";
/** A run made from a source collection reviews, repairs and revises its lines with the transcript around each observation's quotes (#482). */
const NO_SOURCE_LIBRARY_EDITORIAL = "this run reviews and revises its script against its source collection's transcript, but no source library is available to read it from; Resume once the library is set up";
/** The same for claims and scenes that rest on what is seen (#537), when the notes of a video they are about cannot be read. */
const NO_NOTES = "this video rests on what is seen in its source collection, and the notes of a film it draws on cannot be read now; Resume once they can";
/** Why no footage is chosen when every watched moment is on screen already, a title, or like nothing the lines are searched with (#536). */
const FOOTAGE_NONE_LEFT = "there is no footage left to choose from";
/** How often a draft written from a treatment is rewritten while its story editor finds something material (#585). */
const TREATED_REWRITES = 2;
const FIND_EXHAUSTED = `the footage was searched ${MAX_ATTEMPTS} times without a usable answer; start a new production, perhaps with a clearer instruction`;
const FOOTAGE_EXHAUSTED = `the choice of footage was tried ${MAX_ATTEMPTS} times without a usable answer`;
const GRAPHICS_EXHAUSTED = `the choice of motion graphics was tried ${MAX_ATTEMPTS} times without a usable answer`;
/** Why nobody is asked for motion graphics (#531): there is none to choose from, or no room to read any beside the script. */
const NO_GRAPHICS_TO_READ: ReadonlySet<string | null> = new Set(["the library has no motion graphic this video can use", "the script is too long to choose motion graphics for in one call"]);
const STORED_RESEARCH_INVALID = "the stored research proposal is not valid, so Resume would stop here again; start a new production to research again, or change the instruction through the Production API and then press Resume";
/**
 * What the person can do about a claim that could not be verified. The Studio does not edit claims; the Production API does, and a claim
 * whose text or evidence changed is a new claim to verify. A new production researches from its own instruction.
 */
const CLAIM_RETRY = "the Studio cannot edit claims, but changing a claim's text or evidence through the Production API verifies it again, and a new production researches again";

export interface PassDeps {
  service: ProductionService;
  ledger: Ledger;
  runtime: ModelRuntime;
  brand: { name: string; colors: { primary?: string; secondary?: string } | null; narration?: BrandNarration; /** The look motion graphics take (#531). */ look?: Pick<Brand, "colors" | "fonts"> };
  signal: AbortSignal;
  now: () => string;
  log: (event: string, fields: Record<string, unknown>) => void;
  /** How often a render job is read while waiting for it. */
  pollMs?: number;
  /** Probes the rendered file; the FFmpeg-based check unless a test replaces it. */
  checkRender?: (evidence: RenderEvidence, signal?: AbortSignal) => Promise<Finding[]>;
  /** The web searches research tries, in order (#343); none means research reads only the person's links. */
  search?: () => SearchProvider[];
  /** Reads pages through the source-retrieval boundary; replaced by tests. */
  retrieve?: (urls: string[]) => Promise<SourceOutcome[]>;
  /** Narration (#348): the engines set up (never a key), the engine for a name and the check's transcriber; absent, a capped run is made silent. */
  narration?: { installation: NarrationInstallation; engine: (name: NarrationEngineName) => NarrationEngine; transcriber: Transcriber; /** A voice of the local engine to speak a draft with (#584); null when it offers none. */ draftVoice?: () => Promise<string | null> };
  /** The source library (C1 of #403) a run made from a source collection researches (#407); a run without a collection never reads it. */
  library?: SourceLibrary;
  /** Listens to the films and reads their own subtitles (#600); absent, a video is cut by its transcripts alone. */
  hearing?: FilmHearing;
  /** What the library has seen of its videos (#534), to choose footage by; absent, footage is taken near each scene's evidence. */
  moments?: Pick<MomentFinder, "holds">;
  /** The motion graphics library, to choose from for what the narrator says (#531); absent, none is chosen. */
  graphics?: () => Promise<LibraryGraphic[]>;
  /** Measures how blurred a preview file's frames are, to hold a clear one (#513); FFmpeg's unless a test replaces it. */
  measureFrames?: FrameMeasurer;
  /** Finds where film has no picture in it (#581), on its preview file; FFmpeg's unless a test replaces it. */
  measureFilm?: FilmMeasurer;
  /** Whether the pass follows an edit now (#556), made before it or while it runs: what it commits next is undone with the edit. */
  followsEdit?(last: "person" | "automatic" | null): boolean;
  /** Leaves the finished video to a later pass (#556): someone is editing, and a render holds up the next change. */
  deferRender?: boolean;
  /** Whether another edit is waiting for this pass to end; a render still being made is then out of date (#556). */
  superseded?: () => boolean;
  /** Watches the finished draft and improves it (#584); absent, a video is done once it is rendered. */
  watchDraft?: (look: DraftLook, signal: AbortSignal) => Promise<DraftReview>;
  /** Says in the conversation what was measured on the finished video (#603). */
  tellMeasured?: (facts: readonly string[]) => Promise<void>;
  /** Measures the finished file (#603); FFmpeg's and whisper.cpp's unless a test replaces it. */
  measureLast?: typeof lastFacts;
}

/** Looks at a draft before it is closed (#584): one finds what is wrong, the next what the first one's changes made of it. */
const DRAFT_LOOKS = 2;
/** What a look is made with, so a better one looks again. */
const DRAFT_LOOK = "watch-draft@1";

const NO_ENGINES: NarrationInstallation = { elevenlabs: { configured: false }, local: { configured: false } };

class Stop extends Error {
  constructor(
    readonly state: RunRecord["state"],
    readonly reason: string | null
  ) {
    super(reason ?? state);
  }
}

class Retry extends Error {}

/** The pass is done and what it found asks for another (#584), which is no failed try. */
class Again extends Error {}

/** A call that was not started because a sibling's failure had already stopped the work it belonged to. */
class Skipped extends Error {}

/** The windows a review recorded, by observation (#482), or null when the record does not hold them in that shape. */
function storedWindows(value: string): Map<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === "string" && typeof e[1] === "string")) return null;
    return new Map(parsed as Array<[string, string]>);
  } catch {
    return null;
  }
}

/** A claim whose verdict this pass settles, with the step records the ledger holds for it. */
interface VerifyWork {
  claim: Claim;
  fp: { fingerprint: string; inputs: Record<string, string> };
  started: number;
  records: StepRecord[];
  /**
   * For a claim citing a source collection's footage (#408, #537), each piece
   * of evidence's window in order: null for evidence that is not the
   * footage's, "missing" or "missing-note" for one whose quote no longer
   * resolves. Null for any other claim.
   */
  windows: TranscriptWindows | null;
}

/** The films of a run's collection whose notes of what is seen cannot be read now, never watched ones included: their media, and what a source calls their notes. */
interface UnreadFilms {
  mediaIds: ReadonlySet<string>;
  titles: ReadonlySet<string>;
}

/** What keeps a claim about the footage from being read now, for the report. */
const UNREAD = { library: "the source library is not available", notes: "the notes of what is seen in its footage cannot be read" } as const;

/**
 * Why a claim whose content is unchanged is verified again: what changed among
 * the inputs its last verification named, a transcript window (#408) or the
 * verifier's own versions.
 */
function unchangedClaimWhy(work: VerifyWork): string {
  const last = work.records.reduce<StepRecord | null>((newest, r) => (newest === null || r.at > newest.at ? r : newest), null);
  const changed = last ? changedInputs(last.inputs, work.fp.inputs) : [];
  if (changed.includes("transcripts")) return work.windows?.some((w) => isSeenWindow(w) || w === "missing-note") ? "the transcript, scene summary or note its passages are read in changed since it was verified" : "the transcript or scene summary its passages are read in changed since it was verified";
  if (changed.includes("seen")) return "how a note of what is seen is shown to the verifier changed since it was verified";
  if (changed.includes("layout")) return "how a transcript passage is shown to the verifier changed since it was verified";
  return "the verifier's prompt or rubric changed since it was verified";
}

/** A verdict to commit: bought now, or recorded earlier for these exact inputs and used again. */
interface Verified {
  kind: "verdict";
  claim: Claim;
  record: StepRecord;
  why: string;
  cost: number | null;
  model: string | null;
  started: number;
  reused: boolean;
}

/** A claim given no verdict this pass, with the clause that says why. */
interface Unassessed {
  kind: "unassessed";
  claim: Claim;
  started: number;
  why: string;
}

type VerifyResult = Verified | Unassessed | { kind: "skipped" };

/** A claim's text for a finding: one line of at most 80 characters, marked where it was cut. */
function excerpt(text: string, max = 80): string {
  const line = fit(text, LIMITS.text.line);
  return line.length <= max ? line : `${fit(line, max)}…`;
}

/** Whether stage a comes before stage b. The production's own stage list orders every workflow's path. */
export const stageBefore = (a: ProductionStage, b: ProductionStage) => PRODUCTION_STAGES.indexOf(a) < PRODUCTION_STAGES.indexOf(b);

export class Pass {
  private readonly steps: ReportStep[] = [];
  /** The phase the pass is in, named by the kind of step it runs; a step is reported only once it ends, so this is what is under way (#498). */
  private phase: StepKind | null = null;
  /** The steps this pass has run so far, the phase it is in and when it started, for the Studio's progress while it runs (#498); a copy, so no caller can change the report. */
  progress(): { startedAt: string; steps: ReportStep[]; current: StepKind | null } {
    return { startedAt: this.startedAt, steps: this.steps.map((s) => ({ ...s })), current: this.phase };
  }
  /** Enters a phase of `execute`, so progress names it before its first step ends. */
  private async enter(phase: StepKind, work: () => Promise<void>): Promise<void> {
    this.phase = phase;
    await work();
  }
  private readonly findings: Finding[] = [];
  private committed = 0;
  private cost = 0;
  /** Caps reserved by calls still running; the budget check counts them as spent. */
  private inFlightUsd = 0;
  /** Each narrated scene's take this pass, when the video is narrated; empty for the silent version (#348). */
  private readonly narration = new Map<string, SceneNarration>();
  /** Chapters whose editorial review still has an `editorial_open` finding this pass: they are not narrated (#346, #348). */
  private readonly editorialOpen = new Set<string>();
  /** The narrate fingerprint each scene the person holds would have now: a take it plays made otherwise is reported, never replaced (#348). */
  private readonly heldNarrate = new Map<string, string>();
  /** The scenes whose quoted words are not where they were in their footage's transcript (#544). */
  private readonly movedQuotes = new Set<string>();
  /** Presses of "Try once more" (scene to request) this pass used or passed over: saving clears them, keeping any made since (#366). */
  private readonly spentRetries = new Map<string, string>();
  /** What the library has seen of this run's footage (#534), read once a pass; null in a run that uses none of it. */
  private seen: (Awaited<ReturnType<MomentFinder["holds"]>> & { notes: SeenNotes; unread: UnreadFilms | null }) | null = null;
  /** The library with what the films' own subtitles changed for this video in place (#600); null until they were read, and in a run without them. */
  private corrected: SourceLibrary | null = null;
  /** How the film each scene plays with its own sound is cut (#600), by scene id, worked out before the footage is laid out. */
  private cuts = new Map<string, FilmCut & { kind: "dialogue" | "moment" }>();
  /** The treatment this video is made from (#585), read or settled before research; null in a run without one. */
  private treatment: Treatment | null = null;
  /** What research read, or would read again, of a source collection: where a corrector's evidence is looked for (#601). */
  private read: Extract<SourceReading, { ok: true }> | null = null;
  /** The footage chosen for scenes' lines (#536), by scene id; a scene without any is shown near its evidence. */
  private readonly footageChoice = new Map<string, LineFootage[]>();
  /** The quiet stretches of the takes read this pass (#554), by media id. */
  private readonly quiet = new Map<string, readonly Quiet[]>();
  /** Scenes made before the footage they are about was watched: they keep the pictures they were made with (#536). */
  private readonly madeUnwatched = new Set<string>();
  /** Whether this pass came as far as the footage under narration; until it does, the last report's choice is the one shown (#536). */
  private footageRead = false;
  /** Whether a choice of footage failed that can be tried again now (#603). */
  private footageUnmade = false;
  /** The finished video of this pass, once it is made and checked (#584). */
  private finished: { renderId: string; path: string; sha256: string } | null = null;
  /** Whether what a look would change was refused: watched again it would be refused again, so that look is counted and its findings are told. */
  private lookRefused = false;
  /** What the look of this pass changed, by its change set (#603). */
  private lookChange: { changeSetId: string; scenes: string[] } | null = null;
  /** Why this pass must end before a look's improvements could be stored: an undo, another's run, a Stop (#584). */
  private lookHeld: Stop | null = null;
  /** What each scene's footage is laid out for this pass (#536), by scene id: while it is the same, the scene keeps its film. */
  private readonly laidFor = new Map<string, (film: SceneFootage) => string>();
  /** Of the videos the library has watched, by media id (#536): what is never shown under narration (titles, logos, printed words), what is not the story here and now, the shots as the viewing cut them, and where its notes name music (#582). */
  private readonly watched = new Map<string, { titles: SourceRange[]; asides: SourceRange[]; shots: readonly Shot[]; songs: SourceRange[] }>();
  /** Film measured this pass, and what was found to have no picture in it (#581): never shown in a scene laid out now. */
  private readonly looks: FilmLooks;
  private blank: SourceRange[] = [];
  /** The scenes film was laid out for this pass (#581). A pass can lay them out more than once, and only the first time finds what is in the way. */
  private readonly wereLaid = new Set<string>();
  /** The scenes laid out this pass whose film could not be measured, still has a stretch without a picture, or is none for want of any with one (#581). */
  private readonly unsure = new Map<string, keyof typeof UNSURE_FILM>();
  /** How loud the narrator is and how far it is turned down (#600), worked out once a pass. */
  private level: { lufs: number; downDb: number } | null = null;
  /** The voice's measured rate, read once a pass when first needed (#396). */
  private rate: VoiceRate | null = null;
  /** A source collection's research documents by the hash research stores, read once a pass when first needed (#482). */
  private chunks: ReadonlyMap<string, TranscriptChunk> | null = null;
  /** Whether this pass wrote the length warning (#402); until it does, the one on disk is adopted, Resume's acceptance included. */
  private lengthWarningWritten = false;
  /** The person's word that a change may leave the target which this pass used (#556), and the one given before it began. */
  private spentLengthGrant: string | null = null;
  private readonly grantedBefore: string | null;
  private readonly startedAt: string;
  private state!: LoadedProduction;

  constructor(
    private readonly deps: PassDeps,
    private run: RunRecord,
    private readonly productionId: string,
    private readonly trigger: string
  ) {
    this.startedAt = deps.now();
    this.looks = new FilmLooks((mediaId) => deps.service.previewFile(mediaId), () => this.doc.format, deps.signal, deps.measureFilm);
    this.grantedBefore = run.lengthGranted?.id ?? null;
  }

/** The source library as this video reads it: with what its films' own subtitles changed in place (#600). */
  private get library(): SourceLibrary | undefined {
    return this.corrected ?? this.deps.library;
  }

  private get doc(): Production {
    return this.state.history.current;
  }

  /** Every script line in order; read through a method for the same reason as `sceneIds`. */
  private scriptLines() {
    return (this.doc.script?.sections ?? []).flatMap((x) => x.lines);
  }

  /** Read through a method so a narrowing made before a commit never outlives it. */
  private sceneIds(): string[] {
    return this.doc.storyboard?.scenes.map((s) => s.id) ?? [];
  }

  /** Runs the pass to its end and returns its report; the run record is saved throughout. */
  async execute(): Promise<{ report: ReconcileReport; run: RunRecord; retry: boolean; again: boolean }> {
    let retry = false;
    let again = false;
    try {
      await this.recover();
      await this.reload();
      await this.readSeen();
      if (this.craft && this.deps.library) this.corrected = await libraryOf(this.run, this.deps.library, this.deps.ledger, this.productionId);
      await this.enter("research", () => this.research());
      await this.enter("verify-claim", () => this.verifyClaims());
      if (this.run.pipeline === "narrated") {
        await this.enter("script", () => this.script());
        try {
          await this.enter("revise-line", () => this.reviseLines());
          await this.enter("review-chapter", () => this.reviewChapters());
        } catch (error) {
          // A revision or an editorial review that failed or ran into the budget ends the pass, but not before the held lines leave the captions.
          if (error instanceof Stop && (error.state === "failed" || error.state === "budget_exhausted")) await this.gateBeforeStopping();
          throw error;
        }
        this.holdUnnarratableLines();
        await this.enter("narrate", () => this.narrate());
      } else await this.enter("outline", () => this.outline());
      await this.enter("choose-footage", () => this.chooseFootage(true));
      await this.chooseAgain();
      await this.enter("choose-graphics", () => this.chooseGraphics(true));
      await this.enter("background", () => this.background());
      await this.enter("realize", () => this.realize());
      await this.enter("check-scene", () => this.verifyScenes());
      await this.enter("check-narration", () => this.checkNarration());
      if (this.run.directs && !this.run.directed) await this.enter("direct", () => this.direct());
      await this.enter("render", () => this.renderAndCheck());
      if (this.run.watches) await this.enter("watch-draft", () => this.watchDraft());
      if (!this.run.renderDue) delete this.run.editOpen;
      await this.setState("idle", null);
    } catch (error) {
      if (error instanceof Stop) {
        if (error.state === "paused_for_history") delete this.run.editOpen;
        await this.setState(error.state, error.reason);
      } else if (error instanceof Again) again = true;
      else if (error instanceof Retry) retry = true;
      else {
        this.deps.log("pass_failed", { productionId: this.productionId, name: (error as Error)?.name });
        await this.setState("failed", "an unexpected error stopped this run; Resume tries again");
      }
    }
    if (this.deps.signal.aborted && this.run.state !== "stopped") await this.setState("stopped", null);
    // Told with every report, not only by the pass that tried to direct (#615): the person reads the last one.
    const undirected = this.run.directed?.failed;
    if (undirected) this.findings.push({ code: "not_directed", severity: "info", message: `No transitions or effects were added for the whole video: ${undirected}. Ask the assistant for them when you like` });
    this.run.passes += 1;
    await this.save();
    const chosen = this.footageChoice.size > 0 ? this.sceneIds().flatMap((sceneId) => (this.footageChoice.has(sceneId) ? [{ sceneId, lines: this.footageChoice.get(sceneId)! }] : [])) : [];
    // A pass that ended before the footage, as one paused after an undo, changed no choice.
    const footage = this.footageRead || !this.run.source?.choosesFootage ? chosen : ((await this.deps.ledger.latestReport())?.footage ?? []);
    const report: ReconcileReport = {
      pass: this.run.passes,
      startedAt: this.startedAt,
      endedAt: this.deps.now(),
      trigger: this.trigger,
      steps: this.steps,
      findings: this.findings,
      state: this.run.state,
      committedChangeSets: this.committed,
      costUsd: Number(this.cost.toFixed(6)),
      ...(footage.length > 0 ? { footage } : {}),
    };
    await this.deps.ledger.writeReport(report);
    return { report, run: this.run, retry, again };
  }

  // -- housekeeping -------------------------------------------------------------

  /** Saves the run; the person may raise either cap during a pass, so the caps on disk win. */
  private async save(): Promise<void> {
    await this.deps.ledger.updateRun((onDisk) => {
      if (onDisk) {
        this.run.budget.capUsd = onDisk.budget.capUsd;
        if (onDisk.budget.narrationCapCharacters !== undefined) this.run.budget.narrationCapCharacters = onDisk.budget.narrationCapCharacters;
        // A "Try once more" is the person's: adopted as on disk, less the presses this pass used or passed over.
        const granted = { ...onDisk.narrationRetries };
        for (const [sceneId, fp] of this.spentRetries) if (granted[sceneId] === fp) delete granted[sceneId];
        if (Object.keys(granted).length > 0) this.run.narrationRetries = granted;
        else delete this.run.narrationRetries;
        // The length warning (#402): the person accepts it with Resume, perhaps during this pass, so their acceptance of the warning this pass gave is kept.
        if (onDisk.lengthGranted && onDisk.lengthGranted.id !== this.spentLengthGrant) this.run.lengthGranted = onDisk.lengthGranted;
        const warned = onDisk.lengthWarning;
        if (!this.lengthWarningWritten) {
          if (warned) this.run.lengthWarning = warned;
          else delete this.run.lengthWarning;
        } else if (this.run.lengthWarning && warned?.accepted && warned.key === this.run.lengthWarning.key) {
          this.run.lengthWarning = { ...this.run.lengthWarning, accepted: true };
        }
      }
      // A Continue pressed during this pass: adopt it rather than write over it.
      if (onDisk && onDisk.continuedAtGeneration > this.run.continuedAtGeneration) {
        this.run.continuedAtGeneration = onDisk.continuedAtGeneration;
        // A hold this pass found for a command after that Continue still stands.
        if (this.run.historyHold && this.run.historyHold.generation <= onDisk.continuedAtGeneration) this.run.historyHold = null;
      }
      this.run.updatedAt = this.deps.now();
      return this.run;
    });
  }

  private async setState(state: RunRecord["state"], reason: string | null): Promise<void> {
    this.run.state = state;
    this.run.reason = reason;
    await this.save();
  }

  private async reload(): Promise<void> {
    const loaded = await this.deps.service.load(this.productionId);
    if (loaded.status !== "ok") throw new Stop("failed", `the production cannot be read (${loaded.status})`);
    this.state = loaded.state;
    // A person may undo, redo or restore at any moment of a pass: every
    // reload looks, so the pass never builds on a state it should pause for.
    await this.checkHistory();
  }

  /** Whether something was stored since the pass last read the production. */
  private async editedSince(): Promise<boolean> {
    const now = await this.deps.service.load(this.productionId);
    return now.status === "ok" && now.state.generation !== this.state.generation;
  }

  /** Whether the video is another than it was: a version that was only named is not. */
  private async differsFrom(was: Production): Promise<boolean> {
    const now = await this.deps.service.load(this.productionId);
    return now.status === "ok" && digest(now.state.history.current) !== digest(was);
  }

  private checkAbort(): void {
    if (this.deps.signal.aborted) throw new Stop("stopped", null);
  }

  private report(kind: StepKind, unit: string, outcome: ReportStep["outcome"], why: string, started: number, cost: number | null = null, model: string | null = null): void {
    this.steps.push({ kind, unit, outcome, why, elapsedMs: Date.now() - started, costUsd: cost, model });
    this.deps.log("step", { productionId: this.productionId, pass: this.run.passes + 1, kind, unit, outcome });
  }

  /**
   * The rate of the voice this production will be narrated with (#396): its
   * own voice, else its brand's, with the engine and model it would be sent
   * with, measured from the takes this installation already bought; the
   * default with no voice or engine. Read once a pass, and only by a step
   * about to write lines or buy a call, so an unchanged pass never reads it.
   */
  private async voiceRate(): Promise<VoiceRate> {
    if (this.rate) return this.rate;
    const voice = this.doc.voice ?? voiceSnapshot(this.deps.brand.narration);
    const engine = voice ? (voice.engine ?? defaultEngine(this.deps.narration?.installation ?? NO_ENGINES)) : null;
    this.rate = voice && engine ? await measuredRate(this.deps.service.storeRoot, { engine, voiceId: voice.voiceId, model: voice.model ?? DEFAULT_NARRATION_MODELS[engine] ?? null }) : { ...DEFAULT_RATE };
    return this.rate;
  }

  private async lastRecord(kind: StepKind, unit: string): Promise<StepRecord | null> {
    const records = (await this.deps.ledger.listSteps()).filter((r) => r.kind === kind && r.unit === unit && r.status === "succeeded");
    return records.sort((a, b) => a.at.localeCompare(b.at)).pop() ?? null;
  }

  private record(kind: StepKind, unit: string, fp: { fingerprint: string; inputs: Record<string, string> }, fields: Partial<StepRecord>): StepRecord {
    return { kind, unit, fingerprint: fp.fingerprint, status: "succeeded", inputs: fp.inputs, outputs: {}, changeSetId: null, findings: [], proposal: null, costUsd: null, model: null, failure: null, at: this.deps.now(), ...fields };
  }

  /**
   * After a restart: charges unknown model outcomes their whole reservation,
   * keeps a service run a stopped process left open, and settles step records
   * that were committing against the change sets the store actually holds.
   * A service run this process left open is stale (one pass runs per
   * production at a time), for example when keeping it after a commit failed;
   * it is kept too, so later commits are not refused until a restart.
   */
  private async recover(): Promise<void> {
    for (const attempt of await this.deps.ledger.listAttempts()) {
      if (attempt.status !== "reserved") continue;
      // Charge first, then mark: a crash between the two counts the call twice, never not at all.
      this.run.budget.uncertainUsd += attempt.capUsd;
      await this.save();
      await this.deps.ledger.writeAttempt({ ...attempt, status: "uncertain", endedAt: this.deps.now() });
    }
    await this.reload();
    const open = this.state.run;
    if (open && ProductionService.isServiceRun(open.runId)) {
      const kept = open.ownedHere ? await this.deps.service.keepRun(this.productionId, open.runId, this.followsEdit()) : await this.deps.service.keepInterruptedRun(this.productionId, open.runId);
      if (kept.status === "owner_alive") throw new Stop("failed", "another CreatorBrio process may still be running this production; Resume tries again once it has stopped");
      if (kept.status !== "applied") throw new Stop("failed", "the interrupted automatic changes could not be kept");
      await this.reload();
    }
    this.run.openRunId = null;
    const known = new Set(this.state.history.undo.flatMap((s) => s.changeSetIds));
    for (const record of await this.deps.ledger.listSteps()) {
      if (record.status !== "committing") continue;
      if (record.changeSetId && known.has(record.changeSetId)) await this.deps.ledger.writeStep({ ...record, status: "succeeded", outputs: { ...this.lineOutputsOf(record, this.knownClaimIds()), ...(["script", "revise-line", "repair-chapter"].includes(record.kind) ? { revision: String(this.doc.revision) } : {}) } });
      else if (!record.proposal) await this.deps.ledger.writeStep({ ...record, status: "failed", failure: "not committed before the server stopped" });
    }
    await this.save();
  }

  /**
   * Pauses after a person's undo, redo, label restore or recovery since they
   * last pressed Continue, until someone changes the production from what that
   * command left. The first pass that sees such a command records it and the
   * content it left (stamp-free) in the run record as the hold, so the journal
   * the store prunes no longer matters; naming a version, an agent run that
   * changed nothing or was discarded, or any route back to the same content
   * keeps the pause. While an agent run is open nothing releases the hold, so
   * a later discard cannot slip past it. A history that cannot be read pauses,
   * and so does a journal gap the pass cannot see past with nothing changed.
   *
   * Taking back an edit that also holds what was made of the edit before it, as when two came quickly, is no pause
   * (#556): nothing automatic production did is undone by it for good, and the earlier edit is still to be followed.
   * Nor is going back to the video before a review's improvements (#557), which may have been kept while an edit before
   * them was still being followed.
   */
  private async checkHistory(): Promise<void> {
    const s = this.state;
    const pause = (why = "you undid, redid or restored a version; edit or press Continue to let automatic production go on") => new Stop("paused_for_history", why);
    const content = digest(productionSlice(s.history.current));
    const from = Math.max(this.run.continuedAtGeneration, this.run.historyCheckedThrough ?? 0);
    if (s.generation > from) {
      const history = await this.deps.service.historySince(this.productionId, from);
      if (history.status !== "ok") throw pause("the production's history could not be read, so automatic production paused; press Continue to go on");
      if (((history.latest?.kind === "undo" && this.earlierEditWaits()) || (history.latest?.kind === "restore_label" && this.wentBack())) && this.run.releasedHold !== content) {
        this.run.historyHold = null;
      } else if (history.latest) {
        this.run.historyHold = { generation: history.latest.generation, content: digest(productionSlice(history.latest.left)) };
      } else if (!history.complete && (digest(productionSlice(history.oldest)) === content || s.history.redo.length > 0)) {
        // A pending redo across a journal gap is an undo the pass never saw.
        throw pause("automatic production could not tell from the history it keeps whether you undid or restored a version; press Continue to go on");
      }
      this.run.historyCheckedThrough = s.generation;
    }
    if (s.run && !ProductionService.isServiceRun(s.run.runId)) throw new Stop("waiting", "an agent run is open; automatic production waits until it ends");
    const hold = this.run.historyHold;
    if (hold) {
      if (hold.content === content || hold.content === legacyHoldDigest(s.history.current)) throw pause();
      // Someone changed the production since: a forward change releases the hold.
      this.run.releasedHold = hold.content;
      this.run.historyHold = null;
    }
  }

  /** Whether the last step went back to the video before a review's improvements. */
  private wentBack(): boolean {
    const last = this.state.history.undo.at(-1);
    return last !== undefined && isGoingBack(last);
  }

  /** Whether the edit just taken back had taken in automatic production's work, and the step before it is an edit that has none of its own. */
  private earlierEditWaits(): boolean {
    const { undo, redo } = this.state.history;
    const [before, taken] = [undo.at(-1), redo.at(-1)];
    return !!before && !!taken && before.runId === null && before.changeSetIds.length === 1 && taken.runId === null && taken.changeSetIds.length > 1;
  }

  // -- committing ----------------------------------------------------------------

  /**
   * Commits change sets in one short service run, kept as one undo step.
   * A change by someone else in between makes the pass start again from the
   * new state, so a newer edit is never overwritten. With `alone`, it is never
   * part of the edit it follows.
   */
  private async commit(summary: string, batches: Array<{ id: string; ops: ProductionOp[]; scope?: { sceneIds: string[] } }>, runScope: ScopeTarget[] | null = null, alone = false): Promise<void> {
    if (batches.length === 0) return;
    this.checkAbort();
    const runId = this.deps.service.newRunId();
    this.run.openRunId = runId;
    await this.save();
    const begun = await this.deps.service.beginRun(this.productionId, runId, runScope, this.state.generation);
    if (begun.status === "generation_mismatch" || begun.status === "conflict") throw new Retry();
    if (begun.status !== "applied") throw new Stop("failed", `automatic production could not begin its changes (${begun.status})`);
    let revision = begun.production.revision;
    try {
      for (const b of batches) {
        const result = await this.deps.service.apply(this.productionId, { runId, changeSetId: b.id, baseRevision: revision, summary, ops: b.ops, ...(b.scope ? { scope: b.scope } : {}) });
        if (result.status !== "applied") {
          this.deps.log("commit_refused", { productionId: this.productionId, status: result.status, issues: "issues" in result ? result.issues.slice(0, 5).map((i) => ({ code: i.code, path: i.path })) : [] });
          throw new Stop("failed", `the engine refused an automatic change: ${summary}`);
        }
        revision = result.production.revision;
        this.committed += 1;
      }
    } finally {
      const kept = await this.deps.service.keepRun(this.productionId, runId, !alone && this.followsEdit());
      if (kept.status !== "applied") this.deps.log("keep_failed", { productionId: this.productionId, status: kept.status });
      this.run.openRunId = null;
      await this.save();
      await this.reload();
    }
  }

  /** Whether what is committed now is undone with the last step, an edit it follows (#556). In a run that watches its draft never with a step of its own, so a look at it stays one (#584). */
  private followsEdit(): boolean {
    const last = this.state.history.undo.at(-1);
    if (this.run.watches && ProductionService.isServiceRun(last?.runId)) return false;
    return this.deps.followsEdit?.(last ? (last.runId === null ? "person" : "automatic") : null) === true;
  }

  private async advanceStage(stage: ProductionStage, evidence: string[]): Promise<void> {
    if (!stageBefore(this.doc.stage, stage)) return;
    await this.commit(`Automatic production reached ${stage}`, [{ id: `cs-stage-${stage}-${digest(evidence).slice(0, 12)}`, ops: [{ op: "setStage", stage, advance: { policy: `autopilot.stage@1`, evidence } }] }]);
    const name = `${AUTO_LABEL_PREFIX}${stage}-${this.run.passes + 1}`;
    const labelled = await this.deps.service.label(this.productionId, name, this.state.generation);
    if (labelled.status === "generation_mismatch") {
      await this.reload();
      throw new Retry();
    }
    if (labelled.status !== "applied") this.deps.log("label_refused", { productionId: this.productionId, status: labelled.status });
    else {
      this.run.labels = [...this.run.labels.filter((l) => l !== name), name];
      const excess = this.run.labels.slice(0, -AUTO_LABELS_RETAINED);
      if (excess.length > 0) {
        const removed = await this.deps.service.removeOwnLabels(this.productionId, excess, this.run.labels, labelled.generation);
        if (removed.status === "applied") this.run.labels = this.run.labels.slice(-AUTO_LABELS_RETAINED);
      }
      await this.save();
    }
    await this.reload();
  }

  // -- paid calls ----------------------------------------------------------------

  /** Paid calls of a role already made for a step fingerprint, those counting towards MAX_ATTEMPTS: every one but a call the person stopped. */
  private async attemptsMade(fingerprint: string, role: string): Promise<number> {
    return (await this.deps.ledger.listAttempts()).filter((a) => a.fingerprint === fingerprint && a.role === role && a.status !== "cancelled").length;
  }

  /**
   * Reserves one paid call for a step: at most MAX_ATTEMPTS per step
   * fingerprint and role, succeeded and uncertain ones included, except one
   * the person stopped (still charged in full), the budget bounding the rest.
   * A call starts only when the budget covers its whole cap: the CLI checks
   * its cap between turns, and a step's call is one turn.
   */
  private async reserve(args: { fingerprint: string; role: string; model: string; effort: string; capUsd: number; exhausted: string; unless?: () => boolean }): Promise<AttemptRecord> {
    if ((await this.attemptsMade(args.fingerprint, args.role)) >= MAX_ATTEMPTS) throw new Stop("failed", args.exhausted);
    if (!this.affords(args.capUsd)) {
      throw new Stop("budget_exhausted", `the next model call may cost up to $${args.capUsd.toFixed(2)}, more than this production's remaining budget; raise it to continue`);
    }
    this.checkAbort();
    // Nothing awaits between this check and the reservation, so a sibling that fails later never finds a call started after it.
    if (args.unless?.()) throw new Skipped();
    const attempt: AttemptRecord = { attemptId: this.deps.ledger.newAttemptId(), fingerprint: args.fingerprint, role: args.role, model: args.model, effort: args.effort, capUsd: args.capUsd, status: "reserved", costUsd: null, startedAt: this.deps.now(), endedAt: null };
    this.inFlightUsd += args.capUsd;
    try {
      await this.deps.ledger.writeAttempt(attempt);
    } catch (error) {
      this.inFlightUsd -= args.capUsd;
      throw error;
    }
    return attempt;
  }

  /**
   * Charges a reserved call and records how it ended. A call whose cost is
   * unknown is charged its whole reservation as uncertain. The charge is saved
   * before the attempt is marked finished: a crash in between leaves a
   * reserved attempt, which recovery charges again in full. Counting twice is
   * the safe side; never counting is not.
   */
  private async settle(attempt: AttemptRecord, outcome: { status: Exclude<AttemptRecord["status"], "reserved">; costUsd: number | null; model: string }): Promise<number> {
    const known = outcome.costUsd !== null;
    const charged = known ? outcome.costUsd! : attempt.capUsd;
    this.inFlightUsd -= attempt.capUsd;
    if (known || outcome.status === "failed") this.run.budget.spentUsd += charged;
    else this.run.budget.uncertainUsd += charged;
    this.cost += charged;
    await this.save();
    await this.deps.ledger.writeAttempt({ ...attempt, model: outcome.model, status: outcome.status, costUsd: known ? charged : null, endedAt: this.deps.now() });
    return charged;
  }

  /** Stops a choice whose calls the budget may not cover, before the first of them is made. */
  private covered(capUsd: number): void {
    const left = remainingUsd(this.run.budget);
    if (left < capUsd) throw new Stop("budget_exhausted", `choosing them may cost up to $${capUsd.toFixed(2)} and only $${(Math.floor(left * 100) / 100).toFixed(2)} of this video's budget is left`);
  }

  /** Whether one more call of a role for a step fingerprint would be reserved now: an attempt is left, and the budget covers it. */
  private async canCall(role: ModelRole, fingerprint: string, capUsd = this.deps.runtime.route(role).capUsd): Promise<boolean> {
    return (await this.attemptsMade(fingerprint, role)) < MAX_ATTEMPTS && this.affords(capUsd);
  }

  /** What writing a whole script may cost: its role's cap up to ten minutes, and 15 cents more for every minute after (#586). */
  private scriptCap(maxMs: number): number {
    return grownCapUsd(this.deps.runtime.route("director.script"), Math.max(0, maxMs / 60_000 - 10) * 0.15);
  }

  /** What choosing the footage of this many lines in one call may cost and take: its role's figures up to sixty lines, and a cent and six seconds more for every line after (#586). */
  private editorRoom(lines: number): { capUsd: number; timeoutMs: number } {
    const route = this.deps.runtime.route("footage.editor");
    const more = Math.max(0, lines - 60);
    return { capUsd: grownCapUsd(route, more * 0.01), timeoutMs: route.timeoutMs + more * 6_000 };
  }

  /** Whether the budget covers a call's whole cap beside the calls in flight. */
  private affords(capUsd: number): boolean {
    return remainingUsd(this.run.budget) - this.inFlightUsd >= Math.max(capUsd, MIN_CALL_USD);
  }

  /** What the pass has paid since it had cost `fromUsd`: the cost of a step made of several calls. */
  private costSince(fromUsd: number): number {
    return Number((this.cost - fromUsd).toFixed(6));
  }

  /**
   * One model call for a step through the runtime; every outcome but success stops the pass, reported against the step.
   * One that was cut off or whose answer never came whole (`cutOff`) says nothing about what was asked, so it is made
   * once more where the step's tries and the budget allow (#592): `before` is then what the first was charged.
   */
  private async callModel(args: {
    role: ModelRole;
    fingerprint: string;
    step: { kind: StepKind; unit: string; started: number };
    what: string;
    exhausted: string;
    systemPrompt: string;
    schema: unknown;
    input: string;
    /** What this call may cost, and how long it may take, where its role alone does not say. */
    capUsd?: number;
    timeoutMs?: number;
    /** Checked as the call is reserved: when it holds, no call is made and `Skipped` is thrown. */
    unless?: () => boolean;
    /** The pass goes on without this call's answer, so a call that failed is reported as passed over, with all its step cost since the pass had cost `fromUsd`; its caller catches the `Stop`. */
    optional?: { fromUsd: number };
  }, before: number | null = null): Promise<{ output: unknown; costUsd: number; model: string }> {
    const route = this.deps.runtime.route(args.role);
    const capUsd = args.capUsd ?? route.capUsd;
    const attempt = await this.reserve({ fingerprint: args.fingerprint, role: args.role, model: route.model, effort: route.effort, capUsd, exhausted: args.exhausted, ...(args.unless ? { unless: args.unless } : {}) });
    const outcome = await this.deps.runtime.call({ role: args.role, systemPrompt: args.systemPrompt, schema: args.schema, input: args.input, capUsd, ...(args.timeoutMs ? { timeoutMs: args.timeoutMs } : {}), signal: this.deps.signal });
    const charged = await this.settle(attempt, { status: outcome.status, costUsd: outcome.costUsd, model: outcome.model });
    if (outcome.status === "cancelled") throw new Stop("stopped", null);
    const costUsd = Number(((before ?? 0) + charged).toFixed(6));
    if (outcome.status === "uncertain" && outcome.cutOff && before === null && (await this.canCall(args.role, args.fingerprint, capUsd))) return this.callModel(args, costUsd);
    if (outcome.status !== "succeeded") {
      this.report(args.step.kind, args.step.unit, args.optional ? "skipped" : "failed", outcome.message, args.step.started, args.optional ? this.costSince(args.optional.fromUsd) : costUsd, outcome.model);
      throw new Stop("failed", `${args.what} could not be made: ${outcome.message}; Resume tries again`);
    }
    return { output: outcome.output, costUsd, model: outcome.model };
  }

  // -- research ------------------------------------------------------------------

  /**
   * Researches the instruction once, for a narrated run (#343): searches,
   * reads pages, asks the researcher for claims with quoted passages, keeps
   * each cited page's text as a side file and commits sources and claims.
   * Research present is kept; a changed instruction is reported, as for the
   * outline. Its fingerprint is what the person controls (the instruction,
   * its links and the brief's questions), never what a search returned.
   *
   * A run made from a source collection (#407) instead reads that collection's
   * transcripts through the source library and nothing else; its fingerprint
   * adds exactly the documents the researcher reads, and a collection that
   * changed after research is reported, never researched again.
   */
  private async research(): Promise<void> {
    if (this.run.pipeline !== "narrated") return;
    const started = Date.now();
    const unit = this.productionId;
    const instruction = this.doc.brief.objective?.value ?? "";
    // A run made from a source collection (#407) researches only that collection and never the web; any other run researches the web as it always has.
    const collectionId = this.run.source?.collectionId ?? null;
    // A run that reads what is seen (#537) reads the watched videos' notes too, and where that is more than one call reads, only the scenes found for the instruction.
    const known = this.run.source?.readsSeen && this.seen && this.seen.watched.length > 0 ? this.seen : undefined;
    let reading: SourceReading | null = collectionId === null ? null : this.library ? readWhole(this.doc, this.library, collectionId, known) : { ok: false, reason: NO_SOURCE_LIBRARY };
    // How many of its videos were watched when they were searched, which is not how many are now.
    let searched = 0;
    // Research paid for already is looked for before a search of the footage is paid for: what was watched since can have made the collection too long to read whole.
    let paid: StepRecord | null = null;
    // The idea and its treatment come before research (#585), also where the whole collection fits one call: they say what it is read for.
    let settled: SettledTreatment | null = null;
    if (this.run.source?.treats) {
      if (hasResearch(this.doc)) settled = await this.researchedTreatment();
      else if (known && reading && (reading.ok || reading.tooLarge)) settled = (await this.settleTreatment(false)) ?? (instruction ? await this.settleTreatment(true) : null);
      await this.workFrom(settled);
      if (settled && known && collectionId !== null && !hasResearch(this.doc) && (await this.readSubtitles(settled.treatment))) reading = readWhole(this.doc, this.library!, collectionId, known);
      if (settled && known && reading && !reading.ok && reading.tooLarge) reading = settled.treatment.room ? readForTreatment(this.doc, this.library!, collectionId!, known, settled.treatment, null) : readFound(this.doc, this.library!, collectionId!, known, momentsToRead(settled.treatment), READS_MOMENTS);
      else if (settled?.treatment.room && known && reading?.ok) reading = readForTreatment(this.doc, this.library!, collectionId!, known, settled.treatment, reading);
      this.read = reading?.ok ? reading : null;
    } else if (reading && !reading.ok && known && reading.tooLarge && (instruction || hasResearch(this.doc))) {
      let found = await this.findFootage(false);
      if (!found && !hasResearch(this.doc)) {
        paid = await this.paidResearch(collectionId!, known);
        if (!paid) found = await this.findFootage(true);
      }
      if (found) {
        reading = readFound(this.doc, this.library!, collectionId!, known, found.scenes, found.reads);
        searched = found.watched;
      }
    }
    const links = collectionId === null ? findSourceLinks(instruction).slice(0, MAX_RESEARCH_LINKS) : [];
    const fp =
      reading === null
        ? fingerprint({ kind: "research", unit, inputs: { instruction, links, questions: this.doc.research?.questions ?? [], prompt: RESEARCH_PROMPT_VERSION } })
        : reading.ok
          ? fingerprint({ kind: "research", unit, inputs: sourceResearchInputs(this.doc, collectionId!, reading, this.treatment) })
          : null;
    if (hasResearch(this.doc)) {
      const last = await this.lastRecord("research", unit);
      // What it did not read of the choice is said on every pass (#579): the person sees the latest report only.
      this.findings.push(...(last?.findings ?? []));
      // What a collection's research read can only be compared while the library can be read; the research is kept either way.
      if (fp && last && last.fingerprint !== fp.fingerprint) {
        if (reading !== null && changedInputs(last.inputs, fp.inputs).includes("documents")) {
          this.findings.push({ code: "source_collection_changed", severity: "info", message: "the source collection's transcripts, scene summaries or notes of what is seen changed, or more of its videos were watched, after research was done; the research is kept as it is, and a new production researches them again" });
        } else if (changedInputs(last.inputs, fp.inputs).some((name) => name !== "prompt" && name !== "seen")) {
          // Research made for an earlier prompt, or an earlier layout of the notes, is current for the person: only what they asked for can make it out of date.
          this.findings.push({ code: "instruction_changed", severity: "info", message: "the instruction changed after research was done; the research is kept as it is" });
        }
      }
      this.report("research", unit, "reused", fp && last?.fingerprint === fp.fingerprint ? "unchanged" : "research is present; it is never redone", started);
      return;
    }
    if (!instruction) throw new Stop("failed", "the production has no instruction to start from");
    if (reading !== null && !reading.ok && !paid) {
      this.report("research", unit, "failed", "the source collection cannot be researched", started);
      throw new Stop("failed", reading.reason);
    }
    let record = paid ?? (await this.deps.ledger.readStep(fp!.fingerprint));
    let cost: number | null = null;
    let model: string | null = null;
    let why = "no research yet";
    // A record of these exact inputs that was kept or is being committed is used again, valid or not: a damaged one stops the run below, it never buys research again.
    const kept = (r: StepRecord | null) => r?.status === "committing" || r?.status === "succeeded";
    if (!kept(record) && known && reading?.ok) record = (await this.paidResearch(collectionId!, known, reading.seen)) ?? record;
    const reusable = kept(record);
    if (!reusable) {
      const bought = reading?.ok ? await this.buySourceResearch(fp!.fingerprint, reading, started) : await this.buyResearch(fp!.fingerprint, instruction, links, started);
      cost = bought.costUsd;
      model = bought.model;
      // Kept with the research as it is bought, so a server that stops before the commit still says what was not read (#579).
      const unread: Partial<ReturnType<typeof unreadRecord>> = reading?.ok && reading.unread && known ? unreadRecord(reading.unread, known) : {};
      record = this.record("research", unit, fp!, { ...unread, status: "committing", proposal: bought.proposal, outputs: { ...unread.outputs, ...(settled ? { treatment: settled.fingerprint } : {}) }, changeSetId: `cs-research-${fp!.fingerprint.slice(0, 16)}`, costUsd: cost, model });
      await this.deps.ledger.writeStep(record);
    } else {
      why = record!.status === "succeeded" ? "the research made earlier for this instruction; no new search or model call" : "committing the research found before the server stopped; no new search or model call";
    }
    // Resume reads the same record again: only a research step with other inputs (a changed instruction, which the Studio cannot make) or a new production gets past it.
    if (!isResearchProposal(record!.proposal)) throw new Stop("failed", STORED_RESEARCH_INVALID);
    const proposal = record!.proposal;
    const ops = researchOps(this.doc, proposal);
    if (reading?.ok && reading.found && known && !settled) {
      const all = this.library!.collection(collectionId!)!.mediaIds.length;
      if (searched < all) this.findings.push({ code: "footage_partly_searched", severity: "info", message: `${searched} of the ${all} videos in the source collection had been watched when they were searched for this video, so only those were searched; a new production searches the ones watched since` });
    }
    if (ops.length > 0) await this.commit(reading === null ? "Research from the instruction" : "Research from the source collection", [{ id: record!.changeSetId!, ops }]);
    await this.deps.ledger.writeStep({ ...record!, status: "succeeded", outputs: { ...record!.outputs, sources: digest(proposal.sources.map((s) => s.id)) }, at: this.deps.now() });
    this.findings.push(...record!.findings);
    const unsupported = proposal.claims.filter((c) => c.status === "unsupported").length;
    if (proposal.quotes.found < proposal.quotes.offered) {
      this.findings.push({
        code: "research_quotes_not_found",
        severity: "info",
        message: `${proposal.quotes.offered - proposal.quotes.found} of the ${proposal.quotes.offered} passages the researcher quoted are not in its ${reading === null ? "pages" : !reading.ok || reading.seen.length > 0 ? "transcripts and notes" : "transcripts"} and were left out${unsupported > 0 ? `; ${unsupported} claim${unsupported === 1 ? " is" : "s are"} kept as unsupported and will not be narrated` : ""}`,
      });
    }
    this.deps.log("research_committed", { productionId: unit, collection: reading !== null, sources: proposal.sources.length, claims: proposal.claims.length, unsupported, quotesOffered: proposal.quotes.offered, quotesFound: proposal.quotes.found });
    this.report("research", unit, "ran", why, started, cost, model);
  }

  /**
   * Research bought for this production and not committed yet, for what the person still asks, when all that changed since
   * is what a collection holds to read, because more of its videos were watched meanwhile (#537). It is used only while
   * the collection still holds every document it cites, word for word, so each of its quotes resolves as it did.
   */
  private async paidResearch(collectionId: string, known: Watched, scenes: readonly SeenDocument[] = []): Promise<StepRecord | null> {
    const { inputs } = fingerprint({ kind: "research", unit: this.productionId, inputs: sourceResearchInputs(this.doc, collectionId, { documents: "", seen: [] }, this.treatment) });
    const read = new Set([...collectionTexts(this.library!, collectionId, known), ...scenes.map((v) => v.text)].map(textHash));
    const usable = (r: StepRecord) => r.kind === "research" && r.unit === this.productionId && r.status === "committing" && changedInputs(r.inputs, inputs).every((name) => name === "documents" || name === "seen") && isResearchProposal(r.proposal) && r.proposal.sources.every((s) => read.has(s.blob));
    return (await this.deps.ledger.listSteps()).filter(usable).sort((a, b) => a.at.localeCompare(b.at)).pop() ?? null;
  }

  /** Searches, reads and asks the researcher; the cited pages' text is stored before the proposal is returned. */
  private async buyResearch(fingerprint: string, instruction: string, links: string[], started: number): Promise<{ proposal: ResearchProposal; costUsd: number; model: string }> {
    // The researcher's attempts are checked before anything is bought: a search is no use to a step that can no longer ask.
    if ((await this.attemptsMade(fingerprint, "researcher")) >= MAX_ATTEMPTS) throw new Stop("failed", RESEARCHER_EXHAUSTED);
    const route = this.deps.runtime.route("researcher");
    // The search asks about the instruction's topic only: a link the person gave to be read can hold a token, and is never sent to a search.
    // With nothing searchable left, only the person's links are read.
    const query = searchQuery(withoutSourceLinks(instruction));
    let providers = /[\p{L}\p{N}]/u.test(query) ? (this.deps.search?.() ?? []) : [];
    // A Claude search whose attempts are used up is not bought again, but the person's links can still be read: research goes on
    // with them and says the search did not run. With no link, finding no pages is reported as the search's attempts running out.
    const searchExhausted = providers.some((p) => p.name === "claude") && (await this.attemptsMade(fingerprint, "research.search")) >= MAX_ATTEMPTS;
    if (searchExhausted) providers = providers.filter((p) => p.name !== "claude");
    // Both calls must fit before either starts. The CLI checks a cap only between turns, so a search that overruns
    // its own can still leave too little for the researcher: this check makes that unlikely, not impossible.
    const needed = route.capUsd + (providers.some((p) => p.name === "claude") ? SEARCH_CAP_USD : 0);
    if (remainingUsd(this.run.budget) < needed) {
      throw new Stop("budget_exhausted", `research may cost up to $${needed.toFixed(2)}, more than this production's remaining budget; raise it to continue`);
    }
    let urls: string[] = [];
    let searchCost = 0;
    for (const provider of providers) {
      const found = await this.search(provider, query, fingerprint);
      searchCost += found.charged;
      if (found.outcome.ok) {
        urls = found.outcome.urls;
        break;
      }
      // A search stopped at its own cap ends the run, as in carousel research: the next one would meet the same cap. The cap is
      // fixed for each search, so this is not the production's budget running out and raising the budget changes nothing: the run fails.
      if (found.outcome.code === "budget_exceeded") {
        this.report("research", this.productionId, "failed", "web search reached its per-call limit", started, searchCost || null, null);
        // On its last try Resume cannot search again: it reads the person's links, or there is nothing left to try.
        const left = MAX_ATTEMPTS - (await this.attemptsMade(fingerprint, "research.search"));
        const next = left > 0 ? "Resume searches again, or start a new production with a link to a source in its instruction" : links.length > 0 ? "its tries are used up, so Resume reads only the links in the instruction" : "its tries are used up, so start a new production with a link to a source in its instruction";
        throw new Stop("failed", `the web search reached its fixed $${SEARCH_CAP_USD.toFixed(2)} per-call limit before it found pages, and was charged what it cost; ${next}`);
      }
    }
    if (searchExhausted && urls.length === 0 && links.length > 0) {
      // A free search may have run and found nothing: the message names what did not run, and what did.
      const free = providers.length > 0;
      this.findings.push({ code: "web_search_not_run", severity: "info", message: `${free ? "Claude's web search" : "web search"} was not run again, because its ${MAX_ATTEMPTS} tries for this instruction are used up${free ? ", and the other search found no pages" : ""}; research read only the links in the instruction` });
    }
    // A page whose address the production cannot store is never read: the researcher could not cite it.
    const candidates = candidatePages(links, urls).filter((c) => storableUrl(c.url));
    if (candidates.length === 0) {
      this.report("research", this.productionId, "failed", providers.length > 0 ? "web search found nothing" : searchExhausted ? "web search was not run again (its tries are used up) and the instruction has no link" : "no web search could run and the instruction has no link", started, searchCost || null, null);
      throw new Stop("failed", searchExhausted ? SEARCH_EXHAUSTED : "research found no pages to read; start a new production with a link to a source in its instruction, or Resume to search again");
    }
    this.checkAbort();
    // Stop never waits for a slow page: reading is abandoned the moment the run is stopped.
    const outcomes = await this.untilStopped(untilAborted((this.deps.retrieve ?? retrieveLinks)(candidates.map((c) => c.url)), this.deps.signal));
    this.checkAbort();
    const { pages } = selectPages(candidates, outcomes);
    if (pages.length === 0) {
      this.report("research", this.productionId, "failed", "no page could be read", started, searchCost || null, null);
      // With the search's tries used up, only the person's links were read: Resume would not search again.
      throw new Stop("failed", searchExhausted && urls.length === 0 ? "none of the links in the instruction could be read, and web search has no tries left; start a new production with a link that can be read" : "none of the pages research found could be read; start a new production with a link to a source in its instruction, or Resume to search again");
    }
    const bought = await this.callModel({
      role: "researcher",
      fingerprint,
      step: { kind: "research", unit: this.productionId, started },
      what: "research",
      exhausted: RESEARCHER_EXHAUSTED,
      systemPrompt: RESEARCHER_SYSTEM_PROMPT,
      schema: RESEARCH_SCHEMA,
      input: researchInput(this.doc, pages),
    });
    const costUsd = searchCost + bought.costUsd;
    const parsed = parseResearch(bought.output, pages, this.deps.now());
    if (!parsed.ok) {
      this.report("research", this.productionId, "failed", parsed.message, started, costUsd, bought.model);
      throw new Stop("failed", `research was not usable: ${parsed.message}; Resume tries again`);
    }
    // The text each source names is stored before the proposal is: verification reads exactly what research quoted from.
    const texts = new Map(pages.map((p) => [textHash(p.text), p.text]));
    for (const source of parsed.proposal.sources) await this.deps.service.writeSourceText(this.productionId, texts.get(source.blob)!);
    return { proposal: parsed.proposal, costUsd, model: bought.model };
  }

  /**
   * Asks the researcher about a source collection's transcripts (#407): no
   * search and no page is read. The text of each cited document is stored
   * before the proposal is returned, as for a page.
   */
  private async buySourceResearch(fingerprint: string, reading: Extract<SourceReading, { ok: true }>, started: number): Promise<{ proposal: ResearchProposal; costUsd: number; model: string }> {
    if (this.treatment?.room) return this.buyTreatedResearch(fingerprint, reading, this.treatment, started);
    const bought = await this.callModel({
      role: "researcher",
      fingerprint,
      step: { kind: "research", unit: this.productionId, started },
      what: "research",
      exhausted: RESEARCHER_EXHAUSTED,
      systemPrompt: sourceResearcherPrompt(reading, this.treatment !== null),
      schema: this.treatment ? TREATED_RESEARCH_SCHEMA : SOURCE_RESEARCH_SCHEMA,
      input: this.treatment ? `${this.treatmentText(this.treatment)}\n\n${reading.input}` : reading.input,
    });
    const parsed = parseSourceResearch(bought.output, reading.chunks, this.library!, this.deps.now(), reading.seen, this.seen?.notes ?? null, this.treatment ? MAX_TREATED_CLAIMS : undefined);
    if (!parsed.ok) {
      this.report("research", this.productionId, "failed", parsed.message, started, bought.costUsd, bought.model);
      throw new Stop("failed", `research was not usable: ${parsed.message}; Resume tries again`);
    }
    await this.keepSourceTexts(reading, parsed.proposal.sources);
    return { proposal: parsed.proposal, costUsd: bought.costUsd, model: bought.model };
  }

  private async keepSourceTexts(reading: Extract<SourceReading, { ok: true }>, sources: readonly ResearchSource[]): Promise<void> {
    const texts = new Map([...reading.chunks.map(({ chunk }) => chunk.text), ...reading.seen.map((v) => v.text)].map((text) => [textHash(text), text]));
    for (const source of sources) await this.deps.service.writeSourceText(this.productionId, texts.get(source.blob)!);
  }

  /**
   * Research for a treatment made by the rules of story (#601): in one call, or in one for each movement where one does not
   * hold what it reads. Each call's answer is kept as it is bought, so a run that stops between two never pays for one twice.
   */
  private async buyTreatedResearch(fingerprintOfAll: string, reading: Extract<SourceReading, { ok: true }>, treatment: Treatment, started: number): Promise<{ proposal: ResearchProposal; costUsd: number; model: string }> {
    const calls = reading.calls ?? [reading];
    const most = Math.ceil(treatment.room!.claims / calls.length);
    const found: ResearchProposal[] = [];
    let [costUsd, model] = [0, ""];
    for (const [i, call] of calls.entries()) {
      const unit = `${this.productionId}/movement-${i + 1}`;
      const fp = fingerprint({ kind: "research", unit, inputs: { of: fingerprintOfAll } });
      const kept = calls.length > 1 ? await this.deps.ledger.readStep(fp.fingerprint) : null;
      if (kept?.status === "succeeded" && isResearchProposal(kept.proposal)) {
        found.push(kept.proposal);
        model ||= kept.model ?? "";
        continue;
      }
      const bought = await this.callModel({ role: "researcher", fingerprint: calls.length > 1 ? fp.fingerprint : fingerprintOfAll, step: { kind: "research", unit: this.productionId, started }, what: "research", exhausted: RESEARCHER_EXHAUSTED, systemPrompt: craftResearcherPrompt(call, most), schema: craftResearchSchema(most), input: `${this.treatmentText(treatment)}\n\n${call.input}` });
      costUsd += bought.costUsd;
      model = bought.model;
      const answer = craftClaims(bought.output, most);
      const parsed = parseSourceResearch(answer.output, call.chunks, this.library!, this.deps.now(), call.seen, this.seen?.notes ?? null, answer.most);
      if (!parsed.ok) {
        this.report("research", this.productionId, "failed", parsed.message, started, costUsd, bought.model);
        throw new Stop("failed", `research was not usable: ${parsed.message}; Resume tries again`);
      }
      await this.keepSourceTexts(call, parsed.proposal.sources);
      if (calls.length > 1) await this.deps.ledger.writeStep(this.record("research", unit, fp, { proposal: parsed.proposal, costUsd: bought.costUsd, model: bought.model }));
      found.push(parsed.proposal);
    }
    return { proposal: joinedResearch(found), costUsd, model };
  }

  /** Settles with `work`, or ends the pass as stopped the moment the person stops the run; anything else `work` throws is left to throw. */
  private async untilStopped<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (this.deps.signal.aborted) throw new Stop("stopped", null);
      throw error;
    }
  }

  /**
   * One web search; a Claude web search is a paid call, reserved and charged like a model call. One the
   * person stopped, or that its time limit stopped, is charged its whole reservation, never the figure the
   * CLI printed while it was being stopped; so is one whose cost could not be read. One its time limit stopped is made
   * once more, as a model call is (#592), where the budget still covers it and the researcher after it.
   */
  private async search(provider: SearchProvider, query: string, fingerprint: string, again = false): Promise<{ outcome: SearchOutcome; charged: number }> {
    if (provider.name !== "claude") return { outcome: await provider.search(query, this.deps.signal), charged: 0 };
    const attempt = await this.reserve({ fingerprint, role: "research.search", model: "claude-web-search", effort: "default", capUsd: SEARCH_CAP_USD, exhausted: SEARCH_EXHAUSTED });
    const outcome = await provider.search(query, this.deps.signal, { budgetUsd: SEARCH_CAP_USD });
    const stopped = outcome.ok ? undefined : outcome.stopped;
    const cancelled = this.deps.signal.aborted || stopped === "cancelled";
    // As for a model call (`ModelRuntime.call`), a cost that is not a finite, non-negative number is no settled account, and a
    // negative or non-finite figure must never reduce what the run has spent: the whole cap is charged.
    const reported = outcome.costUsd;
    const invalidCost = reported !== null && reported !== undefined && !(typeof reported === "number" && Number.isFinite(reported) && reported >= 0);
    const unsettled = cancelled || stopped === "timed_out" || outcome.costUnknown === true || invalidCost;
    const status = cancelled ? "cancelled" : unsettled ? "uncertain" : outcome.ok ? "succeeded" : "failed";
    // A search that never launched spent nothing; one with no settled account is charged its whole cap.
    const charged = await this.settle(attempt, { status, costUsd: unsettled ? null : (outcome.costUsd ?? 0), model: attempt.model });
    if (cancelled) throw new Stop("stopped", null);
    if (stopped === "timed_out" && !again && (await this.attemptsMade(fingerprint, "research.search")) < MAX_ATTEMPTS && this.affords(SEARCH_CAP_USD + this.deps.runtime.route("researcher").capUsd)) {
      const second = await this.search(provider, query, fingerprint, true);
      return { ...second, charged: charged + second.charged };
    }
    return { outcome, charged };
  }

  // -- what is seen ------------------------------------------------------------------

  /** Reads what the library has seen of this run's footage, for a run started since it could be used (#536, #537). */
  private async readSeen(): Promise<void> {
    const source = this.run.source;
    if (!this.library || !this.deps.moments || !(source?.choosesFootage || source?.readsSeen)) return;
    const collection = this.library.collection(source.collectionId);
    const held = await this.deps.moments.holds(collection?.mediaIds ?? []);
    let unread: UnreadFilms | null = null;
    if (collection) {
      const watched = new Set(held.watched.map((u) => u.mediaId));
      const mediaIds = new Set(collection.mediaIds.filter((id) => !watched.has(id)));
      // A source names its film by title only, and the finder names only the films it can read, so the others are named here.
      const named = (this.doc.research?.sources ?? []).some(isSeenSource) ? [...mediaIds] : [];
      const titles = await Promise.all(named.map(async (id) => {
        const name = held.nameOf(id) || ((await this.deps.service.footageName(id)) ?? "");
        return [seenTitle(name), accountTitle(name)];
      }));
      unread = { mediaIds, titles: new Set(titles.flat()) };
    }
    this.seen = { ...held, notes: new SeenNotes(source.readsSeen ? held.watched : [], held.nameOf), unread };
  }

  /**
   * Whether a passage cited from notes of what is seen cannot be looked for now (#537), because its film is in the
   * collection and its notes cannot be read. False for a film whose notes are read and no longer say it, and for one no
   * longer in the collection: neither is worth waiting for, so its passage is missing.
   */
  private noteAway(quote: string, title: string): boolean {
    if (!this.seen?.unread) return true;
    return this.seen.unread.titles.has(title) && !this.seen.notes.of(quote, title);
  }

  /** Whether a scene shows moments chosen (#536) from a film of the collection whose notes cannot be read now: without its titles it would be laid out differently. */
  private async choiceAway(): Promise<boolean> {
    const away = this.seen?.unread?.mediaIds;
    if (!this.run.source?.choosesFootage || !away?.size) return false;
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      if (hasQuotedLine(this.doc, scene) || heldBy(this.doc, scene)) continue;
      const kept = await this.deps.ledger.readStep(this.choiceFingerprint(scene.id, spokenLines(this.doc, scene, this.narratableIds())).fingerprint);
      if (kept?.status === "succeeded" && isLineFootage(kept.proposal) && kept.proposal.some((l) => l.moments.some((m) => away.has(m.mediaId)))) return true;
    }
    return false;
  }

  /** What a scene's choice of footage is kept for: what its narrated lines say. */
  private choiceFingerprint(sceneId: string, lines: ReadonlyArray<{ id: string; text: string }>) {
    return fingerprint({ kind: "choose-footage", unit: sceneId, inputs: { lines: lines.map(({ id, text }) => ({ id, text })), version: FOOTAGE_CHOICE_VERSION, ...(this.craft ? { onWords: WORD_EDITOR_VERSION } : {}) } });
  }

  /** The moments a claim's evidence of what is seen is about (#537), in order, each once. */
  private seenMoments(claim: Pick<Claim, "evidence"> | undefined): SeenMoment[] {
    const sources = new Map((this.doc.research?.sources ?? []).map((s) => [s.id, s]));
    const found = new Map<string, SeenMoment>();
    for (const e of claim?.evidence ?? []) {
      const source = sources.get(e.sourceId);
      const seen = source && isSeenSource(source) ? this.seen?.notes.of(e.quote, source.title) : null;
      if (seen && !found.has(`${seen.mediaId}/${seen.moment.id}`)) found.set(`${seen.mediaId}/${seen.moment.id}`, seen);
    }
    return [...found.values()];
  }

  /**
   * The scenes research reads in a collection longer than one call reads (#537): planned from what every watched video is
   * about, proposed by the library's index and chosen for the story by one editor's call. Both answers are kept for the
   * instruction and the collection, never for how much of it is watched, so a run resumed or repeated reads the same
   * scenes and pays once; "watched" is how many videos the choice was made among, and "reads" how research reads it (#579),
   * absent for one made before that was kept. Null when none were kept and `buy` is false.
   */
  private async findFootage(buy: boolean): Promise<{ scenes: FoundScene[]; watched: number; reads?: string } | null> {
    const seen = this.seen!;
    const unit = this.productionId;
    const started = Date.now();
    const source = this.run.source!;
    const inputs = {
      instruction: this.doc.brief.objective?.value ?? "",
      questions: this.doc.research?.questions ?? [],
      collectionId: source.collectionId,
      mediaIds: source.mediaIds ?? null,
      ...(this.doc.brief.playbook ? { playbook: this.doc.brief.playbook } : {}),
      version: FIND_FOOTAGE_VERSION,
    };
    const planFp = fingerprint({ kind: "find-footage", unit, inputs: { ...inputs, part: "plan" } });
    const scenesFp = fingerprint({ kind: "find-footage", unit, inputs: { ...inputs, part: "scenes" } });
    const kept = await this.deps.ledger.readStep(scenesFp.fingerprint);
    if (kept?.status === "succeeded" && isFoundFootage(kept.proposal)) {
      if (!hasResearch(this.doc)) this.report("find-footage", unit, "reused", "the scenes found earlier for this instruction", started);
      return { scenes: kept.proposal, watched: Number(kept.outputs.watched), reads: kept.outputs.reads };
    }
    if (!buy) return null;
    const call = { role: "footage.editor" as const, step: { kind: "find-footage" as const, unit, started } };
    const brief = briefPart(this.doc);
    const failed = (why: string, paid: { costUsd: number; model: string }) => {
      this.report("find-footage", unit, "failed", why, started, paid.costUsd, paid.model);
      return new Stop("failed", `the search of the footage was not usable: ${why}; Resume tries again`);
    };
    let cost = 0;
    const planned = await this.deps.ledger.readStep(planFp.fingerprint);
    let searches = planned?.status === "succeeded" && isFootagePlan(planned.proposal) ? planned.proposal : null;
    let candidates = searches ? footageCandidatesFor(searches, seen.index, seen.nameOf) : [];
    if (!searches || candidates.length === 0) {
      const plan = await this.callModel({ ...call, fingerprint: planFp.fingerprint, what: "the plan of what to look for", exhausted: FIND_EXHAUSTED, systemPrompt: PLAN_FOOTAGE_SYSTEM_PROMPT, schema: PLAN_FOOTAGE_SCHEMA, input: planFootageInput(brief, seen.watched, seen.nameOf) });
      searches = parseFootagePlan(plan.output);
      if (!searches) throw failed("the plan names nothing to look for", plan);
      candidates = footageCandidatesFor(searches, seen.index, seen.nameOf);
      // A plan that finds nothing is not kept: Resume then plans again, and no choice among nothing is paid for.
      if (candidates.length === 0) throw failed("nothing in its watched videos answers the plan's searches", plan);
      cost += plan.costUsd;
      await this.deps.ledger.writeStep(this.record("find-footage", unit, planFp, { proposal: searches, costUsd: plan.costUsd, model: plan.model }));
    }
    const chosen = await this.callModel({ ...call, fingerprint: scenesFp.fingerprint, what: "the choice of scenes to research", exhausted: FIND_EXHAUSTED, systemPrompt: FIND_FOOTAGE_SYSTEM_PROMPT, schema: FIND_FOOTAGE_SCHEMA, input: findFootageInput(brief, searches, candidates, seen.nameOf) });
    const found = parseFoundFootage(chosen.output, candidates);
    if (!found || found.length === 0) throw failed("no scene was chosen", chosen);
    cost += chosen.costUsd;
    const videos = new Set(found.map((f) => f.mediaId)).size;
    await this.deps.ledger.writeStep(this.record("find-footage", unit, scenesFp, { proposal: found, costUsd: chosen.costUsd, model: chosen.model, outputs: { videos: String(videos), watched: String(seen.watched.length), reads: READS_MOMENTS } }));
    this.report("find-footage", unit, "ran", `${found.length} moments of ${videos} ${videos === 1 ? "video" : "videos"} chosen from ${candidates.length} read, after ${searches.length} searches of ${seen.watched.length} videos`, started, cost, chosen.model);
    return { scenes: found, watched: seen.watched.length, reads: READS_MOMENTS };
  }

  /**
   * The idea a video argues and the treatment that tells it (#585): an idea chosen from what every watched video is about,
   * then tested against the moments the library's index proposes for it, and built as a chain of events. Kept for the
   * instruction, the length and the collection, as `findFootage` keeps its choice, so a run resumed or repeated pays once.
   * Null when none is kept and `buy` is false.
   */
  private async settleTreatment(buy: boolean): Promise<SettledTreatment | null> {
    const seen = this.seen!;
    const unit = this.productionId;
    const started = Date.now();
    const source = this.run.source!;
    const { objective, playbook, targetDurationMs } = this.doc.brief;
    const inputs = { instruction: objective?.value ?? "", questions: this.doc.research?.questions ?? [], collectionId: source.collectionId, mediaIds: source.mediaIds ?? null, target: targetDurationMs, ...(playbook ? { playbook } : {}), version: this.craft ? CRAFT_TREATMENT_VERSION : TREATMENT_VERSION };
    const room = this.craft ? storyRoom((targetDurationMs.min + targetDurationMs.max) / 2000) : null;
    const ideaFp = fingerprint({ kind: "find-footage", unit, inputs: { ...inputs, part: "idea" } });
    const treatmentFp = fingerprint({ kind: "find-footage", unit, inputs: { ...inputs, part: "treatment" } });
    const kept = settledIn(await this.deps.ledger.readStep(treatmentFp.fingerprint));
    if (kept) {
      if (!hasResearch(this.doc)) this.report("find-footage", unit, "reused", "the idea and treatment settled earlier for this instruction", started);
      return kept;
    }
    if (!buy) return null;
    const call = { role: "director.treatment" as const, step: { kind: "find-footage" as const, unit, started }, exhausted: FIND_EXHAUSTED };
    const brief = `${briefPart(this.doc)}\nLength asked for: ${Math.round(targetDurationMs.min / 1000)} to ${Math.round(targetDurationMs.max / 1000)} seconds`;
    const failed = (why: string, paid: { costUsd: number; model: string }) => {
      this.report("find-footage", unit, "failed", why, started, paid.costUsd, paid.model);
      return new Stop("failed", `the idea for this video was not usable: ${why}; Resume tries again`);
    };
    let cost = 0;
    const had = await this.deps.ledger.readStep(ideaFp.fingerprint);
    let chosen = had?.status === "succeeded" && isChosenIdea(had.proposal) ? had.proposal : null;
    let candidates = chosen ? footageCandidatesFor(chosen.searches, seen.index, seen.nameOf) : [];
    // More may have been watched between the idea and the treatment; what was missing when the idea was had is what the person is told.
    let watched = had?.outputs.watched ?? String(seen.watched.length);
    if (!chosen || candidates.length === 0) {
      watched = String(seen.watched.length);
      const idea = await this.callModel({ ...call, fingerprint: ideaFp.fingerprint, what: "the idea for the video", systemPrompt: room ? craftIdeaPrompt(room.searches) : IDEA_SYSTEM_PROMPT, schema: room ? craftIdeaSchema(room.searches) : IDEA_SCHEMA, input: planFootageInput(brief, seen.watched, seen.nameOf) });
      chosen = parseIdea(idea.output, room?.searches);
      if (!chosen) throw failed("no idea came with what to look for", idea);
      candidates = footageCandidatesFor(chosen.searches, seen.index, seen.nameOf);
      // As with a plan that finds nothing, an idea without footage is not kept.
      if (candidates.length === 0) throw failed("nothing in its watched videos answers the idea", idea);
      cost += idea.costUsd;
      await this.deps.ledger.writeStep(this.record("find-footage", unit, ideaFp, { proposal: chosen, costUsd: idea.costUsd, model: idea.model, outputs: { watched } }));
    }
    const answer = await this.callModel({ ...call, fingerprint: treatmentFp.fingerprint, what: "the treatment of the video", systemPrompt: room ? craftTreatmentPrompt(room.long) : TREATMENT_SYSTEM_PROMPT, schema: room ? craftTreatmentSchema(room.long) : TREATMENT_SCHEMA, input: treatmentInput(brief, chosen, candidates, seen.nameOf) });
    const parsed = parseTreatment(answer.output, candidates, room ?? undefined);
    if (!parsed.ok) throw failed(parsed.message, answer);
    cost += answer.costUsd;
    const { treatment } = parsed;
    const record = this.record("find-footage", unit, treatmentFp, { proposal: treatment, costUsd: answer.costUsd, model: answer.model, outputs: { watched, collection: String(this.library!.collection(source.collectionId)!.mediaIds.length) } });
    await this.deps.ledger.writeStep(record);
    const videos = new Set(treatment.events.flatMap((e) => e.moments.map((m) => m.mediaId))).size;
    this.report("find-footage", unit, "ran", `an idea chosen from ${chosen.others.length + 1}, tested against ${candidates.length} moments: ${excerpt(treatment.thesis)} It is told in ${treatment.events.length} events${treatment.movements ? ` in ${treatment.movements.length} movements` : ""} from ${videos} ${videos === 1 ? "video" : "videos"}`, started, cost, answer.model);
    return settledIn(record);
  }

  /**
   * Reads the films' own subtitles where the treatment's moments are (#600), once and before anything is researched there,
   * and works from then on with what they say. True when they changed what this pass reads. Where they cannot be read the
   * video is made from the transcripts, and says so.
   */
  private async readSubtitles(treatment: Treatment): Promise<boolean> {
    const { hearing, library } = this.deps;
    if (!this.craft || !hearing || !library || !this.seen) return false;
    if ((await keptFilmWords(this.deps.ledger, this.productionId)) !== null) return false;
    const started = Date.now();
    const moments = new Map(this.seen.watched.map((u) => [u.mediaId, new Map(u.moments.map((m) => [m.id, m]))]));
    const places = (treatment.room ? readingOrder(treatment).slice(0, treatment.room.moments) : momentsToRead(treatment)).flatMap(({ mediaId, momentId }) => {
      const moment = moments.get(mediaId)?.get(momentId);
      return moment ? [{ mediaId, startUs: moment.startUs, endUs: moment.endUs }] : [];
    });
    const { changed, films, unread } = await readFilmWords(hearing, library, stretchesToRead((id) => library.analysis(id), places), this.deps.signal);
    this.checkAbort();
    const findings: Finding[] = unread > 0 ? [{ code: "subtitles_not_read", severity: "info", message: `the subtitles of ${unread} of the ${films} films this video is made from could not be read here, or not everywhere, or leave out most of what is said, so what is said there is taken from the transcript, which can mishear a word; subtitles kept as pictures need Tesseract installed on this computer` }] : [];
    await this.deps.ledger.writeStep(this.record("find-footage", this.productionId, filmWordsFingerprint(this.productionId), { proposal: changed, findings }));
    this.findings.push(...findings);
    this.corrected = await libraryOf(this.run, library, this.deps.ledger, this.productionId);
    this.report("find-footage", this.productionId, "ran", `read all the subtitles of ${films - unread} of ${films} films where the video's moments are`, started);
    return changed.length > 0;
  }

  /** The treatment the production's research was made from (#585): the one its script is written to, whatever the person has changed in the brief since. */
  private async researchedTreatment(): Promise<SettledTreatment | null> {
    const research = await this.lastRecord("research", this.productionId);
    // Research recorded before it named its treatment is asked for by the brief as it is now.
    const settled = research?.outputs.treatment ? settledIn(await this.deps.ledger.readStep(research.outputs.treatment)) : await this.settleTreatment(false);
    if (!settled && research?.inputs.treatment && !this.doc.script) {
      this.findings.push({ code: "treatment_not_read", severity: "info", message: "the idea and the treatment this video was researched from can no longer be read, so its script is written from the research alone" });
    }
    return settled;
  }

  /** Works from a settled treatment (#585): keeps the length its footage bears where that is clearly shorter than asked, and says what the person would not otherwise know of it. */
  private async workFrom(settled: SettledTreatment | null): Promise<void> {
    this.treatment = settled?.treatment ?? null;
    const asked = this.doc.brief.targetDurationMs;
    // Judged for the length asked for then: another the person has asked for since is theirs.
    const target = settled && settled.target === digest(asked) ? shorterLength(this.doc, settled.treatment.seconds) : null;
    const shorter = target ? { target, asked } : undefined;
    if (digest(shorter ?? null) !== digest(this.run.shorter ?? null)) {
      if (shorter) this.run.shorter = shorter;
      else delete this.run.shorter;
      await this.save();
    }
    if (!settled) return;
    if (settled.watched < settled.collection) {
      this.findings.push({ code: "footage_partly_searched", severity: "info", message: `the idea for this video was chosen from ${settled.watched} of the ${settled.collection} videos in the source collection, the ones watched by then; a new production chooses it from the ones watched since as well` });
    }
    if (target) {
      const seconds = (ms: number) => Math.round(ms / 1000);
      this.findings.push({ code: "footage_bears_less", severity: "info", message: `the footage bears about ${settled.treatment.seconds} seconds of this idea, less than the ${seconds(asked.min)} to ${seconds(asked.max)} seconds the brief asks for, so the video is made to about that length and not filled up; a new production with more footage or a wider idea can be longer` });
    }
  }

  /** The treatment as a model reads it, its videos by name. */
  private treatmentText(treatment: Treatment, claims?: Parameters<typeof treatmentPart>[2]): string {
    return treatmentPart(treatment, (mediaId) => this.seen?.nameOf(mediaId) ?? "", claims);
  }

  /** The treatment for the writer, each event with the claims it may be told by; null when the video has none. */
  private treatmentFor(claims: readonly NarratableClaim[], offer: SourceOffer): string | null {
    return this.treatment && this.treatmentText(this.treatment, (event) => claimsOf(event, claims, offer));
  }

  // -- claim verification ----------------------------------------------------------

  /**
   * Verifies every claim whose verdict is not current (#344): each in its own
   * call that holds only the claim and its cited passages, at most
   * VERIFY_CONCURRENCY at once, then all new verdicts committed in one service
   * run. A verdict is current while it describes the claim's content and was
   * made under this prompt and rubric: a change to one claim re-verifies only
   * that claim, a version bump re-verifies each claim once, and an undo or
   * restore to content judged before reuses the recorded verdict with no new
   * call. A verdict the step ledger knows nothing about (a lost ledger, one
   * made elsewhere) is kept, as research is.
   *
   * A claim that cannot be given a verdict (its attempts are used up, or the
   * verdict stored for it is damaged) stays unassessed, which nothing
   * narrates, and the pass says so and goes on. Any other failure stops the
   * pass, but only after the verdicts already bought are committed. `only` are claims made since for a correction (#601).
   */
  private async verifyClaims(only?: ReadonlySet<string>): Promise<void> {
    if (this.run.pipeline !== "narrated") return;
    const earlier = new Map<string, StepRecord[]>();
    for (const record of await this.deps.ledger.listSteps()) if (record.kind === "verify-claim") earlier.set(record.unit, [...(earlier.get(record.unit) ?? []), record]);
    const pending: VerifyWork[] = [];
    // A run made from a source collection reads a transcript passage in its window through the source library (#408).
    // Without the library a verdict a claim about the footage holds is kept as it is, and one with none waits for the library, as research does: nothing is judged, bought or cleared.
    // The same holds for a claim resting on what is seen while its film's notes cannot be read (#537). Once the script tells such a claim, or a scene shows
    // moments chosen from such a film, the pass waits here: what is made of them would otherwise be written, bought or laid out again without them.
    const collectionId = this.run.source?.collectionId ?? null;
    const claims = (this.doc.research?.claims ?? []).filter((c) => needsVerification(c) && (!only || only.has(c.id)));
    const told = new Set(this.scriptLines().flatMap((l) => l.claimIds));
    const restsOnSeen = (c: Claim) => this.evidenceSources(c).some((s) => s !== null && isSeenSource(s));
    const waits = this.unread(claims.filter((c) => !currentVerification(this.doc, c) || (told.has(c.id) && restsOnSeen(c)))) ?? ((await this.choiceAway()) ? "notes" : null);
    if (waits) {
      this.report("verify-claim", this.productionId, "failed", `${UNREAD[waits]}, which its claims or scenes rest on`, Date.now());
      throw new Stop("failed", waits === "library" ? NO_SOURCE_LIBRARY : NO_NOTES);
    }
    const chunks = collectionId !== null && this.library ? chunksByBlob(this.library, collectionId) : null;
    for (const claim of claims) {
      const started = Date.now();
      const unread = this.unread([claim]);
      if (unread) {
        this.report("verify-claim", claim.id, "reused", `kept as it is: ${UNREAD[unread]}, which it rests on`, started);
        continue;
      }
      const windows = chunks && this.library ? this.transcriptWindows(claim, this.library, chunks) : null;
      // Only a claim citing a transcript names its windows: every other claim's fingerprint is exactly what it was before #408.
      const inputs: Record<string, unknown> = { basis: claimBasis(this.doc, claim), prompt: VERIFY_PROMPT_VERSION, rubric: VERIFY_RUBRIC_VERSION };
      if (windows) Object.assign(inputs, { transcripts: windows, layout: TRANSCRIPT_LAYOUT_VERSION, ...(windows.some(isSeenWindow) ? { seen: SEEN_LAYOUT_VERSION } : {}), ...(this.craft && notesIn([windows]).some(isRemembered) ? { remembered: REMEMBERED_VERSION } : {}) });
      const fp = fingerprint({ kind: "verify-claim", unit: claim.id, inputs });
      const records = earlier.get(claim.id) ?? [];
      const made = records.find((r) => r.status === "succeeded" && r.fingerprint === fp.fingerprint);
      const held = currentVerification(this.doc, claim);
      // The document's verdict is current only if it is the one made under these versions: an undo or a restore can bring back an older version's verdict for the same content.
      if (held && (made ? sameVerification(made.proposal, held) : records.length === 0)) this.report("verify-claim", claim.id, "reused", made ? "unchanged" : "assessed before this ledger; kept as it is", started);
      else pending.push({ claim, fp, started, records, windows });
    }
    if (pending.length === 0) return;
    const outcome = await eachLimited(pending, VERIFY_CONCURRENCY, (work, stopped) => this.verifyClaim(work, stopped));
    const done = outcome.results.filter((r): r is Verified => r.kind === "verdict");
    const unassessed = outcome.results.filter((r): r is Unassessed => r.kind === "unassessed");
    for (const u of unassessed) {
      // Information, not a decision for the person: nothing narrates the claim, so the run is not held before review for it.
      this.findings.push({ code: "claim_not_verified", severity: "info", message: `the claim "${excerpt(u.claim.text)}" could not be verified (${u.why}) and will not be narrated; ${CLAIM_RETRY}` });
      this.report("verify-claim", u.claim.id, "failed", u.why, u.started);
      this.deps.log("claim_not_verified", { productionId: this.productionId, claimId: u.claim.id });
    }
    // A claim left unassessed holds no verdict: one made under earlier versions is cleared, so nothing narrates what could not be verified now.
    const cleared = unassessed.filter((u) => currentVerification(this.doc, u.claim));
    let commitFailure: unknown;
    try {
      await this.commit("Claim verification", [
        ...done.map((d) => ({ id: d.record.changeSetId!, ops: [{ op: "setClaimVerification", claimId: d.claim.id, verification: d.record.proposal as ClaimVerification }] as ProductionOp[] })),
        ...cleared.map((u) => ({ id: `cs-unverify-${digest([u.claim.id, this.doc.revision]).slice(0, 16)}`, ops: [{ op: "setClaimVerification", claimId: u.claim.id, verification: null }] as ProductionOp[] })),
      ]);
      const counts = new Map<string, number>();
      for (const d of done) {
        const verification = d.record.proposal as ClaimVerification;
        counts.set(verification.verdict, (counts.get(verification.verdict) ?? 0) + 1);
        await this.deps.ledger.writeStep({ ...d.record, status: "succeeded", outputs: { verdict: verification.verdict }, at: this.deps.now() });
        this.report("verify-claim", d.claim.id, d.reused ? "reused" : "ran", d.why, d.started, d.cost, d.model);
      }
      if (done.length > 0) {
        const summary = CLAIM_VERDICTS.filter((v) => counts.has(v)).map((v) => `${counts.get(v)} ${v}`).join(", ");
        this.findings.push({ code: "claims_verified", severity: "info", message: `${done.length} claim${done.length === 1 ? "" : "s"} assessed against ${done.length === 1 ? "its" : "their"} cited passages: ${summary}` });
        this.deps.log("claims_verified", { productionId: this.productionId, claims: done.length, ...Object.fromEntries(counts) });
      }
    } catch (error) {
      commitFailure = error;
    }
    // What stopped the work is what the run reports; a commit that failed too is left for the next pass, which commits the stored verdicts.
    if (outcome.failed) throw outcome.failure;
    if (commitFailure) throw commitFailure;
  }

  /** The source of each piece of a claim's evidence, in order; null for one the dossier does not hold. */
  private evidenceSources(claim: Claim): Array<ResearchSource | null> {
    const sources = new Map((this.doc.research?.sources ?? []).map((s) => [s.id, s]));
    return (claim.evidence ?? []).map((e) => sources.get(e.sourceId) ?? null);
  }

  /**
   * What is missing to read what any of these claims cites from a run's footage: the source library, or the notes of what
   * is seen (#537) in a film it cites. Null when nothing is: only footage that can be read says whether a passage is still
   * there.
   */
  private unread(claims: readonly Claim[]): keyof typeof UNREAD | null {
    if (!this.run.source) return null;
    const cites = (is: (source: ResearchSource, quote: string) => boolean) => claims.some((c) => this.evidenceSources(c).some((s, i) => s !== null && is(s, c.evidence![i].quote)));
    if (!this.library) return cites(isFootageSource) ? "library" : null;
    return cites((source, quote) => isSeenSource(source) && this.noteAway(quote, source.title)) ? "notes" : null;
  }

  /** Each piece of a claim's evidence read in its transcript window (#408), or the note of its moment (#537); null when the claim cites no footage. */
  private transcriptWindows(claim: Claim, library: SourceLibrary, chunks: ReadonlyMap<string, TranscriptChunk>): TranscriptWindows | null {
    const sources = this.evidenceSources(claim);
    if (!sources.some((s) => s && isFootageSource(s))) return null;
    // Words cited beside a note say when they are said and, when that note is of their moment, by whom.
    const moments = sources.some((s) => s && isSeenSource(s)) ? this.seenMoments(claim) : null;
    return (claim.evidence ?? []).map((e, i) => {
      const source = sources[i];
      if (source && isSeenSource(source)) {
        const seen = this.seen?.notes.of(e.quote, source.title);
        return seen ? { title: source.title, note: seen.note, at: { inUs: seen.moment.startUs, outUs: seen.moment.endUs } } : "missing-note";
      }
      if (!source || !isTranscriptSource(source)) return null;
      return transcriptWindow(library, chunks, this.run.source!.collectionId, source.blob, e.quote, moments && { title: source.title, moments }) ?? "missing";
    });
  }

  /**
   * The observations' quotes in the transcript windows the verifier reads them in (#482), for what a source-driven run's
   * critic, repairer and reviser read and name: by claim id, for each claim given that is in the dossier. Null in a run
   * made from the web; "unavailable" when the run is made from a source collection and no library is available, or some
   * of these claims rest on notes that cannot be read now (#537).
   */
  private observationWindows(claimIds: readonly string[]): { byClaim: Map<string, TranscriptWindows | null>; claims: Map<string, Claim>; digest: unknown; perClaim: Array<[string, string]> } | "unavailable" | null {
    const collectionId = this.run.source?.collectionId ?? null;
    if (collectionId === null) return null;
    const library = this.library;
    if (!library) return "unavailable";
    this.chunks ??= chunksByBlob(library, collectionId);
    const claims = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    if (this.unread(claimIds.flatMap((id) => claims.get(id) ?? []))) return "unavailable";
    const byClaim = new Map<string, TranscriptWindows | null>();
    for (const id of [...new Set(claimIds)].sort()) {
      const claim = claims.get(id);
      if (claim) byClaim.set(id, this.transcriptWindows(claim, library, this.chunks));
    }
    return { byClaim, claims, digest: [TRANSCRIPT_LAYOUT_VERSION, [...byClaim]], perClaim: [...byClaim].map(([id, w]) => [id, digest([TRANSCRIPT_LAYOUT_VERSION, w])]) };
  }

  /** A prompt with what its model is told about notes of what is seen, and in a run made since #601 about scenes shown as a memory. */
  private seenRules(prompt: string, byClaim: ReadonlyMap<string, TranscriptWindows | null> | null, asked: "writer" | "editor"): string {
    const windows = byClaim === null ? null : [...byClaim.values()];
    const usual = withSeenRule(prompt, windows);
    return this.craft ? withRememberedRule(usual, notesIn(windows), asked) : usual;
  }

  /** Reports a step that has to read the observations in the footage and cannot now, and returns what stops the pass. */
  private cannotRead(kind: StepKind, unit: string, started: number): Stop {
    const missing = this.library ? "notes" : "library";
    this.report(kind, unit, "failed", `${UNREAD[missing]}, which the observations rest on`, started);
    return new Stop("failed", missing === "library" ? NO_SOURCE_LIBRARY_EDITORIAL : NO_NOTES);
  }

  /** One claim's verdict: recorded earlier for this content, decided without a call when no passage is stored, or the verifier's. */
  private async verifyClaim(work: VerifyWork, stopped: () => boolean): Promise<VerifyResult> {
    const { claim, fp, started } = work;
    const basis = claimBasis(this.doc, claim);
    // A record of these exact inputs that was kept or is being committed is used again, valid or not: a damaged one leaves the claim unassessed, it never buys a verdict again.
    const stored = await this.deps.ledger.readStep(fp.fingerprint);
    if (stored?.status === "committing" || stored?.status === "succeeded") {
      if (!isStoredVerification(stored.proposal, basis)) return { kind: "unassessed", claim, started, why: "the verdict stored for it is not valid" };
      return { kind: "verdict", claim, record: stored, why: "the verdict made earlier for this content; no new model call", cost: null, model: null, started, reused: true };
    }
    const passages: LocatedPassage[] = [];
    // Which kinds of passage are missing: when only the footage's are, the reason says the collection changed rather than the stored text (#408).
    const lost = new Set<MissingFrom>();
    for (const [i, evidence] of (claim.evidence ?? []).entries()) {
      const source = this.doc.research!.sources.find((s) => s.id === evidence.sourceId);
      // A transcript passage is read in the window the fingerprint names, never cut from the stored text (#408).
      const window = work.windows?.[i] ?? null;
      if (window === "missing" || window === "missing-note") {
        lost.add(window === "missing" ? "transcript" : "footage");
        continue;
      }
      if (source && window) {
        passages.push({ sourceTitle: source.title, quote: evidence.quote, ...(isSeenWindow(window) ? { seen: window } : { transcript: window }) });
        continue;
      }
      const text = source ? await this.deps.service.readSourceText(this.productionId, source.blob) : null;
      const at = text ? locateQuote(text, evidence.quote) : null;
      if (!source || !text || !at) {
        lost.add("source");
        continue;
      }
      passages.push({ sourceTitle: source.title, quote: evidence.quote, context: contextAround(text, at) });
    }
    const missingFrom: MissingFrom = lost.size === 0 || lost.has("source") ? "source" : lost.has("footage") ? "footage" : "transcript";
    let verification: ClaimVerification;
    let cost: number | null = null;
    let model: string | null = null;
    let why: string;
    if (passages.length === 0) {
      verification = unsupportedWithoutPassages(basis, (claim.evidence?.length ?? 0) > 0, missingFrom);
      why = `no cited passage is in ${missingFrom === "source" ? "a stored source" : MISSING_PLACE[missingFrom]}; unsupported without a model call`;
    } else {
      // Checked here, not left to the reservation, so a claim out of attempts never stops the claims beside it.
      if ((await this.attemptsMade(fp.fingerprint, "verifier")) >= MAX_ATTEMPTS) return { kind: "unassessed", claim, started, why: `${MAX_ATTEMPTS} attempts did not give a usable verdict` };
      let bought: { output: unknown; costUsd: number; model: string };
      try {
        bought = await this.callModel({
          role: "verifier",
          fingerprint: fp.fingerprint,
          step: { kind: "verify-claim", unit: claim.id, started },
          what: "a claim's verification",
          exhausted: `a claim's verification was attempted ${MAX_ATTEMPTS} times without a usable verdict; ${CLAIM_RETRY}`,
          systemPrompt: this.craft ? withRememberedRule(verifierPrompt(passages), notesIn([work.windows]), "verifier") : verifierPrompt(passages),
          schema: VERIFY_SCHEMA,
          input: verifyInput(claim, passages),
          unless: stopped,
        });
      } catch (error) {
        if (error instanceof Skipped) return { kind: "skipped" };
        throw error;
      }
      cost = bought.costUsd;
      model = bought.model;
      const judged = parseVerdict(bought.output);
      const verdict = judged ? verificationOf(judged, lost.size > 0 ? "missing" : "found", basis, missingFrom) : null;
      if (!verdict || !isStoredVerification(verdict, basis)) {
        this.report("verify-claim", claim.id, "failed", "the verdict was not in the requested shape", started, cost, model);
        throw new Stop("failed", "a claim's verification was not usable; Resume tries again");
      }
      verification = verdict;
      // An edit clears a claim's verdict, so a claim with none was edited when the ledger holds records of it; one that keeps a current verdict is here because the versions changed.
      why = claim.verification ? (currentVerification(this.doc, claim) ? unchangedClaimWhy(work) : "the claim changed since it was verified") : work.records.length > 0 ? "the claim changed since it was verified" : "not verified yet";
    }
    const record = this.record("verify-claim", claim.id, fp, { status: "committing", proposal: verification, changeSetId: `cs-verify-${fp.fingerprint.slice(0, 16)}`, costUsd: cost, model });
    await this.deps.ledger.writeStep(record);
    return { kind: "verdict", claim, record, why, cost, model, started, reused: false };
  }

  // -- narrated script ---------------------------------------------------------------

  /** The content basis of each claim a line cites, by id (null for one not in the dossier): what the line memory keeps of them (#356). */
  private claimBases(claimIds: readonly string[]): ClaimBases {
    const claims = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    return new Map(claimIds.map((id) => {
      const claim = claims.get(id);
      return [id, claim ? claimBasis(this.doc, claim) : null];
    }));
  }

  /** The content basis of each claim a line cites, as one digest: what changes when any of them is corrected. */
  private citesDigest(claimIds: readonly string[]): string {
    return citesOf(claimIds, this.claimBases(claimIds));
  }

  /** The claims that may be narrated now, by id. */
  private narratableIds(): Set<string> {
    return narratableClaimIds(this.doc);
  }

  /** Whether each claim a line cites may be narrated, as one digest: what changes when a verdict does without the claim's content changing. */
  private narratableDigest(claimIds: readonly string[], narratable: ReadonlySet<string> = this.narratableIds()): string {
    return digest(claimIds.map((id) => narratable.has(id)));
  }

  /**
   * Per line, what automatic production wrote: the line's digest, the basis of the claims it cites and whether each may be
   * narrated, from the document the writer saw. Computed before the commit and kept on the step's record, so what is recorded
   * is what was proposed, never what a reload shows after a person's edit made in between.
   */
  private writtenOutputs(lines: ReadonlyArray<{ id: string; text: string; claimIds: string[] }>): Record<string, string> {
    const narratable = this.narratableIds();
    const out: Record<string, string> = {};
    for (const line of lines) {
      const bases = this.claimBases(line.claimIds);
      Object.assign(out, memoryOutputs(line.id, { line: lineDigest(line), cites: citesOf(line.claimIds, bases), links: linksDigest(line.claimIds), bases, ok: this.narratableDigest(line.claimIds, narratable) }));
    }
    return out;
  }

  /**
   * The outputs a script, revision or repair record should hold: its own when it has them, else rebuilt from its proposal (a record
   * written before outputs were kept with it, or settled without them). A rebuilt baseline uses the claims as they are now, so
   * a claim corrected before the rebuild is not seen as a change; one corrected after it is.
   */
  private lineOutputsOf(record: StepRecord, known: ReadonlySet<string>): Record<string, string> {
    if (Object.keys(record.outputs).some((k) => k.startsWith("line:"))) return record.outputs;
    if (record.kind === "script" && isScriptProposal(record.proposal, known)) return { ...record.outputs, ...this.writtenOutputs(proposedLines(record.proposal)) };
    if (record.kind === "revise-line" && isLineRevision(record.proposal, known)) return { ...record.outputs, ...this.writtenOutputs([{ id: record.unit, ...record.proposal }]) };
    if (record.kind === "repair-chapter") {
      // A repair that changed no line has none to rebuild: its outputs (the round and the chapter it left) stay as they are, never rewritten.
      const written = this.writtenOutputs(linesWritten(record.proposal, known).map((r) => ({ id: r.lineId, text: r.text, claimIds: r.claimIds })));
      return Object.keys(written).length > 0 ? { ...record.outputs, ...written } : record.outputs;
    }
    return record.outputs;
  }

  private knownClaimIds(): Set<string> {
    return new Set((this.doc.research?.claims ?? []).map((c) => c.id));
  }

  /**
   * Writes the chaptered script once (#345), from the brief, the target
   * duration and the claims that may be narrated, with the storyboard bridge.
   * A script present is kept; a later change of its inputs is reported, and
   * the lines whose claims changed are revised one by one instead.
   */
  private async script(): Promise<void> {
    let started = Date.now();
    const unit = this.productionId;
    const claims = narratableClaims(this.doc);
    const brief = this.doc.brief;
    const inputs = {
      brief: this.briefInput(),
      target: brief.targetDurationMs,
      platform: this.doc.format.platform,
      brand: this.deps.brand.name,
      claims: claims.map((c) => [c.id, c.text, c.basis]),
      prompt: SCRIPT_PROMPT_VERSION,
    };
    // The voice's rate is an input of a script still to be written only: a script present is never rewritten, so its rate is not read (#396).
    const keysMatch = (record: StepRecord, all: Record<string, unknown>) => Object.keys(record.inputs).length === Object.keys(all).length + 1 && Object.entries(all).every(([name, value]) => record.inputs[name] === digest(value));
    const sameInputs = (record: StepRecord) => keysMatch(record, inputs);
    // A run made from a source collection writes a source script (#477), whose record also names the passages it may quote; they are read only while a script is due.
    const collectionId = this.run.source?.collectionId ?? null;
    if (this.doc.script || this.doc.storyboard) {
      const last = await this.lastRecord("script", unit);
      const unchanged = (record: StepRecord) => (collectionId === null ? sameInputs(record) : Object.entries(inputs).every(([name, value]) => record.inputs[name] === digest(value)));
      if (last && !unchanged(last) && (last.inputs.brief !== digest(inputs.brief) || last.inputs.target !== digest(inputs.target))) {
        this.findings.push({ code: "instruction_changed", severity: "info", message: "the brief or its target length changed after the script was written; the script is kept as it is" });
      }
      if (last) await this.reportStoryNotes(last);
      this.report("script", unit, "reused", last && unchanged(last) ? "unchanged" : "a script is present; it is never rewritten whole", started);
      return;
    }
    if (!brief.objective?.value) throw new Stop("failed", "the production has no instruction to start from");
    const source = collectionId === null ? null : await this.sourceOffer(claims, collectionId, started);
    const all: Record<string, unknown> = source ? { ...inputs, ...sourceScriptInputs(source.offer), ...(this.treatment ? { treatment: [TREATMENT_VERSION, this.treatment] } : {}), ...(this.crafted ? { craft: CRAFT_SCRIPT_VERSION } : {}) } : inputs;
    // One bought under the instructions before #555 and not yet committed is committed as it is, never bought again.
    const sameAll = (record: StepRecord) => keysMatch(record, all) || (source !== null && keysMatch(record, { ...all, source: SOURCE_SCRIPT_BEFORE_SPACE }));
    const rate = await this.voiceRate();
    const fp = fingerprint({ kind: "script", unit, inputs: { ...all, rate: rate.wpm } });
    // A script bought for these inputs at another rate is committed, never bought again: the rate moves as takes are bought (#396).
    let record = (await this.deps.ledger.readStep(fp.fingerprint)) ?? (await this.deps.ledger.listSteps()).filter((r) => r.kind === "script" && r.unit === unit && (r.status === "committing" || r.status === "succeeded") && sameAll(r)).sort((a, b) => a.at.localeCompare(b.at)).pop() ?? null;
    let cost: number | null = null;
    let model: string | null = null;
    let why = claims.length === 0 ? "no script yet; no claim may be narrated, so it states no facts" : "no script yet";
    // A record of these exact inputs is used again whatever it holds: a damaged one is stopped on below, never replaced by a new paid call.
    const reusable = record?.status === "committing" || record?.status === "succeeded";
    // Written to the length its footage bears where that is clearly shorter (#585), and never refused for reaching towards the one asked for.
    const doc = madeTo(this.doc, this.run);
    const budget: ScriptBudget = { ...scriptBudget(doc, rate, source ? DEFAULT_DIRECTION.ending : undefined), ...(doc === this.doc ? {} : { mostMs: brief.targetDurationMs.max }) };
    const shape = scriptShape(budget.targetMs.max);
    if (!reusable) {
      // Its attempts are counted without the rate, so a rate that moved between them never allows more.
      const attempts = fingerprint({ kind: "script", unit, inputs: all }).fingerprint;
      const input = source ? sourceScriptInput(doc, this.deps.brand.name, claims, source.offer, budget, this.treatmentFor(claims, source.offer)) : scriptInput(this.doc, this.deps.brand.name, claims, budget);
      const format = { maxDurationMs: this.doc.format.maxDurationMs, fps: this.doc.format.fps };
      const write = async (reads: string, since: number) => {
        const bought = await this.callModel({
          role: "director.script",
          fingerprint: attempts,
          capUsd: this.scriptCap(budget.targetMs.max),
          step: { kind: "script", unit, started: since },
          what: "the script",
          exhausted: `the script was attempted ${MAX_ATTEMPTS} times without being kept; ${SCRIPT_RETRY}`,
          systemPrompt: withPlaybookRule(shapedPrompt(source ? this.scriptPrompt(source.offer) : SCRIPT_SYSTEM_PROMPT, shape), brief.playbook, source !== null),
          schema: source ? shapedSchema(this.crafted ? CRAFT_SCRIPT_SCHEMA : SOURCE_SCRIPT_SCHEMA, shape) : shapedSchema(SCRIPT_SCHEMA, shape),
          input: reads,
        });
        cost = bought.costUsd;
        model = bought.model;
        // A quotation is resolved against the library read for this pass's inputs, so the words recorded are where the fingerprint says the passages are.
        return { output: bought.output, parsed: source ? parseSourceScript(bought.output, claims, source.offer, source.library, collectionId!, budget, format, this.treatment !== null, this.crafted ? HEARD_DIALOGUE_LIMITS : undefined, this.craft) : parseScript(bought.output, claims, budget, format) };
      };
      const first = await write(input, started);
      let parsed = first.parsed;
      // A refused script goes back to its writer once, with why, before the person is asked for anything (#574).
      if (!parsed.ok && (await this.canCall("director.script", attempts, this.scriptCap(budget.targetMs.max)))) {
        this.report("script", unit, "skipped", `refused, and asked for once more with the reason: ${parsed.message}`, started, cost, model);
        why = `${why}; the first answer was refused, and this one puts it right`;
        started = Date.now();
        parsed = (await write(correctionInput(input, parsed.message, first.output), started)).parsed;
      }
      if (!parsed.ok) {
        this.report("script", unit, "failed", parsed.message, started, cost, model);
        throw new Stop("failed", `the script was not usable: ${parsed.message}; Resume tries again`);
      }
      record = this.record("script", unit, fp, { status: "committing", proposal: parsed.proposal, changeSetId: `cs-script-${fp.fingerprint.slice(0, 16)}`, costUsd: cost, model, outputs: this.writtenOutputs(proposedLines(parsed.proposal)) });
      await this.deps.ledger.writeStep(record);
    } else {
      why = "committing the script written earlier for these inputs; no new model call";
    }
    if (!isScriptProposal(record!.proposal, this.knownClaimIds())) throw new Stop("failed", STORED_SCRIPT_INVALID);
    // The whole story is read, and rewritten at most once, while the script is still a draft (#515): a record that names its review is never reviewed again.
    if (source && record!.status === "committing" && record!.outputs.story === undefined) record = await this.settleStory(record!, claims, source, collectionId!, budget);
    if (source && record!.status === "committing" && record!.outputs.frames === undefined) record = await this.settleFrames(record!, source.library, budget.holdMs ?? 0);
    const proposal = record!.proposal as ScriptProposal;
    const outputs = this.lineOutputsOf(record!, this.knownClaimIds());
    if (claims.length === 0) this.findings.push({ code: "no_narratable_claims", severity: "info", message: "no claim was assessed as supported by its sources, so the script states no facts" });
    // A quoted line's footage is registered as the production's a-roll in the same change set; a commit reads no library (#477).
    await this.commit("Narrated script", [{ id: record!.changeSetId!, ops: scriptOps(proposal, rate.wpm, { fps: this.doc.format.fps, present: new Set(this.doc.media.map((m) => m.mediaId)) }, source ? { ...DEFAULT_DIRECTION, ...(this.run.source?.treats ? { episodes: true as const } : {}) } : undefined, this.plannedMusic()) }]);
    await this.deps.ledger.writeStep({ ...record!, status: "succeeded", outputs: { ...outputs, scenes: digest(this.sceneIds()), revision: String(this.doc.revision) }, at: this.deps.now() });
    if (source) {
      const { total, dialogue } = storySeconds(proposal, rate.wpm, this.doc.format.fps);
      why = `${why}; about ${total} seconds, ${dialogue} of them the footage's own words${picturesChosen(proposal)}`;
      await this.reportStoryNotes(record!);
    }
    this.report("script", unit, "ran", why, started, cost, model);
    await this.advanceStage("storyboard", [record!.fingerprint]);
  }

  /**
   * Reads a source script's draft whole and rewrites it at most once, or twice for a video with a treatment (#585) while something material is open (#515), the first time for any note in a run with the mark (#601), before it is committed, so nothing of the
   * person's is ever in its reach and no narration has been bought. Returns the script's record, holding the draft or
   * the rewrite and naming the review of the one it holds (`outputs.story`), written before the commit so a restart
   * reviews nothing twice. Both calls are recorded by the draft they were made for: a pass that stopped between them
   * goes on from what it bought. What is still open is advice (`reportStoryNotes`), never a hold: a review that gives no
   * usable answer, or a rewrite the script's own checks refuse, leaves the draft as it is.
   */
  private async settleStory(record: StepRecord, claims: NarratableClaim[], source: { offer: SourceOffer; library: SourceLibrary }, collectionId: string, budget: ScriptBudget): Promise<StepRecord> {
    const draft = record.proposal as ScriptProposal;
    let review = await this.reviewStory(draft, claims, budget);
    let kept: { proposal: ScriptProposal; review: string } = { proposal: draft, review: review?.fingerprint ?? "none" };
    for (let round = 0; round < (this.treatment ? TREATED_REWRITES : 1) && review && (this.crafted ? asksRewrite(review.notes, round) : materialNotes(review.notes).length > 0); round++) {
      const open = materialNotes(review.notes).length;
      const rewritten = await this.rewriteStory(kept.proposal, review.notes, claims, source, collectionId, budget);
      if (!rewritten) break;
      const again = await this.reviewStory(rewritten, claims, budget);
      // A rewrite is kept unless its own review finds it worse than what it replaces, and then no other is asked for.
      if (again && materialNotes(again.notes).length > open) break;
      kept = { proposal: rewritten, review: again?.fingerprint ?? "none" };
      review = again;
    }
    const settled: StepRecord = { ...record, proposal: kept.proposal, outputs: { ...this.writtenOutputs(proposedLines(kept.proposal)), story: kept.review } };
    await this.deps.ledger.writeStep(settled);
    return settled;
  }

  /**
   * Settles the film a script shows (`settleFilm`), measured on the footage's preview files: which frame each held
   * picture shows (#513), and that nothing plays or holds a stretch without a picture (#581). The choice is written to
   * the script's record before the commit, so a restart commits the same film. Where nothing can be measured, what the
   * script was parsed with stands, and the person is told. `holdMs` is how long the last picture of the video stays.
   */
  private async settleFrames(record: StepRecord, library: SourceLibrary, holdMs: number): Promise<StepRecord> {
    const { proposal, held, moved, unmeasured } = await settleFilm(record.proposal as ScriptProposal, library, {
      blankIn: (film) => this.looks.blankIn(film),
      clearest: async (moments, mediaId) => clearestMoment(moments, await this.deps.service.previewFile(mediaId), this.deps.measureFrames ?? measureBlur, this.deps.signal),
      each: (items, work) => eachLimited(items, FRAME_CONCURRENCY, work),
      fps: this.doc.format.fps,
      holdMs,
    });
    // A stop cuts the measuring short: what it left is not the choice.
    this.checkAbort();
    if (unmeasured > 0) this.findings.push({ code: "film_unmeasured", severity: "info", message: `${unmeasured} of the held frames, quotations and moments of film in the script could not be checked for black or empty pictures; the finished video is checked for them` });
    if (moved > 0) this.findings.push({ code: "film_blank_avoided", severity: "info", message: `${moved} of the held frames, quotations and moments of film in the script ran into black or empty pictures, and were moved, shortened or left out` });
    if (held === 0 && moved === 0) return record;
    const settled: StepRecord = { ...record, proposal, outputs: { ...record.outputs, frames: String(held) } };
    await this.deps.ledger.writeStep(settled);
    return settled;
  }

  /** Whether the script is written and read by the rules of story (#601): a run with the mark, whose video has a treatment. */
  private get crafted(): boolean {
    return this.craft && this.treatment !== null;
  }

  /** What the writer of a source script is told, for the script or, with `base`, its rewrite. */
  private scriptPrompt(offer: SourceOffer, base?: string): string {
    return this.craft && this.treatment ? craftScriptPrompt(offer, this.treatment, base) : sourceScriptPrompt(offer, base, this.treatment !== null);
  }

  /** The whole-story review of one draft (#515), bought once; null when no usable answer came, which the report says. */
  private async reviewStory(draft: ScriptProposal, claims: NarratableClaim[], budget: ScriptBudget): Promise<{ notes: StoryNote[]; fingerprint: string } | null> {
    const started = Date.now();
    const unit = this.productionId;
    const treated = this.treatment !== null;
    const fp = fingerprint({ kind: "review-story", unit, inputs: { draft, prompt: storyReviewVersion(treated), ...(this.crafted ? { craft: CRAFT_REVIEW_VERSION } : {}) } });
    const stored = await this.deps.ledger.readStep(fp.fingerprint);
    if (stored?.status === "succeeded" && isStoryNotes(stored.proposal)) return { notes: stored.proposal, fingerprint: fp.fingerprint };
    if ((await this.attemptsMade(fp.fingerprint, "critic.editorial")) >= MAX_ATTEMPTS) {
      this.report("review-story", unit, "skipped", `the review was tried ${MAX_ATTEMPTS} times without an answer; the script goes on without it`, started);
      return null;
    }
    const bought = await this.callModel({
      role: "critic.editorial",
      fingerprint: fp.fingerprint,
      step: { kind: "review-story", unit, started },
      what: "the review of the whole story",
      exhausted: "the review of the whole story could not be made",
      systemPrompt: this.crafted ? craftStoryEditorPrompt(this.doc.brief.playbook) : storyEditorPrompt(this.doc.brief.playbook, treated),
      schema: storyReviewSchema(treated),
      input: storyReviewInput(madeTo(this.doc, this.run), this.deps.brand.name, claims, draft, budget, this.treatment && this.treatmentText(this.treatment)) + (this.crafted ? countedPart(draft, namedPeople(this.seen?.watched ?? []), budget.wpm) : ""),
    });
    const parsed = parseStoryNotes(bought.output, draft, treated);
    if (!parsed.ok) {
      this.report("review-story", unit, "skipped", `${parsed.message}; the script goes on without it`, started, bought.costUsd, bought.model);
      return null;
    }
    const open = materialNotes(parsed.notes).length;
    await this.deps.ledger.writeStep(this.record("review-story", unit, fp, { proposal: parsed.notes, outputs: { material: String(open) }, costUsd: bought.costUsd, model: bought.model }));
    this.report("review-story", unit, "ran", open === 0 ? "the draft holds together" : `${open} ${open === 1 ? "thing" : "things"} would lose a viewer`, started, bought.costUsd, bought.model);
    return { notes: parsed.notes, fingerprint: fp.fingerprint };
  }

  /** The one rewrite of a draft for what its review found (#515), its minor points too, checked as the draft was; null when it was refused, and then the draft stands. */
  private async rewriteStory(draft: ScriptProposal, notes: StoryNote[], claims: NarratableClaim[], source: { offer: SourceOffer; library: SourceLibrary }, collectionId: string, budget: ScriptBudget): Promise<ScriptProposal | null> {
    const started = Date.now();
    const unit = this.productionId;
    const fp = fingerprint({ kind: "rewrite-story", unit, inputs: { draft, findings: notes, prompt: STORY_REWRITE_VERSION, source: SOURCE_SCRIPT_PROMPT_VERSION, ...(this.crafted ? { craft: CRAFT_SCRIPT_VERSION } : {}) } });
    const stored = await this.deps.ledger.readStep(fp.fingerprint);
    if (stored?.status === "succeeded" && isScriptProposal(stored.proposal, this.knownClaimIds())) return stored.proposal;
    // One rewrite: an answer that was refused is not asked for again.
    if (stored?.status === "failed" || (await this.attemptsMade(fp.fingerprint, "director.script")) >= MAX_ATTEMPTS) return null;
    const { fps, maxDurationMs } = this.doc.format;
    const bought = await this.callModel({
      role: "director.script",
      fingerprint: fp.fingerprint,
      capUsd: this.scriptCap(budget.targetMs.max),
      step: { kind: "rewrite-story", unit, started },
      what: "the rewrite of the story",
      exhausted: "the rewrite of the story could not be made",
      systemPrompt: shapedPrompt(this.scriptPrompt(source.offer, storyRewritePrompt(this.doc.brief.playbook)), scriptShape(budget.targetMs.max)),
      schema: shapedSchema(this.crafted ? CRAFT_SCRIPT_SCHEMA : SOURCE_SCRIPT_SCHEMA, scriptShape(budget.targetMs.max)),
      input: storyRewriteInput(sourceScriptInput(madeTo(this.doc, this.run), this.deps.brand.name, claims, source.offer, budget, this.treatmentFor(claims, source.offer)), claims, draft, notes, budget.wpm, fps),
    });
    const parsed = parseSourceScript(bought.output, claims, source.offer, source.library, collectionId, budget, { maxDurationMs, fps }, this.treatment !== null, this.crafted ? HEARD_DIALOGUE_LIMITS : undefined, this.craft);
    const paid = { costUsd: bought.costUsd, model: bought.model };
    if (!parsed.ok) {
      await this.deps.ledger.writeStep(this.record("rewrite-story", unit, fp, { status: "failed", failure: parsed.message, ...paid }));
      this.report("rewrite-story", unit, "skipped", `the rewrite was not usable (${parsed.message}), so the draft is kept`, started, bought.costUsd, bought.model);
      return null;
    }
    await this.deps.ledger.writeStep(this.record("rewrite-story", unit, fp, { proposal: parsed.proposal, ...paid }));
    this.report("rewrite-story", unit, "ran", `the whole story, once, for ${notes.length} ${notes.length === 1 ? "finding" : "findings"}`, started, bought.costUsd, bought.model);
    return parsed.proposal;
  }

  /**
   * What the whole-story review still advises about the script as it was committed (#515), as notes on every pass until
   * the person approves the script. A note about a line is dropped once the line no longer says what was reviewed.
   */
  private async reportStoryNotes(script: StepRecord): Promise<void> {
    const review = script.outputs.story;
    if (review === undefined || this.doc.script?.status === "approved") return;
    if (review === "none") {
      this.findings.push({ code: "story_not_reviewed", severity: "info", message: "the story as a whole could not be reviewed; read the script through once before you publish" });
      return;
    }
    const stored = await this.deps.ledger.readStep(review);
    if (!stored || !isStoryNotes(stored.proposal) || !isScriptProposal(script.proposal, this.knownClaimIds())) return;
    const lines = proposedLines(script.proposal);
    for (const note of stored.proposal) {
      const reviewed = note.line === null ? null : lines[note.line];
      if (reviewed === undefined || (reviewed && this.findLine(reviewed.id)?.line.text !== reviewed.text)) continue;
      this.findings.push({ code: note.severity === "material" ? "story_open" : "story_note", severity: "info", ...(reviewed ? { lineIds: [reviewed.id] } : {}), message: `${reviewed ? `"${excerpt(reviewed.text)}": ` : ""}${note.problem} Suggestion: ${note.fix}` });
    }
  }

  /**
   * What a source script may quote (#477): each claim's evidence resolved in the collection's transcript now, offered
   * where its footage is registered as video and the production uses it, if at all, as a-roll or b-roll, so the change
   * set that registers it and anchors lines to it is admitted. A library that cannot be read, or that no longer holds the
   * collection, stops the run before any model call.
   */
  private async sourceOffer(claims: NarratableClaim[], collectionId: string, started: number): Promise<{ offer: SourceOffer; library: SourceLibrary }> {
    const library = this.library;
    const byId = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    const unreadable = !library ? NO_SOURCE_LIBRARY_SCRIPT : library.collection(collectionId) === null ? NO_SOURCE_COLLECTION_SCRIPT : this.unread(claims.flatMap((c) => byId.get(c.id) ?? [])) ? NO_NOTES : null;
    if (unreadable) {
      this.report("script", this.productionId, "failed", "the source collection cannot be read", started);
      throw new Stop("failed", unreadable);
    }
    const evidence = resolveEvidence(this.doc, claims, library!, chunksByBlob(library!, collectionId), collectionId);
    const seenOf = new Map(claims.map((c) => [c.id, this.seenMoments(byId.get(c.id))]));
    const mediaIds = [...new Set([...evidence.flatMap((e) => e.passages.flatMap((p) => (p.span ? [p.span.mediaId] : []))), ...[...seenOf.values()].flat().map((s) => s.mediaId)])];
    const kinds = new Map(await Promise.all(mediaIds.map(async (id) => [id, await this.deps.service.mediaKind(id)] as const)));
    const roles = new Map(this.doc.media.map((m) => [m.mediaId, m.role]));
    const footage = (id: string) => kinds.get(id) === "video" && (!roles.has(id) || roles.get(id) === "a-roll" || roles.get(id) === "b-roll");
    return { offer: sourceOffer(evidence, footage, (id) => seenOf.get(id) ?? []), library: library! };
  }

  /** A line in the document as it is now, with its section; null once it is gone. */
  private findLine(lineId: string) {
    for (const section of this.doc.script?.sections ?? []) {
      const index = section.lines.findIndex((l) => l.id === lineId);
      if (index >= 0) return { section, index, line: section.lines[index] };
    }
    return null;
  }

  /**
   * What the ledger remembers about each line: records that lost their line outputs get them rebuilt from their proposal,
   * once. `lost` says the ledger no longer holds the script of a script automatic production made, so which lines it wrote
   * is not known (a production made by hand has no script of its own to lose).
   */
  private async lineMemory(): Promise<{ memories: Map<string, LineMemory[]>; lost: boolean }> {
    const known = this.knownClaimIds();
    const records: StepRecord[] = [];
    let scripted = false;
    for (const record of await this.deps.ledger.listSteps()) {
      if (record.kind === "script" && record.status === "succeeded") scripted = true;
      if (record.status === "succeeded" && LINE_WRITERS.has(record.kind) && !Object.keys(record.outputs).some((k) => k.startsWith("line:"))) {
        const outputs = this.lineOutputsOf(record, known);
        if (outputs !== record.outputs) {
          const rebuilt = { ...record, outputs };
          await this.deps.ledger.writeStep(rebuilt);
          records.push(rebuilt);
          continue;
        }
      }
      records.push(record);
    }
    return { memories: lineMemories(records), lost: this.doc.script?.origin === "generated" && !scripted };
  }

  /**
   * The narrator's lines nothing in the ledger attributes to anyone after it lost its script: no record of automatic
   * production matches them, and they are as the pass first looked at them (or were never looked at). Only the person's
   * edit makes such a line theirs, and the first memory is the baseline for it: the newest would be replaced by a later look
   * at a line edited with its claim links kept. A line that is not the narrator's (#476) is never in them: it is never
   * reviewed or changed, whoever wrote it.
   */
  private unattributed(memories: ReadonlyMap<string, LineMemory[]>, lost: boolean): Set<string> {
    const out = new Set<string>();
    if (!lost) return out;
    for (const line of this.scriptLines()) {
      // A stamped line's author is known whatever the ledger lost (#380).
      if (line.author) continue;
      if (!isNarratorLine(line)) continue;
      const seen = memories.get(line.id) ?? [];
      const now = lineDigest(line);
      if (isWrittenLine(seen, now)) continue;
      if (seen.length === 0 || (seen[0].origin === "seen" && seen[0].line === now)) out.add(line.id);
    }
    return out;
  }

  /** Remembers a line the pass did not write, as it is now. */
  private async rememberLine(memories: Map<string, LineMemory[]>, lineId: string, line: string, links: string, remember: { cites: string; bases: ClaimBases | null; noticed: boolean }): Promise<void> {
    const fp = fingerprint({ kind: "line-seen", unit: lineId, inputs: { line, cites: remember.cites, noticed: remember.noticed } });
    const record = this.record("line-seen", lineId, fp, { outputs: memoryOutputs(lineId, { line, cites: remember.cites, links, bases: remember.bases, ok: null, noticed: remember.noticed }) });
    await this.deps.ledger.writeStep(record);
    memories.set(lineId, [...(memories.get(lineId) ?? []), { origin: "seen", line, cites: remember.cites, links, bases: remember.bases, ok: null, noticed: remember.noticed, at: record.at }]);
  }

  /** The brief as the script reads it. */
  private briefInput(): unknown[] {
    const brief = this.doc.brief;
    return [brief.objective?.value ?? "", brief.audience?.value ?? "", brief.centralMessage?.value ?? "", brief.callToAction?.value ?? "", brief.tone, brief.mustInclude.map((i) => i.text), brief.mustAvoid.map((i) => i.text), ...(brief.playbook ? [brief.playbook] : [])];
  }

  /**
   * Looks at each script line by its id, in the document as the earlier commits in this pass left it (#345): a line
   * automatic production wrote whose cited claims changed is revised, one model call and one change set scoped to that
   * line each; a line a person wrote or edited is never rewritten, and a change under it is reported until they edit it.
   * Lines are never found by position: a person's insertion between two commits moves every later one.
   */
  private async reviseLines(): Promise<void> {
    const { memories, lost } = await this.lineMemory();
    let narratable = this.narratableIds();
    let snapshot = this.doc;
    for (const id of this.scriptLines().map((l) => l.id)) {
      const found = this.findLine(id);
      if (!found) continue;
      if (this.doc !== snapshot) {
        snapshot = this.doc;
        narratable = this.narratableIds();
      }
      const { line } = found;
      const started = Date.now();
      const digestNow = lineDigest(line);
      const links = linksDigest(line.claimIds);
      const bases = this.claimBases(line.claimIds);
      const remembered = memories.get(id) ?? [];
      const revisable = automaticMayRevise(line, remembered, digestNow);
      const judged = judgeLine(remembered, { line: digestNow, cites: citesOf(line.claimIds, bases), links, claimIds: line.claimIds, bases, ok: this.narratableDigest(line.claimIds, narratable), cited: line.claimIds.length > 0, revisable });
      if (judged.act === "none") {
        // After a lost ledger every line nothing recorded is looked at once, uncited ones too, so an edit of any of them can be told from the line as it was.
        if (lost && line.claimIds.length === 0 && (memories.get(id) ?? []).length === 0) await this.rememberLine(memories, id, digestNow, links, { cites: this.citesDigest([]), bases, noticed: false });
        continue;
      }
      if (judged.act === "revise") {
        await this.reviseLine(id, started);
        continue;
      }
      if (judged.act === "notice") {
        // A line stamped as automatic production's reaches here only when no record of writing these words remains (#380): it is not the person's, and it is not rewritten without that record.
        const lostOwn = line.author?.by === "system";
        const whose = lostOwn ? "a line automatic production wrote, whose record of writing it was lost," : "a line you wrote or edited";
        this.findings.push({ code: "claim_changed_under_edited_line", severity: "material", lineIds: [line.id], message: `a claim cited by ${whose} changed: "${excerpt(line.text)}"; ${lockedScriptLine(this.doc, line.id) ? `check that line: ${settleAdvice(this.doc, line.id)}` : "check that line, and rewrite it in the Outline to settle this"}` });
        this.report("revise-line", line.id, "skipped", lostOwn ? "the record of writing this line was lost; it is not rewritten" : "this line is yours; it is never rewritten", started);
      }
      if (judged.remember) await this.rememberLine(memories, id, digestNow, links, judged.remember);
    }
  }

  private async reviseLine(lineId: string, started: number): Promise<void> {
    const found = this.findLine(lineId);
    if (!found) return;
    const { section, index, line } = found;
    // A script the person approved is theirs, as a scene they decided is: none of its lines is rewritten.
    if (this.doc.script?.status === "approved") {
      this.findings.push({ code: "claim_changed_in_approved_script", severity: "material", lineIds: [line.id], message: `a claim cited by a line of the script you approved changed: "${excerpt(line.text)}"; automatic production leaves an approved script as it is, so ${settleAdvice(this.doc, line.id)}` });
      this.report("revise-line", line.id, "skipped", "the script was approved", started);
      return;
    }
    // A line can be in several scenes. One the person decided (approved, locked, marked final, rejected or sent back, or edited by hand) is theirs, and a line in it is never rewritten.
    const holders = (this.doc.storyboard?.scenes ?? []).filter((x) => x.scriptLineIds.includes(line.id));
    const scene = holders.find((x) => heldBy(this.doc, x) !== null) ?? null;
    const heldScene = scene ? heldBy(this.doc, scene) : null;
    if (scene && heldScene) {
      this.findings.push({ code: "claim_changed_in_held_scene", severity: "material", sceneId: scene.id, lineIds: [line.id], message: `a claim cited by a line in a scene ${heldScene} changed: "${excerpt(line.text)}"; automatic production leaves that scene as it is, so ${settleAdvice(this.doc, line.id)}` });
      this.report("revise-line", line.id, "skipped", `its scene was ${heldScene}`, started);
      return;
    }
    const claims = narratableClaims(this.doc);
    const narratable = new Set(claims.map((c) => c.id));
    const byId = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    const cited = line.claimIds.filter((id) => byId.has(id)).map((id) => ({ id, text: byId.get(id)!.text, narratable: narratable.has(id) }));
    // A source-driven revision reads the observations, cited and citable, in the transcript around their quotes, under a prompt version of its own (#482); a generated one's inputs are unchanged.
    const windows = this.observationWindows([...line.claimIds, ...claims.map((c) => c.id)]);
    if (windows === "unavailable") {
      throw this.cannotRead("revise-line", line.id, started);
    }
    const source = windows === null ? {} : { prompt: `${REVISE_PROMPT_VERSION}+source.${SOURCE_REVISE_PROMPT_VERSION}`, transcripts: windows.digest };
    const fp = fingerprint({ kind: "revise-line", unit: line.id, inputs: { line: lineDigest(line), cites: this.citesDigest(line.claimIds), ok: this.narratableDigest(line.claimIds, narratable), claims: claims.map((c) => [c.id, c.text]), prompt: REVISE_PROMPT_VERSION, ...source } });
    let record = await this.deps.ledger.readStep(fp.fingerprint);
    let cost: number | null = null;
    let model: string | null = null;
    let why = "a claim this line cites changed";
    // A record of these exact inputs is used again whatever it holds: a damaged one is reported below, never replaced by a new paid call.
    if (!(record?.status === "committing" || record?.status === "succeeded")) {
      const bought = await this.callModel({
        role: "director.script",
        fingerprint: fp.fingerprint,
        step: { kind: "revise-line", unit: line.id, started },
        what: "a line's revision",
        exhausted: `a line's revision was attempted ${MAX_ATTEMPTS} times without being kept; rewrite the line in the Outline to settle it`,
        systemPrompt: windows === null ? REVISE_SYSTEM_PROMPT : this.seenRules(SOURCE_REVISE_SYSTEM_PROMPT, windows.byClaim, "writer"),
        schema: REVISE_SCHEMA,
        input: reviseInput({ line: line.text, before: section.lines[index - 1]?.text ?? null, after: section.lines[index + 1]?.text ?? null, cited, claims, ...(windows === null ? {} : { source: { claims: windows.claims, passages: windows.byClaim } }) }),
      });
      cost = bought.costUsd;
      model = bought.model;
      const parsed = parseRevision(bought.output, claims);
      if (!parsed.ok) {
        this.report("revise-line", line.id, "failed", parsed.message, started, cost, model);
        throw new Stop("failed", `a line's revision was not usable: ${parsed.message}; Resume tries again`);
      }
      // The same words are no revision when a claim the line cited can no longer be narrated: the line would still state what it may not.
      if (parsed.line.text === line.text && cited.some((c) => !c.narratable)) {
        const message = "the revised line has the same words although a claim it cited can no longer be narrated";
        this.report("revise-line", line.id, "failed", message, started, cost, model);
        throw new Stop("failed", `a line's revision was not usable: ${message}; Resume tries again`);
      }
      record = this.record("revise-line", line.id, fp, { status: "committing", proposal: parsed.line, changeSetId: `cs-revise-${fp.fingerprint.slice(0, 16)}`, costUsd: cost, model, outputs: this.writtenOutputs([{ id: line.id, ...parsed.line }]) });
      await this.deps.ledger.writeStep(record);
    } else {
      why = "the revision made earlier for this line and these claims; no new model call";
    }
    // A stored revision that is not valid is never committed or bought again: the line stays as it is, and the person can rewrite it.
    const next = record!.proposal;
    if (!isLineRevision(next, this.knownClaimIds())) {
      this.findings.push({ code: "stored_revision_invalid", severity: "material", lineIds: [line.id], message: `the revision stored for the line "${excerpt(line.text)}" is not valid, so it was not applied; rewrite the line in the Outline` });
      this.report("revise-line", line.id, "failed", "the stored revision is not valid", started);
      return;
    }
    // A person's edit made while the model was called changes the production's generation, so the commit is refused and the pass starts again (`commit`): a line that moved or was edited is never rewritten.
    const outputs = this.lineOutputsOf(record!, this.knownClaimIds());
    await this.commit(
      "Line revised after a claim it cites changed",
      [{ id: record!.changeSetId!, ops: [{ op: "editScriptLine", lineId: line.id, text: next.text, claimIds: next.claimIds, estimatedMs: speechMs(next.text, (await this.voiceRate()).wpm) }] }],
      // The scene showing the line is named too: a realized scene changes only when its change names it.
      [{ kind: "script-line", lineId: line.id }, ...holders.map((x) => ({ kind: "scene" as const, sceneId: x.id }))]
    );
    await this.deps.ledger.writeStep({ ...record!, status: "succeeded", outputs: { ...outputs, revision: String(this.doc.revision) }, at: this.deps.now() });
    this.report("revise-line", line.id, "ran", why, started, cost, model);
  }

  // -- editorial review ------------------------------------------------------------

  /**
   * Reviews each chapter against the editorial rubric (#346) and repairs its
   * material findings, at most two rounds per chapter; what is still open
   * holds readiness, with findings a person can act on. A chapter in which
   * automatic production's lines and titles are unchanged keeps its review.
   */
  private async reviewChapters(): Promise<void> {
    for (const { chapter } of (await this.editorialState()).views) await this.reviewChapter(chapter.id);
    await this.reportLinesTakenOut();
  }

  /**
   * The chapters as the review sees them: what automatic production wrote, which is every line whose text the line memory
   * holds and every title of a scene whose plan it last changed. A person's own lines and titles are not in them. After a
   * lost ledger the lines nothing attributes to anyone are in them too, never to be changed (`unattributed`): a review that
   * left them out would let the hold disappear with the records.
   * A run that only corrects reads them with everything the viewer has met (#580).
   */
  private async editorialState(): Promise<{ views: ChapterView[]; unattributed: ReadonlySet<string> }> {
    const { memories, lost } = await this.lineMemory();
    const unattributed = this.unattributed(memories, lost);
    const reviewed = new Set(this.scriptLines().filter((l) => unattributed.has(l.id) || automaticMayRevise(l, memories.get(l.id) ?? [], lineDigest(l))).map((l) => l.id));
    return { views: chapterViews(this.doc, reviewed, { correctsOnly: this.correctsOnly() }), unattributed };
  }

  /**
   * The lines and titles a review covers, each as a digest: a line's text and claims with what those claims say, and a
   * title's text. A review made of these is kept for any chapter whose items are among them, in order (see `review`).
   */
  private reviewItems(view: ChapterView): string[] {
    return [...view.lines.map((l) => this.lineItem(l.id, l.text, l.claimIds)), ...view.titles.map((t) => digest(["title", t.text]))];
  }

  private lineItem(id: string, text: string, claimIds: readonly string[]): string {
    const basis = (claimId: string) => {
      const claim = this.doc.research?.claims.find((c) => c.id === claimId);
      return claim ? claimBasis(this.doc, claim) : null;
    };
    return digest(["line", id, text, claimIds.map((claimId) => [claimId, basis(claimId)])]);
  }

  /** What a repair round depends on in the chapter: its narrated lines and their claims, and the titles it shows. */
  private chapterDigest(view: ChapterView): string {
    return digest([view.lines.map((l) => [l.id, l.text, l.claimIds]), view.titles.map((t) => [t.sceneIds, t.text])]);
  }

  /**
   * Review, repair and review again until nothing material is open, nothing is left a repair may change, or the rounds are
   * spent. One call makes at most `MAX_REPAIR_ROUNDS` repairs (twice that where a line had none yet, #584), whatever the ledger says: `made` is the round of the last
   * repair this call made, so the round rises with every repair, and a stop is honoured between one and the next.
   */
  private async reviewChapter(chapterId: string): Promise<void> {
    let made = 0;
    for (;;) {
      this.checkAbort();
      const { views, unattributed } = await this.editorialState();
      const view = views.find((v) => v.chapter.id === chapterId);
      if (!view || (view.lines.length === 0 && view.titles.length === 0)) return;
      const history = await this.repairHistory(view);
      // With no line of its own left, a chapter keeps what its earlier review found about its titles; nothing is bought for them alone.
      const reviewed = await this.review(view, view.lines.length > 0, history.earlier);
      if (!reviewed) return;
      const findings = reviewed.findings;
      const round = Math.max(history.rounds, made);
      // A title is reported, never rewritten: it cites no claim, and a change to the chapter list is outside any scene's scope.
      // A finding the report drops (see `takenOn`) buys nothing: what is repaired is what is reported.
      const material = findings.filter((f) => f.severity === "material" && f.title === null && !takenOn(view, f));
      const changeable = this.changeableLines(view, unattributed);
      const back = await this.broughtBack(view);
      const open = new Set([...changeable].filter((id) => !back.has(id)));
      // A repair is bought only for a finding it can act on, and may then change every line of the chapter that is its to change: what settles a finding about order or number is often in the lines around the one it names (#386).
      const actionable = material.some((f) => (f.lineId ? open.has(f.lineId) : open.size > 0));
      // Not in a run that only corrects (#580): the order and number of its lines were settled when the script was read whole, so only the lines the findings name may change, or any of them when none is named.
      const targets = view.story ? correctable(material, open) : open;
      // Where what stays open is taken out (#584), a line nobody corrected yet, as one a look at the draft wrote, gets its own correction first.
      const untried = this.run.watches && material.some((f) => f.lineId !== null && open.has(f.lineId) && !correctedBefore(view, f.lineId, history.earlier));
      const limit = untried ? 2 * MAX_REPAIR_ROUNDS : MAX_REPAIR_ROUNDS;
      if (!actionable || round >= limit || !(await this.repairChapter(view, material, targets, round + 1, history))) {
        if (round >= limit && this.run.watches && (await this.takeOutOpenLines(view, material, open, round + 1, history))) continue;
        this.reportEditorial(view, findings, round, changeable, unattributed);
        return;
      }
      made = round + 1;
    }
  }

  /** Whether this run is made from a source collection (#407), whose editorial review adds the interpretation item (#409). */
  private sourceDriven(): boolean {
    return (this.run.source?.collectionId ?? null) !== null;
  }

  /** Whether this run's chapter reviews and repairs only correct what is wrong or unsupported (#580), as it was started. */
  private correctsOnly(): boolean {
    return this.run.source?.correctsOnly === true;
  }

  /** The rubric version this run's reviews and repairs name (#409): a generated run's is unchanged. */
  private rubricVersion(): number | string {
    // The versions are read here, as imported, so a change to either reaches every review and repair this pass names.
    return editorialRubricVersion(this.sourceDriven(), EDITORIAL_RUBRIC_VERSION, INTERPRETATION_RUBRIC_VERSION);
  }

  /** The prompt version this run's reviews and repairs name (#482, #580): a generated run's is unchanged. */
  private promptVersion(): number | string {
    return editorialPromptVersion(this.sourceDriven(), EDITORIAL_PROMPT_VERSION, SOURCE_EDITORIAL_PROMPT_VERSION, this.correctsVersion());
  }

  /** The version of what a run that only corrects is told, its own for one made by the rules of story (#601); 0 for any other run. */
  private correctsVersion(): number {
    return !this.correctsOnly() ? 0 : this.craft ? CRAFT_CORRECTS_VERSION : CORRECTS_ONLY_PROMPT_VERSION;
  }

  /**
   * What a chapter's repair rounds follow, and how many it has used. The anchor is the script and the revisions of the
   * chapter's lines, by fingerprint: the writes automatic production made for a reason other than a repair. A repair
   * records the history it followed (`named`: the current anchor and every record an earlier repair of the chapter
   * named), and counts as a round while it names every record of the current anchor, so a round is tied to the history
   * it came after, never to a clock (a stepped-back clock, or a record from a machine whose clock ran ahead, gives
   * nothing back). A record some repair of the chapter has named is never new, whenever it returns to the anchor: a
   * deleted line that an undo or a re-insertion brings back, or a section a regrouping takes out of the chapter and
   * puts back, regains its revisions without regaining a round. Only a record no repair of the chapter named, a
   * revision after a corrected claim, is new, and starts the rounds again.
   * The count follows the chapter's history, not its content, so nothing a person does (editing or deleting a line only
   * removes records from the anchor), no undo or restore, no stop or crash, and no repair that changed no line gives a
   * round back. A repair made before anchors were recorded names none and counts, so a ledger of that kind fails toward
   * fewer rounds, never more.
   * `earlier` is what the counted rounds found and changed, oldest first, for the next review and repair to read (#386).
   */
  private async repairHistory(view: ChapterView): Promise<{ rounds: number; named: string[]; earlier: ChapterRepair[] }> {
    const ids = new Set((this.doc.script?.sections ?? []).filter((s) => view.chapter.sectionIds.includes(s.id)).flatMap((s) => s.lines.map((l) => l.id)));
    const records = (await this.deps.ledger.listSteps()).filter((r) => r.status === "succeeded");
    const written = records.filter((r) => r.kind === "script" || r.kind === "revise-line");
    const anchor = written.filter((r) => r.kind === "script" || ids.has(r.unit)).map((r) => r.fingerprint).sort();
    const rubric = digest(this.rubricVersion());
    const prompt = digest(this.promptVersion());
    const repairs = records.filter((r) => r.kind === "repair-chapter" && r.unit === view.chapter.id);
    const namedBy = (r: StepRecord) => (typeof r.outputs.anchor === "string" ? r.outputs.anchor.split(",") : []);
    const follows = (r: StepRecord) => {
      if (typeof r.outputs.anchor !== "string") return true;
      const has = new Set(namedBy(r));
      return anchor.every((fp) => has.has(fp));
    };
    // Only the ledger's own records can be named, so a damaged record cannot grow what a repair carries forward.
    const known = new Set(written.map((r) => r.fingerprint));
    const named = new Set([...anchor, ...repairs.flatMap(namedBy).filter((fp) => known.has(fp))]);
    const roundOf = (r: StepRecord) => Number(r.outputs.round) || 0;
    const counted = repairs.filter((r) => r.inputs.rubric === rubric && r.inputs.prompt === prompt && follows(r));
    // By round and fingerprint, never by a clock, so the same ledger always tells a repair the same.
    const earlier = [...counted].sort((a, b) => roundOf(a) - roundOf(b) || a.fingerprint.localeCompare(b.fingerprint)).flatMap((r) => (isChapterRepair(r.proposal, null) ? [r.proposal] : []));
    return { rounds: Math.max(0, ...counted.map(roundOf)), named: [...named].sort(), earlier };
  }

  /**
   * The lines of a chapter a repair may change. The view holds lines automatic production wrote (the line memory holds
   * exactly their text, from the script, a revision or an earlier repair) and, after a lost ledger, lines nothing
   * attributes to anyone; the latter are never changed, and neither is a line in a scene the person has decided
   * (`heldBy`), in any of the scenes that show it. No line of a script the person approved is changed (#345).
   */
  private changeableLines(view: ChapterView, unattributed: ReadonlySet<string>): Set<string> {
    const out = new Set<string>();
    if (this.doc.script?.status === "approved") return out;
    for (const line of view.lines) {
      if (unattributed.has(line.id)) continue;
      const holders = (this.doc.storyboard?.scenes ?? []).filter((x) => x.scriptLineIds.includes(line.id));
      if (holders.every((x) => heldBy(this.doc, x) === null)) out.add(line.id);
    }
    return out;
  }

  /**
   * The chapter's review: kept while nothing automatic production wrote in it changed. A person's edit of their own
   * content never costs a call: what they own is not in the view, so an edit only takes items out of it, and a review
   * made of at least these items, in the same order and context, still holds for what is left, less its findings about
   * what is gone. A change to automatic content (a revised or repaired line, a corrected claim) is a new item and is
   * reviewed again. Without `buy`, only a review already made is used (null when none holds).
   * What the critic reads as context is no input either, so it never makes a review stale: the brief, the earlier chapters'
   * lines, everything else the viewer has met (#580), and what the chapter's earlier repair rounds found and changed
   * (`earlier`, #386).
   */
  private async review(view: ChapterView, buy: boolean, earlier: readonly ChapterRepair[]): Promise<{ findings: EditorialFinding[] } | null> {
    const started = Date.now();
    const unit = view.chapter.id;
    const items = this.reviewItems(view);
    // The brief is the critic's context, not an input: a changed instruction never rewrites an existing
    // script, so it does not re-review or repair one either (the script step reports the change).
    // Whether any claim assessed as supported may be cited is: with none, every statement of fact is unsupported, and the
    // critic is told so. A person's own assertion does not count, as nothing of theirs does.
    // A source-driven chapter's review names the transcript windows of the observations it cites, which the critic reads (#482): a change to the collection that moves one is reviewed again.
    const windows = this.observationWindows(view.lines.flatMap((l) => l.claimIds));
    const fp = fingerprint({
      kind: "review-chapter",
      unit,
      inputs: { chapter: digest(items), title: view.chapter.title, claimsToCite: narratableClaims(this.doc).some((c) => c.basis === "assessed"), rubric: this.rubricVersion(), prompt: this.promptVersion(), ...(windows === null ? {} : { transcripts: windows === "unavailable" ? "unavailable" : windows.digest }) },
    });
    // Without the library no review is bought: one made for these lines that needs no re-buy still holds, whatever transcript it read,
    // and one that does (it covers a line a repair took out, or is a material one from the previous prompt version) stops the run below.
    const offline = windows === "unavailable";
    const kept = await this.keptReview(unit, fp, items, buy, windows === null || windows === "unavailable" ? windows : windows.perClaim);
    if (kept) {
      const gone = kept.removed;
      this.report("review-chapter", unit, "reused", gone === 0 ? "unchanged since its review" : `${gone} line${gone === 1 ? "" : "s"} or title${gone === 1 ? "" : "s"} it covered ${gone === 1 ? "is" : "are"} no longer in the review (yours now, or held from narration); the rest is unchanged`, started);
      const lines = new Set(view.lines.map((l) => l.id));
      const titles = new Set(view.titles.map((t) => t.text));
      return { findings: kept.findings.filter((f) => (f.lineId === null && f.title === null) || (f.lineId !== null && lines.has(f.lineId)) || (f.title !== null && titles.has(f.title))) };
    }
    if (!buy) return null;
    if (offline) {
      throw this.cannotRead("review-chapter", unit, started);
    }
    const last = await this.lastRecord("review-chapter", unit);
    const craft = view.story !== null && this.craft;
    const bought = await this.callModel({
      role: "critic.editorial",
      fingerprint: fp.fingerprint,
      step: { kind: "review-chapter", unit, started },
      what: "a chapter's editorial review",
      exhausted: `a chapter's editorial review was attempted ${MAX_ATTEMPTS} times without a usable answer; edit the chapter to try again`,
      systemPrompt: this.seenRules(withPlaybookJudgeRule(craft ? CRAFT_CRITIC_SYSTEM_PROMPT : view.story ? CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT : this.sourceDriven() ? SOURCE_CRITIC_SYSTEM_PROMPT : CRITIC_SYSTEM_PROMPT, this.doc.brief.playbook, this.sourceDriven()), windows === null ? null : windows.byClaim, "editor"),
      schema: craft ? CRAFT_CRITIC_SCHEMA : this.sourceDriven() ? SOURCE_CRITIC_SCHEMA : CRITIC_SCHEMA,
      input: (craft && this.treatment ? arguesPart(this.treatment) : "") + criticInput(madeTo(this.doc, this.run), view, earlier, (await this.voiceRate()).wpm, windows === null ? null : windows.byClaim),
    });
    const parsed = parseFindings(bought.output, view, this.sourceDriven() ? SOURCE_RUBRIC_ITEMS : RUBRIC_ITEMS);
    if (!parsed.ok) {
      this.report("review-chapter", unit, "failed", parsed.message, started, bought.costUsd, bought.model);
      throw new Stop("failed", `a chapter's editorial review was not usable: ${parsed.message}; Resume tries again`);
    }
    const open = parsed.findings.filter((f) => f.severity === "material").length;
    // Each observation's window is recorded on its own, so a review still holds for the observations a chapter cites after a person's edit took others out of it (#482).
    const read: Record<string, string> = windows === null ? {} : { transcripts: JSON.stringify(windows.perClaim) };
    await this.deps.ledger.writeStep(this.record("review-chapter", unit, fp, { proposal: parsed.findings, outputs: { material: String(open), items: items.join(","), ...read }, costUsd: bought.costUsd, model: bought.model }));
    this.report("review-chapter", unit, "ran", last ? `its ${changedInputs(last.inputs, fp.inputs).join(" and ")} changed` : "not reviewed yet", started, bought.costUsd, bought.model);
    return { findings: parsed.findings };
  }

  /**
   * The review that still holds for these items: one made for exactly them, or else the newest made for at least them, in
   * the same order and context, with how many of its items are gone. A stored review whose findings are not valid is never
   * read: it is passed over, and a review is made again.
   * A newest review that no longer holds is not passed over for an older one, and the chapter is reviewed again: one that
   * covers a line a repair took out (the chapter reads differently because automatic production changed it, not because a
   * person took a line on), and one made under the previous prompt version that found something material. One made under
   * that version that found nothing material holds, so a better prompt never buys a clean chapter's review again (#386).
   * Neither rule applies when no review can be made (`buy` false): what the review found about the chapter's titles is then
   * still all there is, and dropping it would let the production past a title that states a fact.
   * Without the source library (`windows` "unavailable") both rules still apply, so a review that would be bought again
   * is not kept: the caller stops the run for the library instead of letting a chapter pass unreviewed.
   */
  private async keptReview(unit: string, fp: { fingerprint: string; inputs: Record<string, string> }, items: readonly string[], buy: boolean, windows: ReadonlyArray<[string, string]> | "unavailable" | null = null): Promise<{ findings: EditorialFinding[]; removed: number } | null> {
    const exact = await this.deps.ledger.readStep(fp.fingerprint);
    if (exact?.status === "succeeded" && isStoredFindings(exact.proposal)) return { findings: exact.proposal, removed: 0 };
    const records = (await this.deps.ledger.listSteps()).filter((r) => r.unit === unit && r.status === "succeeded");
    const takenOut = new Set(records.filter((r) => r.kind === "repair-chapter").flatMap((r) => (r.outputs.removed ?? "").split(",")).filter((item) => item !== "" && !items.includes(item)));
    const previous = new Set(previousEditorialPromptVersions(this.sourceDriven(), EDITORIAL_PROMPT_VERSION, SOURCE_EDITORIAL_PROMPT_VERSION, this.correctsVersion()).map((v) => digest(v)));
    // What a source-driven review read of the transcript is compared per observation still cited (#482), so a person's edit that takes the only line citing one out of the chapter costs nothing.
    // A generated review read none; with no library nothing can say what the transcript is now, and a review made for these lines holds; one made before #482 recorded none and counts as made under the version before.
    const readSame = (review: StepRecord) => {
      if (windows === null || windows === "unavailable") return true;
      if (review.outputs.transcripts === undefined) return previous.has(review.inputs.prompt) && review.inputs.transcripts === undefined;
      const stored = storedWindows(review.outputs.transcripts);
      return stored !== null && windows.every(([id, read]) => stored.get(id) === read);
    };
    for (const review of records.filter((r) => r.kind === "review-chapter").sort((a, b) => b.at.localeCompare(a.at))) {
      if (!isStoredFindings(review.proposal) || ["title", "claimsToCite", "rubric"].some((k) => review.inputs[k] !== fp.inputs[k]) || !readSame(review)) continue;
      if (review.inputs.prompt !== fp.inputs.prompt && !previous.has(review.inputs.prompt)) continue;
      const held = (review.outputs.items ?? "").split(",");
      // The items left must be the earlier ones in their earlier order: a reordered chapter reads differently.
      if (!keepsOrder(items, held)) continue;
      if (buy && held.some((item) => takenOut.has(item))) return null;
      if (buy && previous.has(review.inputs.prompt) && review.proposal.some((f) => f.severity === "material")) return null;
      return { findings: review.proposal, removed: held.length - items.length };
    }
    return null;
  }

  /**
   * One repair round (#346, #386): the story director returns the chapter as it should read, for the material findings, and
   * what changed is committed in one change set scoped to the lines it changes and the scenes that show them. What was
   * written is recorded as the script's and the revisions' lines are, on the record that commits it (so a crash after the
   * commit keeps it), together with the round, the anchor it followed (see `repairHistory`) and the lines it took out (see
   * `keptReview`). A new line's id comes from the repair's fingerprint, so a repair committed after a crash is the change
   * set it was. False when a stored repair is not valid: nothing was applied and the chapter's findings stand.
   * In a run that only corrects (#580) the answer is the corrections of the lines in `changeable` alone, stored and
   * committed as any repair is, and the step's report says how each line's length changed and what was left out.
   */
  private async repairChapter(view: ChapterView, material: readonly EditorialFinding[], changeable: ReadonlySet<string>, round: number, history: { named: readonly string[]; earlier: readonly ChapterRepair[] }): Promise<boolean> {
    const started = Date.now();
    const unit = view.chapter.id;
    const craft = view.story !== null && this.craft ? await this.correctionReads(view, material, started) : null;
    // A correction by the rules of story commits the claims it asks for before its own lines: what was bought is kept from before that, and what it added is no new input of it.
    const boughtFp = craft ? fingerprint({ kind: "find-footage", unit, inputs: { part: "correction", chapter: this.chapterDigest(view), findings: material, round, anchor: history.named } }) : null;
    const had = boughtFp ? await this.deps.ledger.readStep(boughtFp.fingerprint) : null;
    const last = had?.status === "succeeded" && isBoughtCorrection(had.proposal) ? had.proposal : null;
    // One that could not be used is not read again, and what it added is no new input either, so the attempts are still counted together.
    const kept = had?.outputs.unusable ? null : last;
    let added: readonly string[] = last?.added ?? [];
    const claims = craft?.claims.filter((c) => !added.includes(c.id)) ?? narratableClaims(this.doc);
    // A source-driven repair reads every observation it may cite in the transcript around its quotes (#482), and names those windows.
    const windows = this.observationWindows(claims.map((c) => c.id));
    if (windows === "unavailable") {
      throw this.cannotRead("repair-chapter", unit, started);
    }
    const fp = fingerprint({
      kind: "repair-chapter",
      unit,
      inputs: {
        chapter: this.chapterDigest(view),
        // Which lines may be added, moved or removed, and where.
        sections: view.sections.map((x) => [x.id, x.open, x.lineIds]),
        findings: material,
        targets: [...changeable].sort(),
        claims: claims.map((c) => [c.id, c.text]),
        round,
        anchor: history.named,
        // The earlier rounds change the answer, so they are an input; the earlier chapters' lines are context and are not.
        earlier: history.earlier,
        // Which lines a correction may not take out, whatever its section allows.
        ...(view.story ? { stays: view.story.stays } : {}),
        ...(craft ? { treatment: this.treatment, footage: craft.reading?.documents ?? null } : {}),
        rubric: this.rubricVersion(),
        prompt: this.promptVersion(),
        ...(windows === null ? {} : { transcripts: windows.digest }),
      },
    });
    let record = await this.deps.ledger.readStep(fp.fingerprint);
    let cost: number | null = null;
    let model: string | null = null;
    let why = `round ${round}${round > MAX_REPAIR_ROUNDS ? "" : ` of ${MAX_REPAIR_ROUNDS}`}: ${material.length} material finding${material.length === 1 ? "" : "s"}`;
    if (!((record?.status === "committing" || record?.status === "succeeded") && record.proposal !== null)) {
      const rules = craft ? CRAFT_CORRECTION_SYSTEM_PROMPT : view.story ? CORRECTION_SYSTEM_PROMPT : windows === null ? REPAIR_SYSTEM_PROMPT : SOURCE_REPAIR_SYSTEM_PROMPT;
      const again = kept?.fingerprint === fp.fingerprint ? kept : null;
      const bought = again ?? await this.callModel({
        role: "director.script",
        fingerprint: fp.fingerprint,
        step: { kind: "repair-chapter", unit, started },
        what: "a chapter's repair",
        exhausted: `a chapter's repair was attempted ${MAX_ATTEMPTS} times without being kept; edit the chapter yourself to settle its findings`,
        systemPrompt: this.seenRules(withPlaybookRule(rules, this.doc.brief.playbook, windows !== null), windows === null ? null : windows.byClaim, "writer"),
        schema: craft ? CRAFT_CORRECTION_SCHEMA : view.story ? CORRECTION_SCHEMA : REPAIR_SCHEMA,
        input: (craft && this.treatment ? arguesPart(this.treatment) : "") + repairInput(view, material, changeable, claims, { playbook: playbookFacts(this.doc.brief.playbook, madeTo(this.doc, this.run).brief.targetDurationMs, this.doc.workflow === "hybrid"), rounds: history.earlier, roomMs: roomMs(this.doc), ...(windows === null ? {} : { source: { claims: windows.claims, passages: windows.byClaim } }) }) + (craft ? supportPart(craft.later, craft.reading?.documents ?? null) : ""),
      });
      cost = again ? null : bought.costUsd;
      model = bought.model;
      if (again) why = `round ${round}: the correction bought earlier for these findings; no new model call`;
      const keep = async (more: readonly string[], outputs: Record<string, string> = {}) => {
        added = [...new Set([...added, ...more])];
        if (boughtFp) await this.deps.ledger.writeStep(this.record("find-footage", unit, boughtFp, { outputs, proposal: { fingerprint: fp.fingerprint, output: bought.output, costUsd: bought.costUsd, model: bought.model, added: [...added] } satisfies BoughtCorrection }));
      };
      if (!again) await keep([]);
      const answer = craft ? await this.withSupport(bought.output, view, material, claims, craft.reading, keep) : { output: bought.output, claims };
      const before = sectionsOf(view);
      let ignored = 0;
      const corrected = view.story ? parseCorrection(answer.output, view, changeable, answer.claims) : null;
      if (corrected?.ok) {
        ignored = corrected.ignored;
        // Taking lines out while others grow could still pass the format's length. That too asks for more than a correction may, so none of it is applied and the run goes on.
        if (tooLong(this.doc, { before, sections: corrected.sections }, (await this.voiceRate()).wpm) !== null) {
          ignored += repairChanges({ findings: [], before, sections: corrected.sections }).length;
          corrected.sections = before;
        }
      }
      const parsed = corrected ?? parseRepair(bought.output, view, changeable, claims, (n) => `line-r-${fp.fingerprint.slice(0, 16)}-${n + 1}`);
      const refused = parsed.ok ? tooLong(this.doc, { before, sections: parsed.sections }, (await this.voiceRate()).wpm) : parsed.message;
      if (!parsed.ok || refused !== null) {
        // An answer that cannot be used is asked for again, never read again. It was bought all the same, and a record of what was is never replaced by a failed one, so this says what became of it.
        await keep([], { unusable: "true" });
        this.report("repair-chapter", unit, "failed", refused!, started, cost, model);
        throw new Stop("failed", `a chapter's repair was not usable: ${refused}; Resume tries again`);
      }
      const repair: ChapterRepair = { findings: [...material], before, sections: parsed.sections };
      // Only the lines it really writes are remembered: a line returned as it was stays as the claims under it left it.
      const written = this.writtenOutputs(linesWritten(repair, this.knownClaimIds()).map((r) => ({ id: r.lineId, text: r.text, claimIds: r.claimIds })));
      const left = new Set(parsed.sections.flatMap((x) => x.lines.map((l) => l.lineId)));
      const items = this.reviewItems(view);
      const removed = view.lines.flatMap((l, i) => (left.has(l.id) ? [] : [items[i]]));
      const outputs = { round: String(round), anchor: history.named.join(","), ...(removed.length > 0 ? { removed: removed.join(",") } : {}), ...(ignored > 0 ? { ignored: String(ignored) } : {}), ...written };
      record = this.record("repair-chapter", unit, fp, { status: "committing", proposal: repair, changeSetId: `cs-repair-${fp.fingerprint.slice(0, 16)}`, costUsd: bought.costUsd, model, outputs });
      await this.deps.ledger.writeStep(record);
    } else {
      why = `round ${round}: committing the repair made earlier for these findings; no new model call`;
    }
    return this.commitRepair(view, record!, changeable, history, { why, started, cost, model });
  }

  /**
   * What a correction reads by the rules of story (#601): the claims of the chapter and of the events it tells, in place of
   * the whole dossier; the footage of those events, where a finding is about something nothing shows; and what the narrator
   * says later, which may lean on what a correction would take out. All of the dossier where no event can be told apart.
   */
  private async correctionReads(view: ChapterView, material: readonly EditorialFinding[], started: number): Promise<{ claims: NarratableClaim[]; reading: Extract<SourceReading, { ok: true }> | null; later: string[] }> {
    const all = narratableClaims(this.doc);
    const { views } = await this.editorialState();
    const later = views.slice(views.findIndex((v) => v.chapter.id === view.chapter.id) + 1).flatMap((v) => v.lines.map((l) => l.text));
    const collectionId = this.run.source?.collectionId;
    // What the observations rest on cannot be read now: the repair says so itself.
    if (!collectionId || !this.treatment || !this.library || this.observationWindows(all.map((c) => c.id)) === "unavailable") return { claims: all, reading: null, later };
    const { offer, library } = await this.sourceOffer(all, collectionId, started);
    const cited = new Set((this.doc.script?.sections ?? []).filter((s) => view.chapter.sectionIds.includes(s.id)).flatMap((s) => s.lines.flatMap((l) => l.claimIds)));
    const its = chapterClaims(cited, all, this.treatment.events, (e) => claimsOf({ moments: [...e.moments, ...(e.outcomeAt ?? [])] }, all, offer));
    const { claims, events } = its.events.length > 0 ? its : { claims: all, events: this.treatment.events };
    const looks = this.seen !== null && material.some((f) => f.ground !== "contradicted");
    return { claims, reading: looks ? supportReading(this.doc, library, collectionId, this.seen!, events, this.read, SUPPORT_CHARS) : null, later };
  }

  /**
   * A correction's answer once the claims it asks for were judged (#601): each checked as research's are, its passages looked
   * for in what the correction was given, committed to the dossier and assessed by the verifier in a call of its own. Only
   * a claim found supported is cited; any other line says what its correction falls back to. The claims stay in the dossier
   * either way, with their verdicts, as research's do. `adding` hears which are new before they are committed.
   */
  private async withSupport(output: unknown, view: ChapterView, material: readonly EditorialFinding[], claims: NarratableClaim[], reading: Extract<SourceReading, { ok: true }> | null, adding: (claimIds: string[]) => Promise<void>): Promise<{ output: unknown; claims: NarratableClaim[] }> {
    const { asked, claims: wanted } = askedSupport(output, material, (label) => lineLabelled(view, label)?.id ?? null) ?? { asked: null, claims: [] };
    if (!asked) return { output, claims };
    const found = new Map<object, string>();
    const proposals: ResearchProposal[] = [];
    for (const claim of reading ? wanted : []) {
      const parsed = parseSourceResearch({ claims: [claim] }, reading!.chunks, this.library!, this.deps.now(), reading!.seen, this.seen?.notes ?? null, 1);
      if (!parsed.ok || parsed.proposal.claims[0].status !== "supported" || !isResearchProposal(parsed.proposal)) continue;
      found.set(claim, parsed.proposal.claims[0].id);
      proposals.push(parsed.proposal);
    }
    if (proposals.length > 0) {
      const proposal = joinedResearch(proposals);
      await this.keepSourceTexts(reading!, proposal.sources);
      const ops = researchOps(this.doc, proposal);
      const fresh = ops.flatMap((op) => (op.op === "upsertClaim" ? [op.claim.id] : []));
      if (fresh.length > 0) await adding(fresh);
      if (ops.length > 0) await this.commit("Claims found for a correction", [{ id: `cs-support-${digest([view.chapter.id, this.doc.revision, proposal.claims.map((c) => c.id)]).slice(0, 16)}`, ops }]);
      await this.verifyClaims(new Set(found.values()));
    }
    const may = new Map(narratableClaims(this.doc).map((c) => [c.id, c]));
    const known = new Map(claims.map((c) => [c.id, c.ref]));
    const added = [...new Set(found.values())].filter((id) => may.has(id) && !known.has(id)).map((id, i) => ({ ...may.get(id)!, ref: `S${i + 1}` }));
    for (const c of added) known.set(c.id, c.ref);
    const settled = settledCorrections(asked, (support) => {
      const id = found.get(support);
      return id !== undefined && may.has(id) ? (known.get(id) ?? null) : null;
    });
    if (wanted.length > 0) this.deps.log("correction_support", { productionId: this.productionId, chapterId: view.chapter.id, asked: wanted.length, found: found.size, supported: [...found.values()].filter((id) => may.has(id)).length });
    return { output: settled, claims: [...claims, ...added] };
  }

  /**
   * What is left after the last repair round, in a run that finishes its video by itself (#584): each line a material
   * finding still names goes back to a wording a review passed (`passedWordings`), as after a look at the draft that said
   * too much, or is taken out when it has none, with no model call, instead of the video waiting silent for a person. A
   * strict reader finds something new in every rewording, so another round would not end it. The review the chapter has
   * still holds for the lines left, so a cut buys no review and never leads to another cut; that is why the record does
   * not name the lines as `removed` (see `keptReview`). A chapter with a line put back is reviewed as it then reads, unless
   * it was before. False when nothing was.
   */
  private async takeOutOpenLines(view: ChapterView, material: readonly EditorialFinding[], open: ReadonlySet<string>, round: number, history: { named: readonly string[] }): Promise<boolean> {
    const started = Date.now();
    const unit = view.chapter.id;
    const earlier = withoutOpenLines(view, material, open, await this.passedWordings(view));
    // Longer lines could pass the format's length: then what is open is only taken out.
    const repair = earlier && tooLong(this.doc, earlier, (await this.voiceRate()).wpm) === null ? earlier : withoutOpenLines(view, material, open);
    if (!repair) return false;
    const fp = fingerprint({ kind: "repair-chapter", unit, inputs: { cut: repair, rubric: this.rubricVersion(), prompt: this.promptVersion() } });
    const stored = await this.deps.ledger.readStep(fp.fingerprint);
    if (stored?.status === "succeeded") return false;
    const record = stored ?? this.record("repair-chapter", unit, fp, { status: "committing", proposal: repair, changeSetId: `cs-cut-${fp.fingerprint.slice(0, 16)}`, costUsd: null, model: null, outputs: { round: String(round), anchor: history.named.join(","), cut: "true", ...this.writtenOutputs(linesWritten(repair, this.knownClaimIds()).map((r) => ({ id: r.lineId, text: r.text, claimIds: r.claimIds }))) } });
    if (!stored) await this.deps.ledger.writeStep(record);
    const changes = repairChanges(repair);
    const [gone, same] = [changes.filter((c) => c.kind === "removed").length, changes.filter((c) => c.kind === "reworded").length];
    const done = [...(same > 0 ? [`${same} put back as a review passed ${same === 1 ? "it" : "them"}`] : []), ...(gone > 0 ? [`${gone} taken out`] : [])].join(" and ");
    return this.commitRepair(view, record, open, history, { why: `of the lines still open after the last correction ${done}; no model call`, started, cost: null, model: null });
  }

  /**
   * The lines of a chapter the person brought back, which nothing changes again (#594): one a correction or a cut took
   * out that is here, and one that reads as one of them found it, unless the last of them to change it wrote just that.
   * They are in the order of the video's own revisions, which no undo and no clock turns back. A line automatic
   * production wrote again after them is its own, not brought back, though it says the same: the script or the
   * revision that wrote it as it is was stored after them, or another change decided it than the one that had when it was corrected (`decided`,
   * by the line's authorship stamp, which an undo brings back with the words; a record without it is taken for theirs).
   */
  private async broughtBack(view: ChapterView): Promise<Set<string>> {
    const at = (r: StepRecord) => Number(r.outputs.revision) || 0;
    const steps = (await this.deps.ledger.listSteps()).filter((r) => r.status === "succeeded");
    const stamps = new Map(view.lines.map((l) => [l.id, l.author?.changeSetId]));
    // Only what wrote the line as it is counts: a later script or revision the person has gone back past says nothing of it.
    const written = (lineId: string) => Math.max(0, ...steps.filter((r) => (r.kind === "script" || r.kind === "revise-line") && r.changeSetId === stamps.get(lineId)).map(at));
    const changes = steps
      .filter((r) => r.kind === "repair-chapter" && r.unit === view.chapter.id && isChapterRepair(r.proposal, null))
      .sort((a, b) => at(a) - at(b) || (Number(a.outputs.round) || 0) - (Number(b.outputs.round) || 0))
      .flatMap((r) => {
        const decided = JSON.parse(r.outputs.decided ?? "{}") as Record<string, string>;
        return repairChanges(r.proposal as ChapterRepair).map((c) => {
          const id = "was" in c && c.was ? c.was.lineId : null;
          return { ...c, stands: id !== null && at(r) >= written(id) && (decided[id] === undefined || decided[id] === stamps.get(id)) };
        });
      });
    const last = new Map(changes.flatMap((c) => (c.kind === "reworded" ? [[c.was.lineId, c.line.text] as const] : [])));
    const texts = new Map(view.lines.map((l) => [l.id, l.text]));
    return new Set(changes.filter((c) => c.stands).flatMap((c) => (c.kind === "removed" ? texts.has(c.was.lineId) : c.kind === "reworded" && texts.get(c.was.lineId) === c.was.text && last.get(c.was.lineId) !== c.was.text) ? [(c as { was: RepairedLine }).was.lineId] : []));
  }

  /**
   * What each line of a chapter said, last, when a review read it and no review ever found anything material in it (#584),
   * where it says something else now. A wording is known by the digest a review keeps of its lines, which holds what its
   * claims said, so one whose claims changed since is not among them, and neither is one that may not be narrated now. One
   * found wrong once never is again, so putting a line back always ends.
   */
  private async passedWordings(view: ChapterView): Promise<Map<string, RepairedLine>> {
    const steps = (await this.deps.ledger.listSteps()).filter((r) => r.status === "succeeded").sort((a, b) => a.at.localeCompare(b.at));
    const reviews = steps.flatMap((r) => (r.kind === "review-chapter" && r.unit === view.chapter.id && isStoredFindings(r.proposal) ? [{ items: new Set((r.outputs.items ?? "").split(",")), named: new Set(r.proposal.flatMap((f) => (f.severity === "material" && f.title === null ? [f.lineId] : []))) }] : []));
    const passes = ({ lineId, text, claimIds }: RepairedLine) => {
      if (!lineNarratable(this.doc, claimIds)) return false;
      const item = this.lineItem(lineId, text, claimIds);
      const read = reviews.filter((r) => r.items.has(item));
      // A finding about the chapter as a whole (null) names none of its lines, and passes none.
      return read.some((r) => !r.named.has(null)) && !read.some((r) => r.named.has(lineId));
    };
    const known = this.knownClaimIds();
    const now = new Map(view.lines.map((l) => [l.id, lineDigest(l)]));
    const out = new Map<string, RepairedLine>();
    for (const { kind, unit, proposal } of steps) {
      let said: readonly RepairedLine[] = [];
      if (kind === "script" && isScriptProposal(proposal, known)) said = proposedLines(proposal).map(({ id, text, claimIds }) => ({ lineId: id, text, claimIds }));
      else if (kind === "revise-line" && isLineRevision(proposal, known)) said = [{ lineId: unit, text: proposal.text, claimIds: proposal.claimIds }];
      else if (kind === "repair-chapter" && isChapterRepair(proposal, known)) said = [...proposal.before, ...proposal.sections].flatMap((s) => s.lines);
      for (const line of said) if (now.has(line.lineId) && now.get(line.lineId) !== lineDigest(line) && passes(line)) out.set(line.lineId, line);
    }
    return out;
  }

  /** The lines taken out so far because no correction settled them (#584), as they were recorded. */
  private async cutsMade(): Promise<StepRecord[]> {
    return (await this.deps.ledger.listSteps()).filter((r) => r.kind === "repair-chapter" && r.status === "succeeded" && r.outputs.cut === "true");
  }

  /** What the reviews of the chapters changed in the script and why, so a look at the draft hears what became of its own words (#603). */
  private async correctionsMade(): Promise<Correction[]> {
    return (await this.deps.ledger.listSteps()).flatMap(({ kind, status, proposal }) =>
      kind !== "repair-chapter" || status !== "succeeded" || !isChapterRepair(proposal, null) ? [] : repairChanges(proposal).flatMap((c) => {
        const found = "was" in c && proposal.findings.find((f) => f.lineId === c.was.lineId);
        return found ? [{ lineId: c.was.lineId, was: c.was.text, why: found.problem }] : [];
      }),
    );
  }

  /** Says which lines were taken out or put back because no correction settled them (#584), and why, for as long as that is so. */
  private async reportLinesTakenOut(): Promise<void> {
    const cuts = await this.cutsMade();
    if (cuts.length === 0) return;
    const sections = new Set((this.doc.script?.sections ?? []).map((s) => s.id));
    const chapters = new Map((this.doc.script?.chapters ?? []).map((c) => [c.id, c.title]));
    for (const { unit, proposal } of cuts) {
      if (!isChapterRepair(proposal, null) || proposal.before.some((s) => !sections.has(s.sectionId))) continue;
      for (const change of repairChanges(proposal)) {
        if (change.kind !== "removed" && change.kind !== "reworded") continue;
        const f = proposal.findings.find((x) => x.lineId === change.was.lineId)!;
        const line = this.findLine(change.was.lineId)?.line;
        if (change.kind === "reworded") {
          if (line?.text === change.line.text) this.findings.push({ code: "editorial_note", severity: "info", lineIds: [line.id], message: `${chapters.get(unit) ?? unit}, ${f.rubric}: ${f.problem} ("${excerpt(change.was.text)}", put back as it was before that change because it was still open after the last correction)` });
          continue;
        }
        if (line) continue;
        this.findings.push({ code: "editorial_note", severity: "info", message: `${chapters.get(unit) ?? unit}, ${f.rubric}: ${f.problem} ("${excerpt(change.was.text)}", taken out of the script because it was still open after the last correction)` });
      }
    }
  }

  /** Commits a stored repair as one change set and records it as done. False when it is not valid for the chapter as it is now: nothing was applied. */
  private async commitRepair(view: ChapterView, record: StepRecord, changeable: ReadonlySet<string>, history: { named: readonly string[] }, told: { why: string; started: number; cost: number | null; model: string | null }): Promise<boolean> {
    const { started, cost, model } = told;
    const unit = view.chapter.id;
    let why = told.why;
    // A stored repair that is not valid is never committed or bought again: the chapter stays as it is, with its findings.
    const proposal = record.proposal;
    if (!isChapterRepair(proposal, this.knownClaimIds()) || !canCommit(this.doc, proposal, view, changeable, (await this.voiceRate()).wpm)) {
      this.findings.push({ code: "stored_repair_invalid", severity: "material", message: `the repair stored for the chapter "${excerpt(view.chapter.title)}" is not valid, so it was not applied; edit its lines in the Outline` });
      this.report("repair-chapter", unit, "failed", "the stored repair is not valid", started);
      return false;
    }
    // Kept with the record, so a correction committed after a crash still says what of its answer was left out.
    const corrections = view.story && record.outputs.cut !== "true" ? correctionReport(proposal, Number(record.outputs.ignored) || 0) : "";
    const { ops, lineIds, sceneIds } = repairOps(this.doc, proposal, (await this.voiceRate()).wpm);
    if (ops.length > 0) {
      // Nothing reloads the document between the decision and here, so this holds; it keeps a later change from rewriting a line that moved or was edited.
      const byId = new Map(view.lines.map((l) => [l.id, l]));
      for (const id of lineIds) {
        const now = this.findLine(id);
        if (!now || lineDigest(now.line) !== lineDigest(byId.get(id)!)) throw new Retry();
      }
      // A new line is in the scope of the scene it is put in.
      await this.commit("Lines repaired after an editorial review", [{ id: record.changeSetId!, ops }], [...lineIds.map((lineId) => ({ kind: "script-line" as const, lineId })), ...sceneIds.map((sceneId) => ({ kind: "scene" as const, sceneId }))]);
    } else {
      why = `round ${record.outputs.round}: the repair changed no line`;
    }
    if (corrections) why = `${why}; ${corrections}`;
    // The round is recorded even when nothing changed, with the anchor it followed: the chapter's history counts it (see `repairHistory`).
    await this.deps.ledger.writeStep({ ...record, status: "succeeded", outputs: { ...this.lineOutputsOf(record, this.knownClaimIds()), anchor: history.named.join(","), revision: String(this.doc.revision), decided: JSON.stringify(Object.fromEntries(view.lines.flatMap((l) => (l.author ? [[l.id, l.author.changeSetId]] : [])))) }, at: this.deps.now() });
    this.report("repair-chapter", unit, ops.length > 0 ? "ran" : "skipped", why, started, cost, model);
    return true;
  }

  /**
   * The chapter's last review as findings: what is still open on what automatic production wrote holds readiness, and
   * so does a line nothing attributes to anyone after a lost ledger, until the person edits it (it is theirs then);
   * what is in a scene the person decided, or in a script they approved, is theirs to keep, and is reported without
   * holding it. What a person wrote or edited is not reviewed at all, so it has no finding, and once they have edited any line of a chapter its
   * whole-chapter findings (about no line in particular) are dropped: they have taken it on (`takenOn`). A factual-accuracy one is
   * not, and says what settles it (`settling`). A finding about a line names it (`lineIds`), for the headline and the Outline.
   */
  private reportEditorial(view: ChapterView, findings: readonly EditorialFinding[], round: number, changeable: ReadonlySet<string>, unattributed: ReadonlySet<string>): void {
    const scenes = this.doc.storyboard?.scenes ?? [];
    const reviewed = new Map(view.lines.map((l) => [l.id, l]));
    const number = (id: string) => scenes.findIndex((s) => s.id === id) + 1;
    const holders = (lineId: string) => scenes.filter((x) => x.scriptLineIds.includes(lineId));
    const decidedOf = (lineId: string) => holders(lineId).map((x) => heldBy(this.doc, x)).find((h) => h !== null) ?? null;
    const phrase = (numbers: number[]) => (numbers.length === 1 ? `scene ${numbers[0]}` : `scenes ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`);
    for (const f of findings) {
      const head = `${view.chapter.title}, ${f.rubric}: ${f.problem}`;
      if (f.title !== null) {
        // A title on screen is the scene's, and every scene showing it is named: one in scenes the person decided is never held against the run.
        const shown = (view.titles.find((t) => t.text === f.title)?.sceneIds ?? []).flatMap((id) => scenes.filter((s) => s.id === id));
        const theirs = shown.every((s) => heldBy(this.doc, s) !== null);
        const where = `the title "${excerpt(f.title)}" on screen${shown.length > 0 ? ` in ${phrase(shown.map((s) => number(s.id)))}` : ""}`;
        if (f.severity === "minor") this.findings.push({ code: "editorial_note", severity: "info", ...(shown[0] ? { sceneId: shown[0].id } : {}), title: f.title, message: `${head} (${where}; suggested: ${f.fix})` });
        else {
          // A title is never narrated, so a finding about one holds review but never the chapter's narration (#348).
          this.findings.push({
            code: theirs ? "editorial_on_your_line" : "editorial_open",
            severity: "material",
            ...(shown[0] ? { sceneId: shown[0].id } : {}),
            title: f.title,
            message: `${head} (${where}, ${theirs ? "in a scene you decided, never rewritten" : "a title is never rewritten automatically, so retitle its scenes in the Outline to settle this"}; suggested: ${f.fix})`,
          });
        }
        continue;
      }
      if (takenOn(view, f)) continue;
      // A finding about a line names it, with what it said as reviewed, so the Studio can tell when it has changed since (#356).
      const line = f.lineId !== null ? reviewed.get(f.lineId) : undefined;
      const lineIds = f.lineId !== null ? { lineIds: [f.lineId], ...(line ? { lineContents: { [line.id]: { text: line.text, claimIds: [...line.claimIds] } } } : {}) } : {};
      const scene = f.lineId ? (holders(f.lineId).find((x) => heldBy(this.doc, x) !== null) ?? holders(f.lineId)[0]) : undefined;
      const where = f.lineId ? `"${excerpt(line?.text ?? "")}"` : "the chapter as a whole";
      if (f.severity === "minor") {
        this.findings.push({ code: "editorial_note", severity: "info", ...(scene ? { sceneId: scene.id } : {}), ...lineIds, message: `${head} (${where}; suggested: ${f.fix})` });
        continue;
      }
      const decided = f.lineId !== null ? decidedOf(f.lineId) : view.lines.length > 0 && view.lines.every((l) => decidedOf(l.id) !== null) ? "decided" : null;
      // A script the person approved is theirs, as a scene they decided is (#345): none of its lines is repaired.
      const approved = this.doc.script?.status === "approved";
      const lost = f.lineId !== null ? unattributed.has(f.lineId) : changeable.size === 0 && !decided && !approved;
      const rounds = round >= MAX_REPAIR_ROUNDS ? `still open after ${MAX_REPAIR_ROUNDS} repair rounds` : "not repaired";
      const settle = this.settling(view, f);
      const why = decided
        ? f.lineId !== null
          ? `in a scene ${decided}`
          : "in scenes you decided"
        : approved
          ? "in the script you approved, never rewritten"
          : lost
            ? f.lineId !== null
              ? "automatic production lost the record of who wrote this line, so it cannot repair it; edit the line in the Outline to settle this"
              : `automatic production cannot repair any line of it; ${settle}`
            : f.lineId !== null
              ? rounds
              : `${rounds}; ${settle}`;
      // In a run that finishes its video by itself, what could not be taken out is told and never keeps the video silent (#584).
      if (!decided && !approved && !this.run.watches) this.editorialOpen.add(view.chapter.id);
      this.findings.push({ code: decided || approved ? "editorial_on_your_line" : "editorial_open", severity: "material", ...(scene ? { sceneId: scene.id } : {}), ...lineIds, message: `${head} (${where}, ${why}; suggested: ${f.fix})` });
    }
  }

  /**
   * What settles a whole-chapter finding, by rubric item and by what automatic production still owns in the chapter. Any
   * line the person edits is theirs, so a whole-chapter finding is dropped once they own one (`takenOn`), and editing any
   * line settles it. A fact no cited claim supports is never dropped that way, and its review is kept for what is left of
   * the chapter, so it is settled only once no line automatic production wrote (`view.lines`) and no title it set
   * (`view.titles`) is left: the message names whichever of the two the chapter still holds.
   */
  private settling(view: ChapterView, f: EditorialFinding): string {
    const lines = view.lines.length > 0;
    const retitle = "retitle every scene of this chapter whose title automatic production set";
    if (!failsClosed(f.rubric)) return lines ? "edit any line of this chapter in the Outline to settle this" : `${retitle}, in the Outline`;
    const rewrite = "rewrite every line of this chapter that automatic production wrote";
    return `${lines ? "an edit of one line does not settle it: " : ""}${[...(lines ? [rewrite] : []), ...(view.titles.length > 0 ? [retitle] : [])].join(" and ")}, in the Outline`;
  }

  /**
   * The narration gate (#345): a line citing a claim that may not be narrated
   * now (no current verdict, or one other than supported, unless it is the
   * person's own assertion) is held from narration, with a material finding
   * that names the lines (the first few quoted, every one by id for the
   * Outline). A held line stays in the script, is never narrated (#348) and
   * is left out of the captions. The scene captions are realized without it;
   * the compiler leaves it out of every preview, render and export besides,
   * and never plays a take that says it, so the gate holds before any pass
   * has run. A scene the person decided is never re-realized, but an
   * automatic caption in it follows the script all the same (`captionShown`),
   * or its take's words when it is narrated. A caption a person
   * or an agent wrote or edited is theirs: it shows its own words, once no
   * line of its scene is held, whatever a line says, and the finding says so.
   */
  private holdUnnarratableLines(): void {
    const ok = this.narratableIds();
    const held = this.scriptLines().filter((l) => !lineNarratable(this.doc, l.claimIds, ok));
    if (held.length === 0) return;
    const scenes = this.doc.storyboard?.scenes ?? [];
    // A line a locked scene shows cannot change, nor can that scene's caption: rewriting is not advice for it.
    const lockedLines = held.filter((l) => lockedScriptLine(this.doc, l.id)).length;
    const own = held.filter((l) => {
      const scene = scenes.find((s) => s.scriptLineIds.includes(l.id));
      return scene !== undefined && !lockedScriptLine(this.doc, l.id) && sceneCaptionSource(this.doc, scene, isCaptionsClip) === "own";
    }).length;
    const one = held.length === 1;
    const quoted = held.slice(0, HELD_LINES_NAMED).map((l) => `"${excerpt(l.text)}"`);
    const more = held.length - quoted.length;
    const them = one ? "it" : "them";
    const free = held.length - lockedLines;
    const rewrite = free === 0 ? "" : `; rewrite ${free === held.length ? (one ? "it" : "each") : `each of the other ${free}`} in the Outline to release ${free === held.length ? them : free === 1 ? "it" : "them"}`;
    const locked = lockedLines === 0 ? "" : `; ${lockedLines === held.length ? (one ? "it is" : "they are") : `${lockedLines} ${lockedLines === 1 ? "is" : "are"}`} in a locked scene, which cannot change, so ${lockedLines === 1 ? "that line stays" : "those lines stay"} held unless you undo the lock or restore a version from before it`;
    this.findings.push({
      code: "lines_held_from_narration",
      severity: "material",
      lineIds: held.map((l) => l.id),
      message: `${held.length} line${one ? " cites" : "s cite"} a claim not assessed as supported, so ${one ? "it is" : "they are"} held from narration and left out of the captions, previews and renders: ${quoted.join(", ")}${more > 0 ? ` and ${more} more` : ""}${locked}${rewrite}${own > 0 ? `. ${own} ${own === 1 ? "is" : "are"} in a scene whose caption you or an agent wrote or edited: while a line of the scene is held that caption shows only what the scene's other lines say, if any (nothing when the scene has several captions), and once no line of the scene is held (rewritten, or its claim supported again) it shows its own words again, so rewriting ${own === 1 ? "that line" : "those lines"} in the Outline does not change that caption; edit the caption in Properties` : ""}`,
    });
  }

  /**
   * After a revision failed or ran into the budget: the pass ends, but the
   * held lines are already out of the captions (#345). The finding, the
   * background and the scenes' realization are what a pass that went on would
   * have made next; none spends anything, and an error here never replaces
   * the stop that brought the pass here.
   */
  private async gateBeforeStopping(): Promise<void> {
    try {
      this.holdUnnarratableLines();
      await this.background();
      // Footage chosen before stays; none is bought for a pass that stops here.
      await this.chooseFootage(false);
      await this.chooseGraphics(false);
      // Narration is not settled in a pass that stops here, so a narrated scene is left as it is: the compiler already keeps a held line out of what it says (#348).
      await this.realize(true);
    } catch (error) {
      this.deps.log("gate_before_stopping_failed", { productionId: this.productionId, name: (error as Error)?.name });
    }
  }

  // -- narration -----------------------------------------------------------------

  /**
   * A take that cannot be had (#566): the scenes whose takes are in the video keep them, and only the others wait. With
   * none in place the video is silent (`silent` says so), as when it is first narrated.
   */
  private async waitForTake(code: string, message: string, silent: string, started: number, keep: () => Promise<void>, speaking: ReadonlyArray<{ scene: Scene }>, waits: (scene: Scene) => boolean, about: Pick<Finding, "sceneId" | "retryCharacters"> = {}): Promise<void> {
    await keep();
    if (this.narration.size === 0) return this.silent(code, silent, started, "material", about);
    this.findings.push({ code, severity: "material", message: `${message}. Meanwhile ${this.quietScenes(speaking, waits)}`, ...about });
    this.report("narrate", this.productionId, "skipped", "the scenes narrated already keep their narration", started);
  }

  /** Which scenes have no narration while the others keep theirs. */
  private quietScenes(speaking: ReadonlyArray<{ scene: Scene }>, waits: (scene: Scene) => boolean): string {
    const order = this.sceneIds();
    const quiet = speaking.filter((o) => !waits(o.scene) && !this.narration.has(o.scene.id)).map((o) => order.indexOf(o.scene.id) + 1);
    return `${quiet.length === 1 ? `scene ${quiet[0]} is` : `scenes ${quiet.join(", ")} are`} without narration and the others keep theirs`;
  }

  /** Every scene is realized silent this pass: information when the person chose it (no cap), else material, holding review. */
  private silent(code: string, message: string, started: number, severity: "material" | "info" = "material", about: Pick<Finding, "sceneId" | "retryCharacters"> = {}): void {
    this.narration.clear();
    this.findings.push({ code, severity, message, ...about });
    this.report("narrate", this.productionId, "skipped", "the silent version is made", started);
  }

  /**
   * Narrates each scene that says something, once per content (#348), reusing
   * a take while what its engine is sent is unchanged. All or nothing: when a
   * needed take cannot be had, the takes would pass the format or a scene's
   * text cannot be shown, the video is made silent with a finding. A chapter
   * with an open editorial finding stays silent, a held scene is never
   * narrated, and the cap is checked before each take. The person's presses
   * of "Try once more" are read once: one is cleared when this narration
   * reaches its scene and sends that request or passes it over; one for a
   * scene it stopped before, at the cap or otherwise, stands (#366).
   */
  private async narrate(): Promise<void> {
    const granted = { ...(await this.deps.ledger.readRun())?.narrationRetries };
    const passed = new Set<string>();
    try {
      await this.narrateScenes(granted, passed);
    } finally {
      for (const sceneId of passed) if (granted[sceneId]) this.spentRetries.set(sceneId, granted[sceneId]);
    }
  }

  /**
   * Narrates, adding to `passed` each scene it goes past, sending or passing
   * over its request. A scene it stops at before sending (the cap, the
   * engine) and every scene after it are not added.
   */
  private async narrateScenes(granted: Readonly<Record<string, string>>, passed: Set<string>): Promise<void> {
    this.narration.clear();
    const started = Date.now();
    const scenes = this.doc.storyboard?.scenes ?? [];
    if (scenes.length === 0) return;
    await this.settleReservations();
    // No cap is the person's choice of a silent video, not a failure.
    if ((this.run.budget.narrationCapCharacters ?? 0) <= 0) {
      return this.silent("narration_budget_not_set", "No narration budget is set, so the video is silent; set a narration budget in characters to narrate it", started, "info");
    }
    const installation = this.deps.narration?.installation ?? NO_ENGINES;
    const current = this.doc.voice ?? voiceSnapshot(this.deps.brand.narration);
    if (!current) return this.silent("narration_no_voice", "No narration voice is chosen, so the video is silent. Set this video's brand's voice on the Brands screen (Edit brand, then Narration voice), then press Resume", started);
    const ownEngine = current.engine ?? defaultEngine(installation);
    if (!ownEngine) {
      return this.silent("narration_engine_not_set_up", `No narration engine is set up, so the video is silent. Add ELEVENLABS_API_KEY to .env.local, or set up a local engine (${LOCAL_ENGINE_ENV}), restart CreatorBrio, then press Resume`, started);
    }
    let fix = voiceToFix(this.doc, this.deps.brand.narration, ownEngine);
    const own = fix?.voice ?? this.doc.voice!;
    const voice = (await this.draftVoice(ownEngine, own)) ?? own;
    const engineName = voice.engine ?? ownEngine;
    const ok = this.narratableIds();
    const order = scenes.map((scene) => ({ scene, text: narrationText(this.doc, scene, ok) }));
    // A chapter with an editorial finding open about its lines is not narrated: they are expected to change (#346).
    const sectionLines = new Map((this.doc.script?.sections ?? []).map((x) => [x.id, x.lines.map((l) => l.id)]));
    const open = (this.doc.script?.chapters ?? []).filter((c) => this.editorialOpen.has(c.id)).map((c) => ({ title: c.title, lines: new Set(c.sectionIds.flatMap((id) => sectionLines.get(id) ?? [])) }));
    const waits = (scene: Scene) => open.some((c) => scene.scriptLineIds.some((id) => c.lines.has(id)));
    // The scenes automatic production narrates: they say something and the person does not hold them.
    const speaking = order.filter((o) => o.text !== "" && !heldBy(this.doc, o.scene));
    // Going past a scene passes over its request, and the scenes before it, held or waiting ones included.
    const goPast = (index: number) => scenes.slice(0, index + 1).forEach((s) => passed.add(s.id));
    for (const { scene, text } of order) {
      if (text !== "" && heldBy(this.doc, scene)) this.heldNarrate.set(scene.id, (await this.narrateStep(engineName, voice, scene, sectionDirection(voice, this.doc, scene, ok), text)).fp.fingerprint);
    }
    // A dialogue scene says nothing the narrator says (#474), so it is never narrated; it is realized as the film itself (#483).
    // A scene whose text cannot be shown is never realized, so nothing new is narrated until it can be;
    // the scenes already narrated keep their takes, so none is laid out again meanwhile (#366).
    const unfit = speaking.filter((o) => !waits(o.scene) && realizeBlockers(this.doc, o.scene).length > 0);
    if (unfit.length > 0) return this.waitForText(unfit.map((o) => o.scene), speaking, waits, engineName, voice, ok, fix, started);
    const takes = new Map<string, SceneNarration>();
    const waitForTake = (code: string, message: string, silent: string, about: Pick<Finding, "sceneId" | "retryCharacters"> = {}) => this.waitForTake(code, message, silent, started, () => this.keepPlacedTakes([], speaking, waits, engineName, voice, ok, fix, true), speaking, waits, about);
    // Scenes an editorial finding holds are laid out silent, so they count as they are.
    const pending = new Set(speaking.filter((o) => !waits(o.scene)).map((o) => o.scene.id));
    let engine: NarrationEngine | null = null;
    let stoppedBuying = false;
    let lengthChecked = false;
    for (const { scene, text } of speaking) {
      if (waits(scene)) continue;
      this.checkAbort();
      const at = Date.now();
      const index = scenes.indexOf(scene);
      goPast(index - 1);
      const direction = sectionDirection(voice, this.doc, scene, ok);
      const { inputs, fp, record } = await this.narrateStep(engineName, voice, scene, direction, text);
      const reused = record?.status === "succeeded" ? await this.recordedTake(record) : null;
      if (reused) {
        goPast(index);
        takes.set(scene.id, reused);
        pending.delete(scene.id);
        this.report("narrate", scene.id, "reused", "unchanged", at);
        continue;
      }
      const last = await this.lastRecord("narrate", scene.id);
      // What the narrator says last before it and next after it, across the film between them, so the voice goes on from where it was (#555).
      const context = { previous: order.slice(0, index).findLast((o) => o.text !== "")?.text ?? null, next: order.slice(index + 1).find((o) => o.text !== "")?.text ?? null };
      // A take bought before the pass stopped is registered from what was kept, never bought again.
      const kept = await this.keptTake(fp.fingerprint);
      if (kept) {
        goPast(index);
        fix = await this.fixVoice(fix);
        takes.set(scene.id, await this.registerTake(scene, fp, inputs, kept, context));
        pending.delete(scene.id);
        this.report("narrate", scene.id, "ran", "a take bought before the pass stopped, registered without buying it again", at);
        continue;
      }
      // A request tried once more is never sent again, whatever came of it, until what it sends changes (#366).
      if (record?.status === "failed" && record.outputs.retried === "true") {
        goPast(index);
        this.report("narrate", scene.id, "skipped", "tried once more before, so it is not sent again", at);
        const why = `${retriedOutcome(record.outputs)}. The same request is not sent again: change ${requestChanges(engineName, voice.model)}, then press Resume`;
        return waitForTake("narration_take_failed", why, `${why}. The video is silent until then`, { sceneId: scene.id });
      }
      // A take charged and not delivered is not bought again until what it depends on changes, or the person
      // presses "Try once more" for this very request, which sends it once more and never again (#366).
      const chargedFailure = record?.status === "failed" && record.outputs.possiblyCharged !== "true" && Number(record.outputs.charged ?? "0") > 0;
      const retrying = chargedFailure && granted[scene.id] === fp.fingerprint;
      if (chargedFailure && !retrying) {
        goPast(index);
        this.report("narrate", scene.id, "skipped", `failed before (${record!.outputs.code ?? "unknown"}) after it was charged`, at);
        const expected = expectedCharacters(text, direction, engineName, voice.model);
        const why = `this scene's narration failed (${record!.outputs.code ?? "unknown"}) after the narration engine charged ${record!.outputs.charged} characters for it, so the same request is not sent again unless you ask: it would be charged again, even when only the download broke. Change ${requestChanges(engineName, voice.model)}, then press Resume, or ${TRY_ONCE_MORE} (about ${expected} characters, charged again)`;
        return waitForTake("narration_take_failed", why, `${why}. The video is silent until then`, { sceneId: scene.id, retryCharacters: expected });
      }
      // Buying stops once the takes made certainly pass the format.
      if (lengthFinding(this.doc, takes, pending, this.run)?.severity === "material") {
        stoppedBuying = true;
        break;
      }
      // Before the first take this pass would buy, the person is told when the video is expected to miss its length (#402);
      // checked before anything is spent, a "Try once more" press included.
      // A run that watches its draft does not wait for this until it is done (#584): its real length is heard before anything is bought, and a look at it can shorten it.
      if (!lengthChecked && (!this.run.watches || this.run.draft?.done)) {
        lengthChecked = true;
        const warning = await this.expectedOffTarget(speaking, waits, takes, engineName, voice, ok);
        if (warning) {
          this.report("narrate", scene.id, "skipped", "the video is expected to miss its length, so nothing is bought until you decide", at);
          // What is narrated already stays in the video (#451): only the scenes this pass would have narrated wait.
          await this.keepPlacedTakes([], speaking, waits, engineName, voice, ok, fix, true);
          this.findings.push(this.narration.size > 0 ? { ...warning, message: `${warning.message}. Until then ${this.quietScenes(speaking, waits)}` } : warning);
          return;
        }
      }
      if (!installation[engineName].configured || !this.deps.narration) {
        const why = engineName === "elevenlabs" ? "add ELEVENLABS_API_KEY to .env.local, restart CreatorBrio and press Resume" : `${installation.local.reason ?? `set ${LOCAL_ENGINE_ENV}`}; then press Resume`;
        const what = `This voice uses ${engineName === "elevenlabs" ? "ElevenLabs" : "a local engine"}, which is not set up`;
        return waitForTake("narration_engine_not_set_up", `${what}: ${why}`, `${what}, so the video is silent: ${why}`);
      }
      if (!engine) {
        const ready = await this.narrationEngine(engineName);
        if ("silent" in ready) return waitForTake(ready.silent.code, ready.silent.message, `${ready.silent.message}, so the video is silent`);
        engine = ready.engine;
      }
      const expected = expectedCharacters(text, direction, engineName, voice.model);
      // An edit made since this pass read the video may have changed these words, so they are read again before they are paid for (#566).
      if (await this.editedSince()) throw new Retry();
      // Saving adopts the caps on disk, which the person may have changed.
      await this.save();
      const left = remainingNarrationCharacters(this.run.budget);
      // The cap bounds what an engine may charge, so a take from one that charges nothing (the local engine) is never held to it (#349).
      if (NARRATION_ENGINE_CHARGES[engineName] && expected > left) {
        this.report("narrate", scene.id, "skipped", "the narration cap would be passed", at);
        throw new Stop("budget_exhausted", `narrating scene ${index + 1} takes about ${expected} characters, more than the ${left} left of the narration budget; raise it to continue`);
      }
      fix = await this.fixVoice(fix);
      goPast(index);
      if (retrying) {
        // Marked tried once more, and the press used up, before it is sent, so no second press, restart or later pass sends it again,
        // whatever comes of it; `retryOutcome` stays "unknown" until the engine answers, so a crash before the send reads as not known.
        await this.deps.ledger.writeStep({ ...record!, outputs: { ...record!.outputs, retried: "true", retryOutcome: "unknown" }, at: this.deps.now() });
        this.spentRetries.set(scene.id, fp.fingerprint);
        await this.save();
        this.deps.log("narration_retry_sent", { productionId: this.productionId, sceneId: scene.id });
      }
      const bought = await this.buyTake(engine, { scene, index, text, direction, voice, engineName, expected, context, at, fp, retried: retrying });
      takes.set(scene.id, await this.registerTake(scene, fp, inputs, bought, context));
      pending.delete(scene.id);
      this.report("narrate", scene.id, "ran", retrying ? "tried once more, as you asked" : last ? `changed: ${changedInputs(last.inputs, fp.inputs).join(", ") || "take"}` : "not narrated yet", at);
    }
    if (!stoppedBuying) goPast(scenes.length - 1);
    // A length accepted for a change that bought nothing is not kept for another.
    if (!lengthChecked && this.grantedBefore) {
      this.spentLengthGrant = this.grantedBefore;
      delete this.run.lengthGranted;
      await this.save();
    }
    // Nothing is placed that cannot export.
    const length = lengthFinding(this.doc, takes, pending, this.run);
    if (length?.severity === "material") return this.silent(length.code, length.message, started);
    const waiting = open.filter((c) => speaking.some((o) => o.scene.scriptLineIds.some((id) => c.lines.has(id))));
    if (waiting.length > 0) return this.waitForEditorial(waiting, takes, waits, fix, started);
    if (length) this.findings.push(length);
    for (const [sceneId, take] of takes) this.narration.set(sceneId, take);
    if (takes.size === 0) return;
    // The voice is fixed whenever takes are placed, so an undo past the fix is followed by the fix again.
    await this.fixVoice(fix);
    await this.placeNarrationMedia(scenes.filter((s) => takes.has(s.id)));
    // A held scene with no take of its own stays silent while the rest speaks.
    for (const { scene, text } of order) {
      const held = heldBy(this.doc, scene);
      if (text === "" || !held || this.placedTake(scene.id) !== null) continue;
      this.findings.push({ code: "held_scene_not_narrated", severity: "material", sceneId: scene.id, message: `this scene was ${held}, so automatic production does not narrate it and it stays silent while the rest of the video speaks; narrate it yourself, or undo what made it yours` });
    }
  }

  /**
   * The warning to give before the first take of a pass is bought, or null to
   * buy it (#402). The video's expected length counts the takes there are as
   * they are (those this pass has and those recorded for later scenes) and
   * every other scene to narrate by its words at the voice's rate, with the
   * tail. Outside the brief's target, the run records what it warned of, the
   * expected length and the target, and the person decides; once they press
   * Resume after seeing the warning, that miss is accepted: another warning
   * needs another target, a miss the other way, or one longer by more than a
   * tolerance than was accepted and than the video already has (`stillAccepted`, #451). Inside the target, a warning not
   * accepted is cleared. With no target there is nothing to miss.
   */
  private async expectedOffTarget(
    speaking: ReadonlyArray<{ scene: Scene; text: string }>,
    waits: (scene: Scene) => boolean,
    takes: ReadonlyMap<string, SceneNarration>,
    engineName: NarrationEngineName,
    voice: VoiceSettings,
    ok: ReadonlySet<string>
  ): Promise<Finding | null> {
    const target = lengthsAllowed(this.doc, this.run);
    if (!target) return null;
    const rate = await this.voiceRate();
    const known = new Map(takes);
    const estimates = new Map<string, number>();
    for (const { scene, text } of speaking) {
      if (waits(scene) || known.has(scene.id)) continue;
      // A take recorded for this exact request is reused, so it counts as it is; reading it buys nothing.
      const { record } = await this.narrateStep(engineName, voice, scene, sectionDirection(voice, this.doc, scene, ok), text);
      const reused = record?.status === "succeeded" ? await this.recordedTake(record) : null;
      if (reused) known.set(scene.id, reused);
      else estimates.set(scene.id, expectedSceneMs(this.doc, scene, ok, rate.wpm));
    }
    const ms = expectedNarratedMs(this.doc, known, estimates);
    const bounds = { min: target.min, max: target.max };
    const onDisk = await this.deps.ledger.readRun();
    if (onDisk?.lengthGranted) {
      this.spentLengthGrant = onDisk.lengthGranted.id;
      delete this.run.lengthGranted;
    }
    // The person asked for this change and was told its length and what is spoken again (#556): that is the acceptance, for those words. Anything more is warned of as ever.
    if (onDisk?.lengthGranted && [...estimates.keys()].every((id) => onDisk.lengthGranted!.words?.[id] === narratedWords(this.doc, id))) {
      this.run.lengthWarning = { key: "", pass: this.run.passes + 1, accepted: true, expectedMs: Math.round(ms), target: bounds };
      this.lengthWarningWritten = true;
      await this.save();
      return null;
    }
    if (ms >= target.min && ms <= target.max) {
      // A warning the person accepted stands, so a later estimate back outside the target does not warn for the same scenes again.
      if (this.run.lengthWarning && !this.run.lengthWarning.accepted) {
        delete this.run.lengthWarning;
        this.lengthWarningWritten = true;
        await this.save();
      }
      return null;
    }
    const key = digest({ scenes: speaking.map((o) => [o.scene.id, o.text]), target: [target.min, target.max] });
    const standing = onDisk?.lengthWarning;
    // Accepted for these very words and target; for a miss no longer than the one shown, with a tolerance; or for one no longer than the video already has.
    if (standing?.accepted && (standing.key === key || (standing.target && standing.expectedMs !== undefined && (stillAccepted({ expectedMs: standing.expectedMs, target: standing.target }, ms, bounds) || !takenFurther(standing.target, scenesMs(this.doc), ms, bounds))))) return null;
    // Named by this pass, whose report shows it; Resume accepts it only once that report is the latest.
    this.run.lengthWarning = { key, pass: this.run.passes + 1, accepted: false, expectedMs: Math.round(ms), target: bounds };
    this.lengthWarningWritten = true;
    await this.save();
    this.deps.log("narration_length_warned", { productionId: this.productionId, expectedMs: Math.round(ms), targetMinMs: target.min, targetMaxMs: target.max, wpm: rate.wpm, rateTakes: rate.takes });
    return expectedLengthFinding(ms, this.doc, this.run, rate);
  }

  /** Chapters with an editorial finding open about their lines are silent (#346); the others keep the takes already placed, and none is placed anew until all are clear. */
  private async waitForEditorial(waiting: Array<{ title: string }>, takes: ReadonlyMap<string, SceneNarration>, waits: (scene: Scene) => boolean, fix: { voice: VoiceSettings; dropped: number } | null, started: number): Promise<void> {
    const names = waiting.map((c) => `"${excerpt(c.title)}"`).join(", ");
    const one = waiting.length === 1;
    this.narration.clear();
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      const take = takes.get(scene.id);
      if (take && !waits(scene) && this.placedTake(scene.id) === take.mediaId) this.narration.set(scene.id, take);
    }
    if (this.narration.size > 0) await this.fixVoice(fix);
    const kept = this.narration.size > 0 ? "; the chapters already narrated keep their narration, and new narration is kept for then" : "; the other chapters' narration is kept for then";
    this.findings.push({ code: "narration_waits_for_editorial", severity: "info", message: `${names} still ${one ? "has" : "have"} an editorial finding open, so ${one ? "it is" : "they are"} not narrated and ${one ? "its" : "their"} scenes stay silent until ${one ? "it is" : "they are"} settled${kept}` });
    this.report("narrate", this.productionId, "skipped", "narration_waits_for_editorial", started);
  }

  /**
   * While a scene's title or lines cannot be shown, nothing is bought or
   * placed, and every other scene whose current take is already placed keeps
   * it, as `waitForEditorial` does, so fixing the text lays out only that
   * scene and no other is laid out silent and narrated again (#366).
   */
  private async waitForText(unfit: Scene[], speaking: ReadonlyArray<{ scene: Scene; text: string }>, waits: (scene: Scene) => boolean, engineName: NarrationEngineName, voice: VoiceSettings, ok: ReadonlySet<string>, fix: { voice: VoiceSettings; dropped: number } | null, started: number): Promise<void> {
    await this.keepPlacedTakes(unfit, speaking, waits, engineName, voice, ok, fix);
    const scenes = this.doc.storyboard?.scenes ?? [];
    const names = unfit.map((scene) => `scene ${scenes.indexOf(scene) + 1}`).join(", ");
    const kept = this.narration.size > 0 ? "nothing new is narrated until that is fixed; the scenes already narrated keep their narration, and the takes already bought are kept" : "the video is silent until that is fixed; the takes already bought are kept";
    this.findings.push({ code: "narration_waits_for_text", severity: "info", message: `${names} ${unfit.length === 1 ? "has" : "have"} a title or lines that cannot be shown, so ${kept}` });
    this.report("narrate", this.productionId, "skipped", "narration_waits_for_text", started);
  }

  /**
   * Keeps, for this pass, the current take of each speaking scene not excluded or waiting whose take is already placed; buys
   * nothing. With `bought`, a video that keeps some gets those paid for and not placed yet too (#566), as far as it still
   * fits the format: a voice that ran out after the first of two scenes leaves only the second without narration.
   */
  private async keepPlacedTakes(excluded: readonly Scene[], speaking: ReadonlyArray<{ scene: Scene; text: string }>, waits: (scene: Scene) => boolean, engineName: NarrationEngineName, voice: VoiceSettings, ok: ReadonlySet<string>, fix: { voice: VoiceSettings; dropped: number } | null, bought = false): Promise<void> {
    this.narration.clear();
    const unplaced: Array<[Scene, SceneNarration]> = [];
    const none = new Set<string>();
    for (const { scene, text } of speaking) {
      if (waits(scene) || excluded.includes(scene)) continue;
      const { record } = await this.narrateStep(engineName, voice, scene, sectionDirection(voice, this.doc, scene, ok), text);
      const take = record?.status === "succeeded" ? await this.recordedTake(record) : null;
      if (!take) none.add(scene.id);
      else if (this.placedTake(scene.id) === take.mediaId) this.narration.set(scene.id, take);
      else unplaced.push([scene, take]);
    }
    if (this.narration.size === 0) return;
    const all = new Map([...this.narration, ...unplaced.map(([scene, take]) => [scene.id, take] as const)]);
    const adds = bought && unplaced.length > 0 && lengthFinding(this.doc, all, none, this.run)?.severity !== "material";
    if (adds) for (const [scene, take] of unplaced) this.narration.set(scene.id, take);
    await this.fixVoice(fix);
    if (adds) await this.placeNarrationMedia(unplaced.map(([scene]) => scene));
  }

  /** The take on a scene's own narration clip, by media id, or null when it has none. */
  private placedTake(sceneId: string): string | null {
    const clip = ownedClips(this.doc, sceneId).find((o) => o.trackId === STUDIO_TRACKS.narration)?.clip;
    return clip?.kind === "audio" ? clip.source.mediaId : null;
  }

  /**
   * The take a held scene still plays, by its narrate record, so an unchanged held scene is never reported as changed; null
   * when there is none. A take kept when a line of its scene went is one sound with two records (#556): it is the one the
   * scene was last `made` with, else the latest.
   */
  private async heldTake(scene: Scene, made: (take: SceneNarration) => boolean): Promise<{ take: SceneNarration; fingerprint: string; standsIn: boolean } | null> {
    const mediaId = this.placedTake(scene.id);
    if (!mediaId) return null;
    const records = (await this.deps.ledger.listSteps()).filter((r) => r.kind === "narrate" && r.unit === scene.id && r.status === "succeeded" && r.outputs.mediaId === mediaId);
    const takes: Array<{ take: SceneNarration; fingerprint: string; standsIn: boolean }> = [];
    for (const record of records.sort((a, b) => b.at.localeCompare(a.at))) {
      const durationUs = Number(record.outputs.durationUs);
      if (!Number.isSafeInteger(durationUs) || durationUs <= 0) continue;
      // With its pauses and the silence after it, as realization placed it (#554); without its words when they cannot be read, which only a scene with neither is compared by.
      // Said by the voice a draft was made with (#584), unless the video was given that very voice since.
      const standsIn = (record.proposal as { standIn?: unknown } | null)?.standIn !== undefined && record.inputs.voiceId !== digest(this.doc.voice?.voiceId ?? null);
      takes.push({ take: (await this.recordedTake(record)) ?? { mediaId, durationUs, words: [], ...this.tailOf(scene.id, record.inputs) }, fingerprint: record.fingerprint, standsIn });
    }
    return takes.find(({ take }) => made(take)) ?? takes[0] ?? null;
  }

  /** The engine for this pass, once: reachable and with a plan that allows the production's use, or why the video is made silent. */
  private async narrationEngine(name: NarrationEngineName): Promise<{ engine: NarrationEngine } | { silent: { code: string; message: string } }> {
    try {
      const engine = this.deps.narration!.engine(name);
      await engine.preflight(this.doc.usageIntent, this.deps.signal);
      return { engine };
    } catch (error) {
      if (!(error instanceof NarrationError)) throw error;
      if (error.failure === "cancelled" || this.deps.signal.aborted) throw new Stop("stopped", null);
      if (error.failure === "transient") throw new Stop("failed", `${error.message}; Resume tries again`);
      return { silent: { code: `narration_${error.code}`, message: error.message } };
    }
  }

  /**
   * Whether what is rendered now is for looking at (#603): the small, quick draft. The video itself is made once every look
   * is done, from what the last one left.
   */
  private rendersDraft(): boolean {
    return this.craft && this.run.watches === true && this.deps.watchDraft !== undefined && !this.run.draft?.done;
  }

  /** How long the first reading of a look at the video may take, for as many pictures as it is shown in (#603). */
  private lookLimits(): LookLimits | undefined {
    if (!this.craft) return undefined;
    const end = Math.max(0, ...this.doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => c.start + c.duration)));
    return lookLimits(picturesShown(end / this.doc.format.fps));
  }

  /** Whether the draft of a run that watches it is still being worked on (#584). */
  private drafting(): boolean {
    return this.run.watches === true && this.deps.watchDraft !== undefined && !this.run.draft?.closed && !this.run.draft?.done;
  }

  /** Whether another voice speaks the draft in place of the video's own. */
  private standsIn(): boolean {
    return this.drafting() && !!this.run.draft?.voice;
  }

  /**
   * The voice a draft is spoken with (#584) when the video's own is paid for:
   * one of the local engine's, as fast as the video's own, so what is watched
   * is as long as what is bought. Chosen once, and null when there is none:
   * then the video's own voice speaks from the start.
   */
  private async draftVoice(engine: NarrationEngineName, own: VoiceSettings): Promise<VoiceSettings | null> {
    if (!this.drafting() || !NARRATION_ENGINE_CHARGES[engine]) return null;
    if (this.run.draft?.voice === undefined) {
      const { narration } = this.deps;
      const voiceId = narration?.installation.local.configured ? ((await narration.draftVoice?.().catch(() => null)) ?? null) : null;
      const ready = voiceId !== null && "engine" in (await this.narrationEngine("local"));
      const model = DEFAULT_NARRATION_MODELS.local;
      const pace = ready ? (await this.voiceRate()).wpm / (await measuredRate(this.deps.service.storeRoot, { engine: "local", voiceId, model })).wpm : 1;
      const rate = Math.round(Math.min(1.2, Math.max(0.85, pace)) * 100) / 100;
      const { pronunciations } = own.defaultDirection;
      this.run.draft = { looks: 0, ...this.run.draft, voice: ready ? { voiceId, engine: "local", ...(model ? { model } : {}), defaultDirection: { rate, ...(pronunciations ? { pronunciations } : {}) }, lexiconId: null } : null };
      await this.save();
    }
    return this.run.draft?.voice ?? null;
  }

  /**
   * Watches the finished draft and has it improved (#584), the way a creator
   * would ask the assistant to, then goes round again: at most DRAFT_LOOKS
   * looks at the draft, and one at the finished video, which changes only
   * what would lose a viewer and costs no narration. What a run made by the rules of #603 has watched is a small draft
   * (`rendersDraft`), so the video itself is always made by the pass after its last look.
   */
  private async watchDraft(): Promise<void> {
    const video = this.finished;
    if (!this.run.watches || !this.deps.watchDraft || !video) return;
    const draft = this.run.draft ?? { looks: 0 };
    if (draft.done) {
      if (!draft.open || (draft.open.video !== null && draft.open.video !== video.sha256)) return;
      if (draft.open.video === null) {
        this.run.draft = { ...draft, open: { ...draft.open, video: video.sha256 } };
        await this.save();
      }
      return this.tellOpen(draft.open);
    }
    const started = Date.now();
    const final = draft.closed === true;
    const unit = this.productionId;
    /** The file is not the video any more: what comes of the edit is made first, and looked at then. */
    const outdated = () => {
      this.run.renderDue = true;
      this.report("watch-draft", unit, "skipped", "the video was edited after it was made", started);
    };
    const watched = this.doc;
    if (this.deps.superseded?.() || (await this.differsFrom(watched))) return outdated();
    const fp = fingerprint({ kind: "watch-draft", unit, inputs: { look: DRAFT_LOOK, video: video.sha256, final: String(final) } });
    const end = async (next: Partial<NonNullable<RunRecord["draft"]>>) => {
      // What a draft was told of is told with the video made from it.
      const open = this.craft && next.open ? { open: { ...next.open, video: null } } : {};
      this.run.draft = { ...draft, ...next, ...open };
      await this.save();
    };
    /** Goes round again when the looks are done and what was watched was only a draft of the video. */
    const makeIt = () => {
      if (this.craft && this.run.draft?.done) throw new Again();
    };
    /** Ends the looks without this one, and says why with the video. */
    const endUnwatched = async (why: string) => {
      const open = { video: video.sha256, told: [], unwatched: `The finished video was not watched${final ? " once more" : ""}: ${why}. Ask the assistant for a review when you like` };
      await end(final || !draft.voice ? { closed: true, done: true, open } : { closed: true });
      if (final && !this.craft) this.tellOpen(open);
    };
    const limits = this.lookLimits();
    const capUsd = WATCH_CAP_USD;
    // Its draft is no video anyone is shown (#603), so a video whose looks cost too much is made without them, never left there.
    if ((final || this.craft) && !this.affords(capUsd)) {
      await endUnwatched("too little of this video's budget is left");
      this.report("watch-draft", unit, "skipped", "too little budget is left", started);
      if (!final) throw new Again();
      return makeIt();
    }
    if ((await this.attemptsMade(fp.fingerprint, "watcher")) >= MAX_ATTEMPTS) {
      await endUnwatched("it could not be, after several tries");
      this.report("watch-draft", unit, "failed", "could not be watched after several tries", started);
      if (!final) throw new Again();
      return makeIt();
    }
    const engine = this.doc.voice?.engine ?? defaultEngine(this.deps.narration?.installation ?? NO_ENGINES);
    // Paid for is what the video's own voice has said, also where it is not placed yet.
    const paid = !draft.voice && !!engine && NARRATION_ENGINE_CHARGES[engine] && (await this.deps.ledger.listSteps()).some((s) => s.kind === "narrate" && s.status === "succeeded" && s.inputs.engine === digest(engine));
    const keep = new Set((await Promise.all((await this.editorialState()).views.map((v) => this.broughtBack(v)))).flatMap((ids) => [...ids]));
    const attempt = await this.reserve({ fingerprint: fp.fingerprint, role: "watcher", model: ASSISTANT_MODEL, effort: "high", capUsd, exhausted: "the draft could not be watched" });
    const review = await this.deps.watchDraft({ file: video.path, revision: this.doc.revision, free: !final && !paid, standIn: !final && !!draft.voice, seriousOnly: final, keep, ...(limits ? { limits, corrections: await this.correctionsMade() } : {}), commit: (change) => this.commitImprovements(change) }, this.deps.signal);
    // A look that stored nothing never met what was edited or undone while it was made, and the video as it is now was not watched.
    const missed = !final && !review.failed && !review.stopped && review.changed.length === 0 && !this.lookRefused && (await this.differsFrom(watched));
    // One that was stopped or held, or that Claude or the video could not be there for, is no try.
    const uncounted = this.deps.signal.aborted || this.lookHeld !== null || review.uncounted !== undefined || missed;
    await this.settle(attempt, { status: uncounted ? "cancelled" : review.failed ? "failed" : "succeeded", costUsd: review.costUsd, model: ASSISTANT_MODEL });
    this.checkAbort();
    if (this.lookHeld) throw this.lookHeld;
    if (review.uncounted === "outdated") return outdated();
    if (missed) {
      // An undo pauses the run here, as at any other time; an edit is made, and watched, by the next pass.
      await this.reload();
      outdated();
      throw new Again();
    }
    // What the edit before it asked for is finished: what follows a look is not undone with that edit.
    delete this.run.editOpen;
    if (review.stopped) {
      // The creator stopped the look, not the video.
      await end(final || !draft.voice ? { closed: true, done: true } : { closed: true });
      this.report("watch-draft", unit, "skipped", "you stopped it", started);
      if (!final) throw new Again();
      return makeIt();
    }
    if (review.failed) {
      const why = review.failed.replace(/[.\s]+$/, "");
      this.report("watch-draft", unit, "failed", review.failed, started);
      if (!final) throw new Stop("failed", `the finished draft could not be watched: ${why}. Resume tries again`);
      await endUnwatched(why);
      return makeIt();
    }
    const changed = review.changed.length > 0;
    const looks = draft.looks + 1;
    const closed = final || !changed || looks >= DRAFT_LOOKS;
    const done = final || (closed && !changed && !draft.voice);
    await end({ looks, ...(closed ? { closed: true } : {}), ...(done ? { done: true, open: { video: changed ? null : video.sha256, told: review.open }, ...(this.craft && changed && this.lookChange ? { last: { ...this.lookChange, renderId: video.renderId } } : {}) } : {}) });
    this.report("watch-draft", unit, "ran", changed ? `${review.changed.length} ${review.changed.length === 1 ? "change" : "changes"} made` : this.lookRefused ? "what it would change could not be stored" : "nothing to change", started);
    // A draft is a finished video only for the pass after it, which checks and advances it as one.
    if (changed || !final || this.craft) throw new Again();
    this.tellOpen({ told: review.open });
  }

  /**
   * Has the finished cut directed once (#615), before it is rendered for anyone to look at: one reading of the whole of it
   * decides where a transition, an effect, a graphic, a silence or nothing serves the viewer. What it decides is stored as
   * automatic production's own, each decision with its reason in the conversation, and is laid out by the pass after it;
   * a look at the draft then judges it like everything else. It never holds a video up: one that could not be directed is
   * made as it is cut.
   */
  private async direct(): Promise<void> {
    if (!this.deps.watchDraft || this.sceneIds().length === 0) return;
    const started = Date.now();
    const unit = this.productionId;
    // An edit is waiting: the cut it leaves is the one to direct.
    if (this.deps.superseded?.() || (await this.differsFrom(this.doc))) return this.report("direct", unit, "skipped", "the video was edited meanwhile", started);
    const over = async (directed: NonNullable<RunRecord["directed"]>, outcome: "ran" | "skipped" | "failed", why: string) => {
      this.run.directed = directed;
      await this.save();
      this.report("direct", unit, outcome, why, started);
    };
    if (!this.affords(DIRECT_CAP_USD)) return over({ changed: 0, failed: "too little of this video's budget is left" }, "skipped", "too little budget is left");
    const fp = fingerprint({ kind: "direct", unit, inputs: { cut: String(this.doc.revision) } });
    if ((await this.attemptsMade(fp.fingerprint, "director")) >= MAX_ATTEMPTS) return over({ changed: 0, failed: "it could not be done, after several tries" }, "failed", "could not be directed after several tries");
    const attempt = await this.reserve({ fingerprint: fp.fingerprint, role: "director", model: ASSISTANT_MODEL, effort: "high", capUsd: DIRECT_CAP_USD, exhausted: "the cut could not be directed" });
    const keep = new Set((await Promise.all((await this.editorialState()).views.map((v) => this.broughtBack(v)))).flatMap((ids) => [...ids]));
    this.lookRefused = false;
    const review = await this.deps.watchDraft({ file: null, revision: this.doc.revision, free: false, seriousOnly: false, keep, commit: (change) => this.commitImprovements(change) }, this.deps.signal);
    const uncounted = this.deps.signal.aborted || this.lookHeld !== null || review.uncounted !== undefined;
    await this.settle(attempt, { status: uncounted ? "cancelled" : review.failed ? "failed" : "succeeded", costUsd: review.costUsd, model: ASSISTANT_MODEL });
    this.checkAbort();
    if (this.lookHeld) throw this.lookHeld;
    // What a look at the draft did last is told from its own change.
    this.lookChange = null;
    // A refused change is this direction's alone, never taken for the look at the draft that may follow in this pass.
    const unstored = this.lookRefused;
    this.lookRefused = false;
    // The next pass directs what the edit left.
    if (review.uncounted === "outdated") return this.report("direct", unit, "skipped", "the video was edited meanwhile", started);
    if (review.stopped) return over({ changed: 0 }, "skipped", "you stopped it");
    if (review.failed) return over({ changed: 0, failed: review.failed.replace(/[.\s]+$/, "") }, "failed", review.failed);
    if (unstored) return over({ changed: 0, failed: "what was chosen could not be stored" }, "failed", "what was chosen could not be stored");
    await over({ changed: review.changed.length }, "ran", review.changed.length > 0 ? `${review.changed.length} ${review.changed.length === 1 ? "change" : "changes"} made` : "the cut stands as it is");
    // Its scenes are laid out, and the graphics it asked for chosen, before anything is rendered.
    if (review.changed.length > 0) throw new Again();
  }

  private tellOpen({ told, unwatched }: { told: readonly string[]; unwatched?: string }): void {
    for (const message of told) this.findings.push({ code: "watched_open", severity: "info", message });
    if (unwatched) this.findings.push({ code: "draft_not_watched", severity: "info", message: unwatched });
  }

  /**
   * Stores what a look at the draft changes, as automatic production's own and a step of its own to undo; the pass then starts again from it. A scene it
   * has laid out may be changed only by a change that names it and changes nothing else (`checkProtectedScenes`), so those
   * scenes are planned again first, by name. One the person marked is not among them, and the engine refuses it.
   */
  private async commitImprovements(change: Parameters<DraftLook["commit"]>[0]): Promise<"applied" | "conflict" | "refused"> {
    try {
      await this.reload();
      if (this.doc.revision !== change.baseRevision) return "conflict";
      // Seen here with every shot still in its place: the clips a change lays anew are taken out first, and a cut beside them would not be found then (#626).
      if (change.ops.some((op) => op.op === "setPictureEdits" && picturesKept(this.doc, this.doc, op.edits, "system").length > 0)) {
        this.lookRefused = true;
        return "refused";
      }
      const again = (this.doc.storyboard?.scenes ?? []).filter((s) => s.status === "realized" && change.scenes.includes(s.id));
      const reopened = { id: `${change.id}-scenes`, ops: again.map((s): ProductionOp => ({ op: "editScene", sceneId: s.id, patch: { title: s.title } })), scope: { sceneIds: again.map((s) => s.id) } };
      const { taken, planned } = clipsTakenFirst(this.doc, change.ops);
      await this.commit(change.summary, [...(again.length > 0 ? [reopened] : []), ...(taken.length > 0 ? [{ id: `${change.id}-clips`, ops: taken, scope: { sceneIds: taken.flatMap((op) => (op.op === "setSceneRealization" ? [op.sceneId] : [])) } }] : []), { id: change.id, ops: planned }], null, true);
      this.lookChange = { changeSetId: change.id, scenes: change.scenes };
      return "applied";
    } catch (error) {
      if (error instanceof Retry) return "conflict";
      if (!(error instanceof Stop)) throw error;
      if (error.state !== "failed") this.lookHeld = error;
      else this.lookRefused = true;
      return "refused";
    }
  }

  /** Fixes the voice, its engine and model named, into the production (#348), dropping and reporting pronunciations the entry rule refuses; null once done. */
  private async fixVoice(fix: { voice: VoiceSettings; dropped: number } | null): Promise<null> {
    if (!fix) return null;
    await this.commit("Fix the narration voice", [{ id: `cs-voice-${digest(fix.voice).slice(0, 16)}`, ops: [{ op: "setVoice", voice: fix.voice }] }]);
    if (fix.dropped > 0) {
      this.findings.push({ code: "narration_pronunciations_dropped", severity: "info", message: `${fix.dropped} of the voice's pronunciations ${fix.dropped === 1 ? "was" : "were"} left out: ${fix.dropped === 1 ? "its word is" : "their words are"} not one word without punctuation at either end, or ${fix.dropped === 1 ? "its" : "their"} pronunciation has characters narration refuses, so ${fix.dropped === 1 ? "it" : "they"} could never apply` });
    }
    return null;
  }

  /** Reserves a take's expected characters under its fingerprint. */
  private reserveNarration(fp: string, characters: number): void {
    this.run.budget.narrationCharacters += characters;
    this.run.budget.narrationReservations = { ...this.run.budget.narrationReservations, [fp]: characters };
  }

  /**
   * Settles a take's reservation to what it charged, or, when whether it was
   * charged is not known, to the possibly charged characters (#366); false,
   * changing nothing, when it is already settled, so settling again is safe.
   */
  private settleNarration(fp: string, charged: number, uncertain = false): boolean {
    const reservations = { ...this.run.budget.narrationReservations };
    const reserved = reservations[fp];
    if (reserved === undefined) return false;
    if (uncertain) {
      this.run.budget.narrationCharacters -= reserved;
      this.run.budget.narrationUncertainCharacters = (this.run.budget.narrationUncertainCharacters ?? 0) + charged;
    } else this.run.budget.narrationCharacters += charged - reserved;
    delete reservations[fp];
    if (Object.keys(reservations).length > 0) this.run.budget.narrationReservations = reservations;
    else delete this.run.budget.narrationReservations;
    return true;
  }

  /** Settles what a stopped pass reserved: from the take kept, or else at all that was reserved. */
  private async settleReservations(): Promise<void> {
    const open = Object.keys(this.run.budget.narrationReservations ?? {});
    if (open.length === 0) return;
    let unknown = 0;
    for (const fp of open) {
      const kept = await this.keptTake(fp);
      const reserved = this.run.budget.narrationReservations![fp];
      if (!kept) unknown += reserved;
      this.settleNarration(fp, kept ? kept.provenance.characters : reserved, !kept);
    }
    await this.save();
    if (unknown > 0) this.findings.push({ code: "narration_outcome_unknown", severity: "info", message: `The server stopped while narration was being made, so whether it was charged is not known: the ${unknown} characters reserved for it are counted as possibly charged, against the narration budget` });
  }

  /** Keeps a take as soon as it is paid for, audio then record, so a pass stopped before registering it never pays again. */
  private async keepTake(fp: string, take: NarrationTake): Promise<KeptTake> {
    const mediaId = createHash("sha256").update(take.wav).digest("hex");
    await writeNarration(this.deps.service.generatedDir, this.productionId, fp, take.wav);
    const kept: KeptTake = { mediaId, provenance: { ...take.provenance, notApplied: [...take.provenance.notApplied] }, transcript: takeTranscript(mediaId, take) };
    await this.deps.ledger.writeTake(fp, kept);
    return kept;
  }

  /** A take kept for this fingerprint whose audio is still there and still matches, or null. */
  private async keptTake(fp: string): Promise<KeptTake | null> {
    const kept = await this.deps.ledger.readTake(fp);
    if (!kept) return null;
    const audio = await readFile(narrationFile(this.deps.service.generatedDir, this.productionId, fp)).catch(() => null);
    return audio && createHash("sha256").update(audio).digest("hex") === kept.mediaId ? kept : null;
  }

  /** Registers a kept take as generated media, with its words beside the production, and records its step, which a later pass reuses it from. */
  private async registerTake(scene: Scene, fp: ReturnType<typeof fingerprint>, inputs: Record<string, unknown>, kept: KeptTake, context: { previous: string | null; next: string | null }): Promise<SceneNarration> {
    await this.deps.service.writeTranscript(this.productionId, kept.transcript);
    const { record: media } = await this.deps.service.registerGenerated(narrationFile(this.deps.service.generatedDir, this.productionId, fp.fingerprint), { ...NARRATION_GENERATOR, model: kept.provenance.model, inputSha256: digest(inputs) });
    const transcript = await this.deps.service.readTranscript(this.productionId, media.mediaId);
    if (media.mediaId !== kept.mediaId || !transcript) throw new Stop("failed", "a narration take changed on disk before it was registered; Resume narrates it again");
    if (media.facts.durationUs === undefined || media.facts.durationUs <= 0) throw new Stop("failed", "the narration engine's audio has no duration");
    // The neighbours sent for continuity are recorded with the take, as digests, and never fingerprinted; so is that it only stands in for the video's own voice, and at what speed (#584).
    const sentWith = { previous: context.previous === null ? null : digest(context.previous), next: context.next === null ? null : digest(context.next) };
    await this.deps.ledger.writeStep(this.record("narrate", scene.id, fp, { outputs: { mediaId: media.mediaId, durationUs: String(media.facts.durationUs) }, proposal: { provenance: kept.provenance, context: sentWith, ...(this.standsIn() ? { standIn: { speed: (inputs.direction as { speed?: number }).speed ?? 1 } } : {}) }, model: `${kept.provenance.engine}:${kept.provenance.model}` }));
    return this.asPlanned(scene.id, { mediaId: media.mediaId, durationUs: media.facts.durationUs, words: wordsOf(transcript), ...this.tailOf(scene.id, fp.inputs) });
  }

  /**
   * A scene's narrate step for what its engine would be sent now: its inputs,
   * fingerprint and record. An Eleven v4 take bought before #510 or #601 that is still
   * there is the scene's take (`earlierNarrateInputs`), so it is not bought again.
   */
  private async narrateStep(engineName: NarrationEngineName, voice: VoiceSettings, scene: Scene, direction: SectionDirection, text: string): Promise<{ inputs: Record<string, unknown>; fp: ReturnType<typeof fingerprint>; record: StepRecord | null }> {
    const step = async (inputs: Record<string, unknown>) => {
      const fp = fingerprint({ kind: "narrate", unit: scene.id, inputs });
      return { inputs, fp, record: await this.deps.ledger.readStep(fp.fingerprint) };
    };
    const now = await step(narrateInputs(engineName, voice, direction, text));
    if (now.record?.status === "succeeded") return now;
    const earlier = earlierNarrateInputs(engineName, voice, direction, text);
    const before = earlier && (await step(earlier));
    if (before?.record?.status === "succeeded" && (await this.recordedTake(before.record))) return before;
    if (now.record) return now;
    // One that was charged and brought nothing, or was tried once more, is not sent again for its cues having new words either (#366).
    if (before?.record?.status === "failed" && (before.record.outputs.retried === "true" || Number(before.record.outputs.charged ?? "0") > 0)) return before;
    const shorter = await this.shortenedTake(engineName, voice, scene, now.fp);
    return shorter ? { ...now, record: shorter } : now;
  }

  /**
   * The take of this scene that says every line it still has, when lines were only removed from it (#556): recorded for
   * what the scene says now, with the words that are still its lines, so it is played without the others and nothing is
   * narrated again. Null when no take in the history is one, or the voice would be sent anything else differently.
   */
  private async shortenedTake(engineName: NarrationEngineName, voice: VoiceSettings, scene: Scene, fp: ReturnType<typeof fingerprint>): Promise<StepRecord | null> {
    const lines = spokenLines(this.doc, scene, this.narratableIds());
    const apart = (d: SectionDirection) => digest({ rate: d.rate, energy: d.energy, pitchShift: d.pitchShift });
    const wanted = apart(sectionDirection(voice, this.doc, scene, this.narratableIds()));
    for (const { doc, scene: was } of earlierScenes(this.state.history, scene.id)) {
      const ok = narratableClaimIds(doc);
      const spans = spansKept(lines, spokenLines(doc, was, ok));
      const direction = spans && sectionDirection(voice, doc, was, ok);
      if (!spans || !direction || apart(direction) !== wanted || was.audio.voiceDirection?.tone !== scene.audio.voiceDirection?.tone) continue;
      const text = narrationText(doc, was, ok);
      for (const inputs of [narrateInputs(engineName, voice, direction, text), earlierNarrateInputs(engineName, voice, direction, text)]) {
        const record = inputs && (await this.deps.ledger.readStep(fingerprint({ kind: "narrate", unit: scene.id, inputs }).fingerprint));
        // A take shortened before is made of a longer one still in the history, whose own words the spans name.
        const longer = record && record.status === "succeeded" && !record.outputs.words ? await this.recordedTake(record) : null;
        // Cut where it is not silent, a scrap of the removed line would be heard, or a word beside it lost: narrated again instead (#600); a video started before that is cut as it was.
        if (!record || !longer || (this.craft && !cutsCleanly(longer, await this.quietOf(longer.mediaId), spans))) continue;
        const kept = this.record("narrate", scene.id, fp, { outputs: { mediaId: record.outputs.mediaId, durationUs: record.outputs.durationUs, words: spansText(spans) }, ...(record.proposal !== undefined ? { proposal: record.proposal } : {}), model: record.model });
        await this.deps.ledger.writeStep(kept);
        return kept;
      }
    }
    return null;
  }

  /** The silence a take keeps after it when it was made by the adapter whose joins are decided by what follows (#510); nothing for any other, which keeps the pause it was laid out with. */
  private tailOf(sceneId: string, inputs: Readonly<Record<string, string>> | undefined): { tailMs?: number } {
    return inputs?.engineVersion === digest(ELEVENLABS_DIALOGUE_VERSION) ? { tailMs: joinTailMs(this.doc, sceneId) } : {};
  }

  /** A recorded take, when its words are still beside the production; else null, and it is narrated again. */
  private async recordedTake(record: StepRecord): Promise<SceneNarration | null> {
    const mediaId = record.outputs.mediaId;
    const durationUs = Number(record.outputs.durationUs);
    if (!mediaId || !Number.isSafeInteger(durationUs) || durationUs <= 0) return null;
    const transcript = await this.deps.service.readTranscript(this.productionId, mediaId).catch(() => null);
    if (!transcript) return null;
    const words = wordsOf(transcript);
    const spans = spansFrom(record.outputs.words, words.length);
    if (record.outputs.words && !spans) return null;
    return this.asPlanned(record.unit, { mediaId, durationUs, words, ...this.tailOf(record.unit, record.inputs) }, spans);
  }

  /**
   * A take with the silences its scene's plan asks for (#554): cut in its own quiet between two lines, and the scene's
   * last one, or the hold a video ends with, as its tail. The same take, so nothing is narrated again.
   */
  private async asPlanned(sceneId: string, take: SceneNarration, spans: readonly WordSpan[] | null = null): Promise<SceneNarration> {
    const scenes = this.doc.storyboard?.scenes ?? [];
    const scene = scenes.find((s) => s.id === sceneId);
    if (!scene) return take;
    const lines = spokenLines(this.doc, scene, this.narratableIds());
    const pauses = pausesOf(scene, lines.map((l) => l.id));
    const ending = scenes.at(-1) === scene ? directionOf(this.doc)?.ending : null;
    const asked = pauses.get(lines.length - 1) ?? (ending ? holdOf(ending) : undefined);
    pauses.delete(lines.length - 1);
    const pieces = spans ? takePieces(take, [], pauses, await this.quietOf(take.mediaId), spans, this.craft) : pauses.size > 0 ? takePieces(take, lines.map((l) => l.text), pauses, await this.quietOf(take.mediaId), undefined, this.craft) : null;
    // As the whole silence heard, however much of it this voice leaves by itself (#600).
    const heard = this.craft ? withHeardEnd(take, pieces, await this.quietOf(take.mediaId), asked ?? JOIN_HEARD_MS[joinOf(this.doc, sceneId)], ["runsOn", "chapter"].includes(joinOf(this.doc, sceneId))) : null;
    if (heard) return { ...take, ...(spans && pieces ? { words: spans.flatMap(([a, b]) => take.words.slice(a, b)), shortened: true as const } : {}), ...heard };
    const tailMs = asked ?? take.tailMs;
    if (spans && pieces) return { ...take, words: spans.flatMap(([a, b]) => take.words.slice(a, b)), shortened: true, ...(tailMs !== undefined ? { tailMs } : {}), pieces };
    return { ...take, ...(tailMs !== undefined ? { tailMs } : {}), ...(pieces ? { pieces } : {}) };
  }

  /** The quiet stretches of a take's audio, read once a pass; none when it cannot be read, and it is then played without its pauses. */
  private async quietOf(mediaId: string): Promise<readonly Quiet[]> {
    let quiet = this.quiet.get(mediaId);
    if (!quiet) {
      const wav = await this.deps.service.narrationAudio(mediaId);
      quiet = wav ? quietIn(wav) : [];
      this.quiet.set(mediaId, quiet);
    }
    return quiet;
  }

  /**
   * Calls the engine for one take, reserved first and settled to what it
   * charged, or all it reserved when that is unknown; an engine that charges
   * nothing (the local engine) reserves nothing, so it is never possibly
   * charged (#349). A failure is recorded, logged and never retried by the
   * pass; one that charged is not bought again until its inputs change.
   */
  private async buyTake(engine: NarrationEngine, t: { scene: Scene; index: number; text: string; direction: SectionDirection; voice: VoiceSettings; engineName: NarrationEngineName; expected: number; context: { previous: string | null; next: string | null }; at: number; fp: ReturnType<typeof fingerprint>; retried?: boolean }): Promise<KeptTake> {
    this.reserveNarration(t.fp.fingerprint, NARRATION_ENGINE_CHARGES[t.engineName] ? t.expected : 0);
    await this.save();
    let take: NarrationTake;
    try {
      take = await engine.narrate({ text: t.text, voiceId: t.voice.voiceId, ...(t.voice.model ? { model: t.voice.model } : {}), direction: t.direction, usage: this.doc.usageIntent, previousText: t.context.previous, nextText: t.context.next, signal: this.deps.signal });
    } catch (error) {
      if (!(error instanceof NarrationError)) {
        if (this.deps.signal.aborted) throw new Stop("stopped", null);
        throw error;
      }
      // A draft is not held up by the voice that stands in for the video's own; a Stop says nothing of that voice.
      if (this.standsIn() && error.failure !== "cancelled" && !this.deps.signal.aborted) {
        this.settleNarration(t.fp.fingerprint, 0);
        this.run.draft = { ...this.run.draft!, voice: null };
        await this.save();
        this.deps.log("draft_voice_failed", { productionId: this.productionId, code: error.code });
        throw new Retry();
      }
      const charged = error.possiblyCharged ? Math.max(t.expected, error.charactersCharged) : error.charactersCharged;
      this.settleNarration(t.fp.fingerprint, charged, error.possiblyCharged);
      await this.save();
      this.deps.log("narration_failed", { productionId: this.productionId, sceneId: t.scene.id, code: error.code, failure: error.failure, charactersCharged: error.charactersCharged, possiblyCharged: error.possiblyCharged, requestId: error.requestId });
      // Kept against the fingerprint for diagnosis, and so a take that charged is not bought again until its inputs change; written before a stop is honoured, so a stop never loses it.
      // A request tried once more stays marked so, with what came of it, and is never sent again (#366).
      await this.deps.ledger.writeStep(this.record("narrate", t.scene.id, t.fp, { status: "failed", failure: error.message, outputs: { code: error.code, failure: error.failure, charged: String(charged), ...(error.possiblyCharged ? { possiblyCharged: "true" } : {}), ...(error.requestId ? { requestId: error.requestId } : {}), ...(t.retried ? { retried: "true" } : {}) } }));
      const spent = error.possiblyCharged
        ? `; it may have been charged, so the ${charged} characters it was expected to cost are counted as possibly charged against the narration budget`
        : charged > 0
          ? `; the narration engine charged ${charged} characters for it, counted against the narration budget`
          : "";
      const retryable = charged > 0 && !error.possiblyCharged && !t.retried;
      const charges = t.retried
        ? `; it was tried once more, so it is not sent again until you change ${requestChanges(t.engineName, t.voice.model)}`
        : retryable
          ? `; it is not sent again until you change ${requestChanges(t.engineName, t.voice.model)}, or ${TRY_ONCE_MORE} (about ${t.expected} characters, charged again)`
          : "";
      if (error.failure === "cancelled" || this.deps.signal.aborted) throw new Stop("stopped", charged > 0 ? `you stopped the run while scene ${t.index + 1} was being narrated${spent}${charges}` : null);
      this.report("narrate", t.scene.id, "failed", `${error.code}${charged > 0 ? `, ${charged} characters ${error.possiblyCharged ? "possibly " : ""}charged` : ""}`, t.at);
      const next = charges || (error.failure === "transient" ? "; Resume tries again" : "");
      const why = `could not be narrated: ${error.message}${spent}${next}`;
      // The Studio names the scene before a finding about it, so the finding does not; the run's reason does.
      this.findings.push({ code: "narration_take_failed", severity: "material", sceneId: t.scene.id, message: `this scene ${why}`, ...(retryable ? { retryCharacters: t.expected } : {}) });
      throw new Stop("failed", `scene ${t.index + 1} ${why}`);
    }
    // Kept before it is settled: a crash in between keeps the take paid for, and the next pass settles it from what was kept.
    const kept = await this.keepTake(t.fp.fingerprint, take);
    this.settleNarration(t.fp.fingerprint, take.provenance.characters);
    await this.save();
    return kept;
  }

  /** Adds the narration track and each take's media the production does not hold yet (after an undo, from the registry). */
  private async placeNarrationMedia(scenes: Scene[]): Promise<void> {
    if (this.narration.size === 0) return;
    const ops: ProductionOp[] = [];
    if (!this.doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.narration)) {
      ops.push({ op: "addTrack", track: { id: STUDIO_TRACKS.narration, kind: "audio", role: "voice", muted: false, clips: [] }, index: this.doc.timeline.tracks.length });
    }
    const present = new Set(this.doc.media.map((m) => m.mediaId));
    for (const scene of scenes) {
      const take = this.narration.get(scene.id);
      if (!take || present.has(take.mediaId)) continue;
      present.add(take.mediaId);
      ops.push({ op: "addMedia", media: { mediaId: take.mediaId, role: "narration", label: narrationLabel(take.words.map((w) => w.text).join(" ")) } });
    }
    if (ops.length > 0) await this.commit("Narration", [{ id: `cs-narration-${digest(ops).slice(0, 16)}`, ops }]);
  }

  /** Adds the track the video's closing fade is on (#554), above every other, once a direction asks for one. */
  private async placeFadeTrack(): Promise<void> {
    if (!directionOf(this.doc)?.ending?.fadeMs || this.doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.fade)) return;
    await this.commit("Closing fade", [{ id: `cs-fade-track-${digest(this.doc.timeline.tracks.map((t) => t.id)).slice(0, 16)}`, ops: [{ op: "addTrack", track: { id: STUDIO_TRACKS.fade, kind: "graphics", hidden: false, clips: [] }, index: this.doc.timeline.tracks.length }] }]);
  }

  /** The music a new plan has (#559): what the video already has, or what the brand keeps for its videos. */
  private plannedMusic(): VideoMusic | undefined {
    const before = this.doc.storyboard?.structure;
    if (before) return before.music && { ...before.music, scenes: null };
    const kept = this.doc.brief.playbook?.music;
    return kept && { mediaId: kept.mediaId, level: kept.level, scenes: null };
  }

  /** Fits the plan's music to the scenes as they now stand (#559). A piece that is gone leaves a video without music, and says so. */
  private async placeMusic(): Promise<void> {
    const music = this.doc.storyboard?.structure?.music;
    const started = Date.now();
    if (music && musicByHand(this.doc)) {
      this.findings.push({ code: "music_by_hand", severity: "info", message: "The music on the timeline was placed or changed by hand, so it stays as it is when the video's length changes" });
      return;
    }
    const piece = music ? await this.deps.service.musicPiece(music.mediaId) : null;
    if (music && !piece) this.findings.push({ code: "music_missing", severity: "info", message: "The video's music is not in the media library any more, or is too short, so the video has none; import the file again or choose another" });
    if (piece && musicStretches(this.doc).length === 0) this.findings.push({ code: "music_nowhere", severity: "info", message: "The video's music plays nowhere: it plays only under the narrator, and leaves wherever the film speaks or plays by itself, and no such passage is long enough" });
    // From the takes in the video, which a pass that stops before it narrates has not read.
    const takes = this.doc.timeline.tracks.filter((t) => t.id === STUDIO_TRACKS.narration).flatMap((t) => t.clips.flatMap((c) => (c.kind === "audio" ? [c.source.mediaId] : [])));
    const ops = musicOps(this.doc, piece, piece ? await this.musicStandsBy(takes) : null);
    if (ops.length === 0) return;
    if (piece && !this.doc.media.some((m) => m.mediaId === piece.mediaId)) ops.unshift({ op: "addMedia", media: { mediaId: piece.mediaId, role: "music", label: mediaLabel(piece.name) } });
    await this.commit("Music", [{ id: `cs-music-${digest([this.doc.revision, ops]).slice(0, 16)}`, ops }]);
    this.report("layout", this.productionId, "ran", piece ? "fitted the music" : "took the music away", started);
  }

  /** The loudness the video's music is laid under: the narrator's, as it is played (#600). */
  private async musicStandsBy(takes: readonly string[]): Promise<number | null> {
    if (!this.craft || takes.length === 0) return this.voiceLoudness(takes);
    const { lufs, downDb } = await this.voiceLevel();
    return lufs - downDb;
  }

  /** How loud the narrator is, in LUFS, from the first few of some takes; null when none can be measured. */
  private async voiceLoudness(takes: readonly string[]): Promise<number | null> {
    const heard = (await Promise.all([...new Set(takes)].slice(0, 3).map((id) => this.deps.service.loudness(id)))).filter((l): l is number => l !== null);
    return heard.length > 0 ? heard.reduce((a, b) => a + b, 0) / heard.length : null;
  }

  /** Transcribes each placed take and compares it with its words, respelled or as written, the closer counting (#348); a check that cannot run here is never passed. */
  private async checkNarration(): Promise<void> {
    if (this.narration.size === 0) return;
    const started = Date.now();
    const transcriber = this.deps.narration?.transcriber;
    const ready = transcriber ? await transcriber.ready() : ({ ok: false, reason: "no narration check is set up" } as const);
    const notRun = (sceneId: string, reason: string, at: number) => this.report("check-narration", sceneId, "skipped", `not run: ${reason}`, at);
    if (!ready.ok) {
      for (const sceneId of this.narration.keys()) notRun(sceneId, ready.reason, started);
      this.findings.push({ code: "narration_not_checked", severity: "info", message: `The narration was not checked against the script: ${ready.reason}` });
      return;
    }
    if (this.standsIn()) {
      for (const sceneId of this.narration.keys()) notRun(sceneId, "a stand-in voice speaks the draft", started);
      return;
    }
    const ok = this.narratableIds();
    const voice = this.doc.voice;
    let failed = 0;
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      const take = this.narration.get(scene.id);
      if (!take) continue;
      const at = Date.now();
      // A take that lost some of its lines was checked with all of them (#556), and what was found then still holds.
      if (take.shortened) {
        const checked = (await this.deps.ledger.listSteps()).filter((s) => s.kind === "check-narration" && s.unit === scene.id && s.status === "succeeded" && s.inputs.mediaId === digest(take.mediaId)).reduce<StepRecord | null>((last, s) => (last === null || s.at > last.at ? s : last), null);
        if (checked) this.findings.push(...checked.findings);
        this.report("check-narration", scene.id, checked ? "reused" : "skipped", checked ? "checked before a line was removed" : "not run: it was not checked before a line was removed", at);
        continue;
      }
      const text = narrationText(this.doc, scene, ok);
      const sent = voice ? textSent(text, sectionDirection(voice, this.doc, scene, ok)) : text;
      const fp = fingerprint({ kind: "check-narration", unit: scene.id, inputs: { check: NARRATION_CHECK, transcriber: ready.identity, mediaId: take.mediaId, text, sent, threshold: MAX_WORD_DIFFERENCE } });
      const record = await this.deps.ledger.readStep(fp.fingerprint);
      if (record?.status === "succeeded") {
        this.findings.push(...record.findings);
        this.report("check-narration", scene.id, "reused", "evidence still valid", at);
        continue;
      }
      this.checkAbort();
      const file = await this.deps.service.mediaFile(take.mediaId);
      let heard: string;
      try {
        if (!file) throw new Error("the take is missing from the media registry");
        heard = await transcriber!.transcribe(file, this.deps.signal);
      } catch {
        this.checkAbort();
        failed += 1;
        notRun(scene.id, "whisper.cpp could not transcribe the take", at);
        continue;
      }
      const difference = Math.min(wordDifference(text, heard), wordDifference(sent, heard));
      const findings: Finding[] = difference > MAX_WORD_DIFFERENCE ? [{ code: "narration_mismatch", severity: "material", sceneId: scene.id, message: `the narration may not say what this scene's lines say: ${Math.round(difference * 100)}% of its words differ from what was heard; edit the scene's lines or its pronunciations to narrate it again` }] : [];
      await this.deps.ledger.writeStep(this.record("check-narration", scene.id, fp, { findings, outputs: { difference: difference.toFixed(3) } }));
      this.findings.push(...findings);
      this.report("check-narration", scene.id, "ran", `${Math.round(difference * 100)}% of words differ`, at);
    }
    if (failed > 0) this.findings.push({ code: "narration_not_checked", severity: "info", message: `${failed} narration take${failed === 1 ? " was" : "s were"} not checked against the script: whisper.cpp could not transcribe ${failed === 1 ? "it" : "them"}` });
  }

  // -- outline -------------------------------------------------------------------

  private async outline(): Promise<void> {
    const started = Date.now();
    const fp = fingerprint({
      kind: "outline",
      unit: this.productionId,
      // Which model makes the outline is recorded on the step, not fingerprinted:
      // a routing change never makes a kept outline look out of date.
      inputs: { instruction: this.doc.brief.objective?.value ?? "", format: this.doc.format, brand: this.deps.brand.name, prompt: OUTLINE_PROMPT_VERSION },
    });
    if (this.doc.script || this.doc.storyboard) {
      const last = await this.lastRecord("outline", this.productionId);
      if (last && last.fingerprint !== fp.fingerprint) {
        this.findings.push({ code: "instruction_changed", severity: "info", message: "the instruction changed after the outline was made; the outline is kept as it is" });
      }
      this.report("outline", this.productionId, "reused", last?.fingerprint === fp.fingerprint ? "unchanged" : "an outline is present; it is never regenerated", started);
      return;
    }
    if (!this.doc.brief.objective?.value) throw new Stop("failed", "the production has no instruction to start from");
    let record = await this.deps.ledger.readStep(fp.fingerprint);
    let cost: number | null = null;
    let model: string | null = null;
    let why = "no outline yet";
    // A proposal bought earlier for these exact inputs is used again: after a
    // crash before its commit, or after an undo or restore to before the outline.
    const reusable = (record?.status === "committing" || record?.status === "succeeded") && record.proposal !== undefined;
    if (!reusable) {
      const bought = await this.callModel({
        role: "director.outline",
        fingerprint: fp.fingerprint,
        step: { kind: "outline", unit: this.productionId, started },
        what: "the outline",
        exhausted: `the outline was attempted ${MAX_ATTEMPTS} times without being kept; change the instruction to try again`,
        systemPrompt: OUTLINE_SYSTEM_PROMPT,
        schema: OUTLINE_SCHEMA,
        input: outlineInput(this.doc, this.deps.brand.name),
      });
      cost = bought.costUsd;
      model = bought.model;
      const parsed = parseOutline(bought.output);
      if (!parsed.ok) {
        this.report("outline", this.productionId, "failed", parsed.message, started, cost, model);
        throw new Stop("failed", `the outline was not usable: ${parsed.message}; Resume tries again`);
      }
      // The proposal and its cost are durable before anything is committed, so a crash after this point
      // never buys it twice; one before it buys again, within MAX_ATTEMPTS.
      record = this.record("outline", this.productionId, fp, { status: "committing", proposal: parsed.proposal, changeSetId: `cs-outline-${fp.fingerprint.slice(0, 16)}`, costUsd: cost, model });
      await this.deps.ledger.writeStep(record);
    } else {
      why = record!.status === "succeeded" ? "the outline made earlier for this instruction; no new model call" : "committing the outline proposed before the server stopped; no new model call";
    }
    const proposal = parseOutline(record!.proposal);
    if (!proposal.ok) throw new Stop("failed", "the stored outline proposal is not valid");
    await this.commit("Outline from the instruction", [{ id: record!.changeSetId!, ops: outlineOps(proposal.proposal) }]);
    await this.deps.ledger.writeStep({ ...record!, status: "succeeded", outputs: { scenes: digest(this.sceneIds()) }, at: this.deps.now() });
    this.report("outline", this.productionId, "ran", why, started, cost, model);
    await this.advanceStage("storyboard", [fp.fingerprint]);
  }

  // -- background ----------------------------------------------------------------

  private async background(): Promise<void> {
    const started = Date.now();
    const input = backgroundInput(this.doc, this.graphicsOnly && this.deps.brand.look ? groundOf(this.deps.brand.look) : this.deps.brand.colors);
    const fp = fingerprint({ kind: "background", unit: this.productionId, inputs: { generator: BACKGROUND_GENERATOR, background: input } });
    const current = backgroundMediaId(this.doc);
    const record = await this.deps.ledger.readStep(fp.fingerprint);
    if (current && record?.status === "succeeded" && record.outputs.mediaId === current) {
      this.report("background", this.productionId, "reused", "unchanged", started);
      return;
    }
    if (current) {
      const ours = (await this.deps.ledger.listSteps()).some((r) => r.kind === "background" && r.status === "succeeded" && r.outputs.mediaId === current);
      if (!ours) {
        this.report("background", this.productionId, "skipped", "the background was chosen by a person; it is kept", started);
        return;
      }
    }
    this.checkAbort();
    const written = await writeBackground(this.deps.service.generatedDir, input);
    const { record: media } = await this.deps.service.registerGenerated(written.file, { ...BACKGROUND_GENERATOR, model: null, inputSha256: written.inputSha256 });
    const present = this.doc.media.find((m) => m.mediaId === media.mediaId);
    // The background the service would make is here under a name the person gave it, with none named
    // the background: their choice of name is kept, never renamed back.
    if (present && !current && present.label !== EARLIER_BACKGROUND_LABEL) {
      await this.deps.ledger.writeStep(this.record("background", this.productionId, fp, { outputs: { mediaId: media.mediaId } }));
      this.report("background", this.productionId, "skipped", "the person renamed the background; it is kept as they named it", started);
      return;
    }
    const ops: ProductionOp[] = [];
    if (current && current !== media.mediaId) ops.push({ op: "relabelMedia", mediaId: current, label: EARLIER_BACKGROUND_LABEL });
    // Colours set back to earlier ones make an earlier background again: it is named the background once more.
    if (current !== media.mediaId) ops.push(present ? { op: "relabelMedia", mediaId: media.mediaId, label: BACKGROUND_LABEL } : { op: "addMedia", media: { mediaId: media.mediaId, role: "image", label: BACKGROUND_LABEL } });
    const last = await this.lastRecord("background", this.productionId);
    if (ops.length > 0) await this.commit("Brand background", [{ id: `cs-bg-${fp.fingerprint.slice(0, 16)}-${digest([current]).slice(0, 8)}`, ops }]);
    await this.deps.ledger.writeStep(this.record("background", this.productionId, fp, { outputs: { mediaId: media.mediaId } }));
    if (ops.length === 0) this.report("background", this.productionId, "reused", "already as it would be made; recorded", started);
    else this.report("background", this.productionId, "ran", current ? `changed: ${changedInputs(last?.inputs, fp.inputs).join(", ") || "background"}` : "no background yet", started);
  }

  // -- footage under narration -----------------------------------------------------

  /** Where in the source collection's film the quotes of an observation are said, one range for each that still resolves; `said` leaves out what was only seen. */
  private evidenceIn(library: SourceLibrary, collectionId: string, said = false): (claimId: string) => SourceRange[] {
    const claims = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    const sources = new Map((this.doc.research?.sources ?? []).map((s) => [s.id, s]));
    const chunks = chunksByBlob(library, collectionId);
    return (claimId) =>
      (claims.get(claimId)?.evidence ?? []).flatMap((e) => {
        const source = sources.get(e.sourceId);
        const seen = source && isSeenSource(source) ? this.seen?.notes.of(e.quote, source.title) : null;
        if (seen) return said ? [] : seenRange(seen);
        return (source && isTranscriptSource(source) && evidenceSpan(library, chunks, collectionId, source.blob, e.quote)?.range) || [];
      });
  }

  /**
   * The film a dialogue scene plays: its quoted words, snapped to whole sentences and shot cuts; null when they do not
   * resolve into one video. `moved` when a line's words are not where its anchor names them (#544): they are never
   * replaced by the words there now, nor left out of the scene.
   */
  private dialogueRange(scene: Scene, library: SourceLibrary, collectionId: string): SourceRange | "moved" | null {
    const said = this.quotedRange(scene, library, collectionId);
    if (!said || said === "moved") return said;
    return this.cuts.get(scene.id)?.source ?? quotedFilm(library, said, roomOf(this.doc, scene));
  }

  /** From the first word a dialogue scene quotes to the last, as `dialogueRange` answers for it. */
  private quotedRange(scene: Scene, library: SourceLibrary, collectionId: string): SourceRange | "moved" | null {
    const lines = new Map(this.scriptLines().map((l) => [l.id, l]));
    const quoted = scene.scriptLineIds.flatMap((id) => {
      const line = lines.get(id);
      if (!line?.spoken) return [];
      // Other words for the same sound are a caption put right (#603), and the words stand where they stood.
      const heard = this.craft && line.author?.by === "system" ? library.spanOf(line.spoken) : null;
      if (heard && heard.text !== line.text && captionFits(heard.text, line.text)) return [{ mediaId: line.spoken.mediaId, span: heard }];
      return [{ mediaId: line.spoken.mediaId, span: quotedSpan(library, line, () => line.claimIds.flatMap(this.evidenceIn(library, collectionId, true))) }];
    });
    if (quoted.some((q) => !q.span && library.analysis(q.mediaId))) return "moved";
    const spans = quoted.flatMap((q) => (q.span ? [q.span.range] : []));
    if (spans.length === 0 || spans.some((r) => r.mediaId !== spans[0].mediaId)) return null;
    return { mediaId: spans[0].mediaId, inUs: Math.min(...spans.map((r) => r.inUs)), outUs: Math.max(...spans.map((r) => r.outUs)) };
  }

  /** What is said in film a scene plays with its own sound, when this video captions it (#554): a dialogue scene's quoted words, or everything said in a moment of film; and of a run told by the rules of #600 everything said in both, unless a person worded a quoted line otherwise. */
  private captionedWords(scene: Scene, source: SourceRange, library: SourceLibrary): { words?: TakeWord[]; whole?: true; printed?: true } {
    const analysis = library.analysis(source.mediaId);
    if (!directionOf(this.doc)?.dialogueCaptions || !analysis) return {};
    // Its credits or a caption of its own are low in the picture, where ours would be printed over them (#602).
    const film = this.craft ? this.seen?.watched.find((u) => u.mediaId === source.mediaId) : undefined;
    const printed = film && printedDuring(film.moments, source) ? { printed: true as const } : {};
    const lines = new Map(this.scriptLines().map((l) => [l.id, l]));
    const quoted = scene.scriptLineIds.flatMap((id) => {
      const anchor = lines.get(id)?.spoken;
      const span = anchor ? library.spanOf(anchor) : null;
      const shown = lines.get(id)?.text ?? "";
      return span ? [{ ...span.range, asSaid: span.text === shown, said: span.text, shown }] : [];
    });
    // A clip begins and ends in the quiet beside what it quotes, which a word's own time may lie a little out of: heard whole, it is shown whole.
    const inClip = (w: TakeWord): TakeWord => (w.startUs < source.inUs && w.endUs > source.inUs ? { ...w, startUs: source.inUs } : w);
    const turned = (words: ReturnType<typeof wordsSaid>) => (this.craft ? withTurns(words, analysis, film).map(inClip) : words);
    if (this.craft && quoted.length > 0 && !momentOf(scene) && quoted.every((q) => q.asSaid || captionFits(q.said, q.shown))) {
      // Everything said in the clip, as it is said; a caption put right (#603) takes the place of the words it corrects.
      const words = quoted.reduce((all, q) => {
        if (q.asSaid) return all;
        const heard = wordsSaid(analysis, [q]);
        const at = all.findIndex((w) => w.startUs === heard[0]?.startUs);
        return at === -1 ? all : [...all.slice(0, at), ...shownWords(heard, q.shown), ...all.slice(at + heard.length)];
      }, wordsHeard(analysis, source, quoted));
      return { words: turned(words), whole: true, ...printed };
    }
    return { words: turned(wordsSaid(analysis, momentOf(scene) ? [source] : quoted)), ...printed };
  }

  /**
   * The picture the video ends on when its last scene is film (#554): whatever of the ending's hold the film does not
   * already give after its last word is given by holding its last picture. The fade lies at the end of the hold.
   */
  private endsOn(scene: Scene, source: SourceRange, library: SourceLibrary): { still?: { frameUs: number; ms: number } } {
    const ending = directionOf(this.doc)?.ending;
    if (!ending || this.doc.storyboard?.scenes.at(-1)?.id !== scene.id) return {};
    const analysis = library.analysis(source.mediaId);
    const kept = analysis ? afterWordsMs(analysis, source) : null;
    if (kept === null) return {};
    const ms = holdOf(ending) - kept;
    return ms > 0 ? { still: { frameUs: Math.max(source.inUs, source.outUs - framesToSourceSpanUs(1, this.doc.format.fps)), ms } } : {};
  }

  /** A narrator scene's length in frames, and when each line it narrates now, and each of its words, is said in it. */
  private saidLines(scene: Scene): { frames: number; lines: SaidLine[] } {
    const frames = framesFor(this.doc, sceneMs(scene, this.narration.get(scene.id) ?? null));
    const lines = spokenLines(this.doc, scene, this.narratableIds());
    const take = this.narration.get(scene.id);
    const words = take?.pieces ? wordsInPieces(take.words, take.pieces) : (take?.words ?? null);
    const texts = lines.map((l) => l.text);
    const times = lineTimes(texts, words, frames, this.doc.format.fps);
    const each = wordTimes(texts, words, frames, this.doc.format.fps);
    return { frames, lines: lines.map((l, i) => ({ lineId: l.id, text: l.text, ...times[i], words: each[i] })) };
  }

  /**
   * Makes a choice of footage that failed once more before anything is rendered or looked at (#603): a look at pictures
   * nobody chose judges what the next pass replaces. Once a pass, so a try is left for Resume when Claude is away.
   */
  private async chooseAgain(): Promise<void> {
    if (!this.rendersDraft() || !this.footageUnmade) return;
    this.findings.splice(0, this.findings.length, ...this.findings.filter((f) => f.code !== "footage_not_chosen" && f.code !== "footage_not_watched"));
    await this.enter("choose-footage", () => this.chooseFootage(true));
  }

  /**
   * Chooses the footage shown under narration for what each line means (#536), in a run made from footage the library has
   * watched: one call puts the lines into a librarian's words, the index proposes moments, and one editor's call that
   * reads the whole script chooses among them. The choice is kept for each scene and what its lines say, so a changed
   * line chooses again for its scene only, and videos watched later change nothing. A scene drawn from footage not
   * watched yet, or a choice that could not be made, leaves the scene as it is made without one: nothing here stops a run.
   * Tries are counted for the script as it stands, so a scene an answer left out is asked for again under the same limit.
   * A script too long for one answer is chosen for a stretch at a time (#586), each kept as it is bought and with its own
   * tries, so a call that fails loses nothing of the others.
   */
  private async chooseFootage(buy: boolean): Promise<void> {
    const source = this.run.source;
    const library = this.library;
    if (!source?.choosesFootage || !library || !this.seen) return;
    const { watched, index } = this.seen;
    for (const u of watched) this.watched.set(u.mediaId, { titles: titleRanges(u), asides: asideRanges(u), shots: u.shots, songs: songRanges(u.mediaId, u.moments) });
    const scenes = this.doc.storyboard?.scenes ?? [];
    const evidenceOf = this.evidenceIn(library, source.collectionId);
    const claimsOf = new Map(this.scriptLines().map((l) => [l.id, l.claimIds]));
    const evidence = (lineId: string) => (claimsOf.get(lineId) ?? []).flatMap(evidenceOf);
    const seen = new Set(watched.map((u) => u.mediaId));
    const wanted = new Map<string, ReturnType<typeof fingerprint>>();
    const stands = new Map<string, ReadonlyMap<string, LineFootage[]>>();
    const script: string[] = [];
    const spoken: Array<{ sceneId: string; lines: number }> = [];
    for (const scene of scenes) {
      const started = Date.now();
      if (hasQuotedLine(this.doc, scene)) continue;
      const { lines } = this.saidLines(scene);
      if (lines.length === 0) continue;
      const fp = this.choiceFingerprint(scene.id, lines.map((l) => ({ id: l.lineId, text: l.text })));
      // A scene the person holds is part of the script the tries are counted for, so holding one never starts them again.
      script.push(fp.fingerprint);
      spoken.push({ sceneId: scene.id, lines: lines.length });
      const kept = await this.deps.ledger.readStep(fp.fingerprint);
      if (kept?.status === "succeeded" && isLineFootage(kept.proposal)) {
        this.footageChoice.set(scene.id, kept.proposal);
        if (kept.outputs.unwatched) this.madeUnwatched.add(scene.id);
        this.report("choose-footage", scene.id, "reused", kept.outputs.unwatched ? "its footage had not been watched when it was made" : "unchanged", started);
        continue;
      }
      if (!buy || heldBy(this.doc, scene)) continue;
      const from = scene.scriptLineIds.flatMap(evidence);
      if (watched.length === 0 || (from.length > 0 && !from.some((r) => seen.has(r.mediaId)))) {
        this.madeUnwatched.add(scene.id);
        await this.deps.ledger.writeStep(this.record("choose-footage", scene.id, fp, { proposal: [], outputs: { unwatched: "true" } }));
        this.report("choose-footage", scene.id, "skipped", "the footage it is about has not been watched yet, so it shows what is near its evidence", started);
        continue;
      }
      // An edited scene keeps the footage of each line that is still about what it was (#556): only what is new is chosen for.
      const still = await this.footageStill(scene, lines);
      if (still && lines.every((l) => still.has(l.lineId))) {
        const proposal = lines.flatMap((l) => still.get(l.lineId) ?? []);
        await this.deps.ledger.writeStep(this.record("choose-footage", scene.id, fp, { proposal }));
        this.footageChoice.set(scene.id, proposal);
        this.report("choose-footage", scene.id, "reused", "its lines are still about the footage chosen for them", started);
        continue;
      }
      if (still) stands.set(scene.id, still);
      wanted.set(scene.id, fp);
    }
    this.footageRead = true;
    const unwatched = this.madeUnwatched.size;
    if (unwatched > 0) {
      this.findings.push({ code: "footage_not_watched", severity: "info", message: `${unwatched} ${unwatched === 1 ? "scene is" : "scenes are"} about footage the library had not watched yet when ${unwatched === 1 ? "it was" : "they were"} made, so the pictures under ${unwatched === 1 ? "its" : "their"} narration are those near what ${unwatched === 1 ? "it cites" : "they cite"}` });
    }
    if (wanted.size === 0) return;
    const stretches = footageCalls(spoken);
    const long = stretches.length > 1;
    let left: { why: string; advice: string; final: boolean; broke: boolean } | null = null;
    for (const [stretch, sceneIds] of stretches.entries()) {
      const part = sceneIds.filter((id) => wanted.has(id));
      if (part.length === 0) continue;
      const started = Date.now();
      const fromUsd = this.cost;
      const tries = fingerprint({ kind: "choose-footage", unit: this.productionId, inputs: { scenes: script, ...(long ? { stretch } : {}) } }).fingerprint;
      const words = new Map<string, Map<string, string>>();
      let why = "the answer gave none";
      let advice = "Resume tries again";
      let reported = true;
      let noneLeft = false;
      let overBudget = false;
      try {
        if ((await this.buyFootage({ wanted: new Map(part.map((id) => [id, wanted.get(id)!])), all: wanted, long, stands, words, tries, index, evidence, library, started, fromUsd })) === 0) continue;
      } catch (error) {
        if (!(error instanceof Stop) || (error.state !== "failed" && error.state !== "budget_exhausted")) throw error;
        overBudget = error.state === "budget_exhausted";
        noneLeft = error.reason === FOOTAGE_NONE_LEFT;
        why = (overBudget || noneLeft) && error.reason ? error.reason : "it could not be made";
        if (overBudget) advice = "raise the budget, then Resume tries again";
        // Any other failure was reported with its call.
        reported = !overBudget && !noneLeft && error.reason !== FOOTAGE_EXHAUSTED;
      }
      // The editor's tries, and the search's while its words are still missing: once either is used up, Resume cannot help.
      const usedUp = (await this.attemptsMade(tries, "footage.editor")) >= MAX_ATTEMPTS || (part.some((id) => !words.has(id)) && (await this.attemptsMade(tries, "footage.search")) >= MAX_ATTEMPTS);
      if (usedUp && !noneLeft) why = `it was tried ${MAX_ATTEMPTS} times without a usable answer`;
      // With nothing to choose from Resume cannot help either: more watched footage or another script can.
      const final = usedUp || noneLeft;
      if (!reported) this.report("choose-footage", this.productionId, "skipped", why, started, this.costSince(fromUsd) || null);
      // What Resume can still do something about is what the person is told of.
      if (!left || left.final || !final) left = { why, advice, final, broke: overBudget };
      if (overBudget) break;
    }
    this.footageUnmade = left !== null && !left.final && !left.broke;
    if (!left) return;
    const { why, advice, final } = left;
    const missed = [...wanted.keys()].filter((id) => !this.footageChoice.has(id)).length;
    const which = missed === 1 ? "one scene's narration were not chosen for what it says" : `the narration of ${missed} scenes were not chosen for what it says`;
    this.findings.push({
      code: "footage_not_chosen",
      severity: "info",
      message: `the pictures under ${which}, because ${why}: they are the footage near what ${missed === 1 ? "it cites" : "each scene cites"}${final ? "" : `; ${advice}`}`,
      ...(final ? {} : { resumable: true }),
    });
  }

  /** What a scene that is not being made again shows (#536): the film it lets speak, or its own clips, held frames as the moment they hold. */
  private shownBy(scene: Scene, library: SourceLibrary, collectionId: string): SourceRange[] {
    const moment = momentOf(scene);
    if (moment) return [this.cuts.get(scene.id)?.source ?? moment];
    if (hasQuotedLine(this.doc, scene)) {
      try {
        const range = this.dialogueRange(scene, library, collectionId);
        if (range !== "moved") return range ? [range] : []; // One whose words moved keeps the film it has (#544).
      } catch {
        return []; // Words the library cannot place show nothing: the scene waits for them.
      }
    }
    return ownedClips(this.doc, scene.id).flatMap(({ clip }) => (clip.kind === "video" ? [clip.source] : clip.kind === "still" && clip.frameUs !== undefined ? [{ mediaId: clip.mediaId, inUs: clip.frameUs, outUs: clip.frameUs + 1 }] : []));
  }

  /**
   * Buys the choice for `wanted` scenes and keeps it for each, and returns how many the answer left out. The words each
   * scene is searched with are kept as they are bought, and used again by a later pass that makes the choice (`words`,
   * by scene and line). Throws `Stop` when a call failed, its answer cannot be used, its tries (counted under `tries`)
   * are used up, there is no footage left to choose from (no call is made for that, and nothing kept), or the budget does
   * not cover every call still needed, which is checked before the first is made. In a script chosen for in several calls
   * (`long`, #586), `all` is every scene still to choose for when they began: this one is told what the others chose.
   */
  /** The footage chosen for a scene's lines before it was edited, by line id, for each line still about what it was; null when none was. */
  private async footageStill(scene: Scene, lines: ReadonlyArray<{ lineId: string; text: string }>): Promise<ReadonlyMap<string, LineFootage[]> | null> {
    for (const { doc, scene: was } of earlierScenes(this.state.history, scene.id)) {
      const said = spokenLines(doc, was, narratableClaimIds(doc));
      const kept = said.length > 0 ? await this.deps.ledger.readStep(this.choiceFingerprint(scene.id, said).fingerprint) : null;
      if (kept?.status !== "succeeded" || kept.outputs.unwatched || !isLineFootage(kept.proposal)) continue;
      const chosen = kept.proposal;
      const before = new Map(said.map((l) => [l.id, l.text]));
      const still = new Map(lines.flatMap(({ lineId, text }) => (before.has(lineId) && sameSubject(before.get(lineId)!, text) ? [[lineId, chosen.filter((l) => l.lineId === lineId)] as const] : [])));
      return still.size > 0 ? still : null;
    }
    return null;
  }

  private async buyFootage(args: { wanted: ReadonlyMap<string, ReturnType<typeof fingerprint>>; all: ReadonlyMap<string, unknown>; long: boolean; stands: ReadonlyMap<string, ReadonlyMap<string, LineFootage[]>>; words: Map<string, Map<string, string>>; tries: string; index: MomentIndex; evidence: (lineId: string) => SourceRange[]; library: SourceLibrary; started: number; fromUsd: number }): Promise<number> {
    const { wanted, all, long, stands, words, tries, index, evidence, library, started, fromUsd } = args;
    const { fps } = this.doc.format;
    const scenes = this.doc.storyboard?.scenes ?? [];
    const text = new Map(this.scriptLines().map((l) => [l.id, l.text]));
    // In a script chosen for in more than one call, what the others chose (#586).
    const chosenFor = (scene: Scene) => new Map(long ? (this.footageChoice.get(scene.id) ?? []).map((l) => [l.lineId, l.why]) : []);
    /** The whole script, with `find` the scenes a call is for. */
    const scriptFor = (find: { has(sceneId: string): boolean }) =>
      // A moment that plays by itself says nothing to choose for (#555); its film is among what is shown.
      scenes.filter((scene) => !momentOf(scene)).map((scene): FootageScene => {
        if (hasQuotedLine(this.doc, scene)) return { kind: "dialogue", sceneId: scene.id, title: scene.title, lines: scene.scriptLineIds.map((id) => ({ text: text.get(id) ?? "" })) };
        const shown = chosenFor(scene);
        return { kind: "narrator", sceneId: scene.id, title: scene.title, wanted: find.has(scene.id), lines: this.saidLines(scene).lines.map((l) => ({ id: l.lineId, text: l.text, seconds: (l.to - l.from) / fps, ...(shown.get(l.lineId) ? { shown: shown.get(l.lineId) } : {}) })) };
      });
    const instruction = this.doc.brief.objective?.value ?? "";
    // Where the writer holds no frames (#585), how much the creator likes them is for whoever chooses the footage.
    const stills = this.run.source?.treats ? stillsWish(this.doc.brief.playbook?.mix?.pictures?.stills) : "";
    const call = { fingerprint: tries, step: { kind: "choose-footage" as const, unit: this.productionId, started }, what: "the choice of footage", exhausted: FOOTAGE_EXHAUSTED, optional: { fromUsd } };
    const unusable = (paid: { model: string }) => {
      this.report("choose-footage", this.productionId, "skipped", "the answer named no line it was asked about, or was not in the requested shape", started, this.costSince(fromUsd), paid.model);
      return new Stop("failed", null);
    };

    // What the video shows already: the frames its scenes hold, what an earlier call chose, and all the film of the scenes that stand, chosen or not.
    const shown: SourceRange[] = scenes.flatMap((scene) => [
      ...(scene.visual.pictures ?? []).flatMap((p) => (p.kind === "hold" ? [{ mediaId: p.mediaId, inUs: p.frameUs, outUs: p.frameUs + 1 }] : [])),
      ...(all.has(scene.id) ? [] : this.shownBy(scene, library, this.run.source!.collectionId)),
      ...(heldBy(this.doc, scene) ? [] : picturesOf((this.footageChoice.get(scene.id) ?? []).flatMap((l) => l.moments))),
    ]);
    const titles = [...this.watched.values()].flatMap((w) => w.titles);
    const shotsOf = this.shotsIn(library, []);
    // A video whose drive is away can still be known by its notes, but none of its film can be laid out.
    const unfit = this.craft ? await this.unfitHere([...new Set(index.items.map((item) => item.mediaId))]) : null;
    const here = index.items.filter((item) => library.analysis(item.mediaId) && !unfit?.has(item.mediaId));
    const left = new Map(here.map((item) => [item, offeredPictures(item, shown, titles, shotsOf)] as const).filter(([, pictures]) => pictures.length > 0));
    if (left.size === 0) throw new Stop("failed", FOOTAGE_NONE_LEFT);

    const searches = new Map([...wanted].map(([sceneId, { fingerprint: choice }]) => [sceneId, fingerprint({ kind: "search-footage", unit: sceneId, inputs: { choice } })]));
    for (const [sceneId, fp] of searches) {
      const kept = await this.deps.ledger.readStep(fp.fingerprint);
      if (kept?.status === "succeeded" && isFootageWords(kept.proposal)) words.set(sceneId, new Map(kept.proposal));
    }
    const unsearched = [...searches].filter(([sceneId]) => !words.has(sceneId));
    const asked = scriptFor(wanted);
    const room = this.editorRoom(asked.reduce((sum, s) => sum + (s.kind === "narrator" && s.wanted ? s.lines.length : 0), 0));
    if (unsearched.length > 0) {
      // A search whose choice the budget cannot cover is not worth buying.
      this.covered(this.deps.runtime.route("footage.search").capUsd + room.capUsd);
      const asked = scriptFor(new Map(unsearched));
      const search = await this.callModel({ ...call, role: "footage.search", systemPrompt: FOOTAGE_SEARCH_SYSTEM_PROMPT, schema: FOOTAGE_SEARCH_SCHEMA, input: footageSearchInput(asked, instruction) });
      const found = parseFootageSearch(search.output, asked);
      if (!found) throw unusable(search);
      for (const [sceneId, fp] of unsearched) {
        const own = asked.flatMap((s) => (s.kind === "narrator" && s.sceneId === sceneId ? s.lines.map((l): [string, string] => [l.id, found.get(l.id) ?? l.text]) : []));
        await this.deps.ledger.writeStep(this.record("search-footage", sceneId, fp, { proposal: own, costUsd: search.costUsd / unsearched.length, model: search.model }));
        words.set(sceneId, new Map(own));
      }
    }

    const queries = scenes.flatMap((scene) => [...(words.get(scene.id) ?? [])]);
    const each = candidatesPerLine(queries.length);
    const cites = new Map(queries.map(([lineId]) => [lineId, aroundEvidence(left.keys(), evidence(lineId))]));
    // From all that may be shown, so moments on screen already never hide those that are left.
    const offered = queries.map(([lineId, query]) => inTurn(cites.get(lineId)!, index.search(query, index.items.length).filter((f) => left.has(f)).slice(0, each)));
    const candidates = editorCandidates(offered, left, shotsOf, roomForNotes(asked, `${instruction}${stills}`, this.craft), this.craft);
    if (candidates.length === 0) throw new Stop("failed", FOOTAGE_NONE_LEFT);
    this.covered(room.capUsd);
    const editor = await this.callModel({ ...call, ...room, role: "footage.editor", ...(this.craft ? { systemPrompt: WORD_EDITOR_SYSTEM_PROMPT, schema: WORD_EDITOR_SCHEMA } : { systemPrompt: FOOTAGE_EDITOR_SYSTEM_PROMPT, schema: FOOTAGE_EDITOR_SCHEMA }), input: footageEditorInput(asked, `${instruction}${stills}`, candidates, cites, shotsOf, this.craft) });
    const choice = parseFootageChoice(editor.output, asked, candidates);
    if (!choice) throw unusable(editor);
    for (const [sceneId, chosen] of choice) {
      const still = stands.get(sceneId);
      const lines = still ? [...[...still.values()].flat(), ...chosen.filter((l) => !still.has(l.lineId))] : chosen;
      await this.deps.ledger.writeStep(this.record("choose-footage", sceneId, wanted.get(sceneId)!, { proposal: lines, costUsd: editor.costUsd / choice.size, model: editor.model }));
      this.footageChoice.set(sceneId, lines);
    }
    const moments = [...choice.values()].flat().reduce((sum, l) => sum + l.moments.length, 0);
    const missed = wanted.size - choice.size;
    this.report("choose-footage", this.productionId, "ran", `${moments} ${moments === 1 ? "picture" : "pictures"} chosen for ${choice.size} ${choice.size === 1 ? "scene" : "scenes"} from ${candidates.length} moments read${missed > 0 ? `; ${missed} left out by the answer` : ""}`, started, this.costSince(fromUsd), editor.model);
    return missed;
  }

  /** The films whose pictures are not offered (#602): no episode among episodes, or far softer or narrower than the others. */
  private async unfitHere(mediaIds: readonly string[]): Promise<Set<string>> {
    const films = await Promise.all(mediaIds.map(async (mediaId) => ({ mediaId, name: await this.deps.service.originalName(mediaId), size: await this.deps.service.pictureSize(mediaId) })));
    return unfitFilms(films, this.doc.format);
  }

  // -- motion graphics ---------------------------------------------------------------

  /**
   * Chooses motion graphics for what the narrator says (#531), in a run started since they are chosen: an editor's call
   * reads the whole script and fills graphics of the library, the server refuses what its rules do not allow
   * (`judgeGraphic`), and a second reader's call judges the words of the rest. One pair of calls for every scene that
   * wants any. What was asked and chosen is kept for each scene before it is put in the plan, so nothing is bought twice
   * and what the plan lost is put back (`planGraphics`). Never in a scene where the film speaks, one that is a moment of
   * film, or one the person keeps. A choice that could not be made leaves the video without: nothing here stops a run.
   */
  private async chooseGraphics(buy: boolean): Promise<void> {
    const structure = this.doc.storyboard?.structure;
    if (!this.run.choosesGraphics || !structure) return;
    const started = Date.now();
    const narrated = this.doc.storyboard!.scenes.filter((s) => !hasQuotedLine(this.doc, s) && !momentOf(s));
    const records = new Map<string, GraphicsRecord>();
    for (const { id } of narrated) {
      const kept = await this.deps.ledger.readStep(this.graphicsFingerprint(id).fingerprint);
      if (kept?.status === "succeeded" && isGraphicsRecord(kept.proposal)) records.set(id, kept.proposal);
    }
    const planFor = (scenes: readonly Scene[]) => planGraphics(this.doc, scenes.map((s) => ({ sceneId: s.id, lineIds: this.saidLines(s).lines.map((l) => l.lineId) })), records);
    const plan = planFor(narrated.filter((s) => heldBy(this.doc, s) === null));
    this.findings.push(...plan.wordsKept.map((g) => wordsKeptFinding(this.doc, g)), ...leftBehind(this.doc));
    let graphics = plan.graphics;
    let bought = false;
    if (buy && plan.asks.length > 0) {
      // A scene the person holds counts among what is tried for, so holding one never starts the tries again.
      const tries = fingerprint({ kind: "choose-graphics", unit: this.productionId, inputs: { version: GRAPHICS_CHOICE_VERSION, lines: planFor(narrated).asks.map((a) => a.lines) } }).fingerprint;
      const chosen = await this.buyGraphics(plan, tries, started);
      if (chosen) [graphics, bought] = [chosen, true];
    }
    graphics = await this.checkedOverFilm(graphics, buy);
    let wishes = structure.wishes ?? [];
    if (wishes.length > 0) {
      const answered = new Map(records);
      if (bought) {
        for (const { sceneId } of plan.asks) {
          const kept = await this.deps.ledger.readStep(this.graphicsFingerprint(sceneId).fingerprint);
          if (kept?.status === "succeeded" && isGraphicsRecord(kept.proposal)) answered.set(sceneId, kept.proposal);
        }
      }
      const { doc } = this;
      const then = { ...doc, storyboard: { ...doc.storyboard!, structure: { ...structure, graphics } } };
      const refused = wishesRefused(then, answered);
      this.findings.push(...refused.map((w) => wishRefusedFinding(doc, w)));
      ({ graphics, wishes } = withGivenBack(graphics, wishes, refused));
    }
    if (canonicalJson([graphics, wishes]) === canonicalJson([structure.graphics ?? [], structure.wishes ?? []])) {
      if (!bought && plan.asks.length === 0 && records.size > 0) this.report("choose-graphics", this.productionId, "reused", "unchanged", started);
      return;
    }
    const { graphics: before = [], ...rest } = structure;
    try {
      await this.commit("Motion graphics", [{ id: `cs-graphics-${digest([this.doc.revision, graphics, ...(structure.wishes ? [wishes] : [])]).slice(0, 16)}`, ops: [{ op: "setStoryStructure", structure: { ...rest, ...(structure.wishes ? { wishes } : {}), ...(graphics.length > 0 ? { graphics } : {}) } }] }]);
    } catch (error) {
      if (!(error instanceof Stop) || error.state !== "failed") throw error;
      this.findings.push({ code: "graphics_not_chosen", severity: "info", message: "the motion graphics chosen for this video could not be put in its plan, so it is made without them" });
      return;
    }
    if (bought) return;
    const back = graphics.filter((g) => !before.some((b) => b.id === g.id)).length;
    this.report("choose-graphics", this.productionId, "ran", back > 0 ? `${back} chosen before put back in the plan` : "those that no longer fit their lines taken out of the plan", started);
  }

  /** What a scene's motion graphics are kept under: its lines are in the record, which says what of it still holds. */
  private graphicsFingerprint(sceneId: string) {
    return fingerprint({ kind: "choose-graphics", unit: sceneId, inputs: {} });
  }

  /** The plan's graphics with those chosen for the scenes that want any, each scene's answer kept; null, with a finding, when the choice could not be made. */
  private async buyGraphics(plan: GraphicsPlan, tries: string, started: number): Promise<PlannedGraphic[] | null> {
    const fromUsd = this.cost;
    let why: string;
    let advice = "Resume tries again";
    let reported = true;
    let noneFit = false;
    /** The call still wanted: the check, once the editor's answer is kept. */
    const wanted: { role: ModelRole } = { role: "footage.editor" };
    try {
      return await this.askForGraphics(plan, tries, started, wanted);
    } catch (error) {
      if (error instanceof Retry || (error instanceof Stop && error.state !== "failed" && error.state !== "budget_exhausted")) throw error;
      const stop = error instanceof Stop ? error : new Stop("failed", null);
      if (stop !== error) this.deps.log("graphics_failed", { productionId: this.productionId, name: (error as Error)?.name });
      const overBudget = stop.state === "budget_exhausted";
      noneFit = NO_GRAPHICS_TO_READ.has(stop.reason);
      why = (overBudget || noneFit) && stop.reason ? stop.reason : "it could not be made";
      if (overBudget) advice = "raise the budget, then Resume tries again";
      // Any other failure was reported with its call.
      reported = stop === error && !overBudget && !noneFit && stop.reason !== GRAPHICS_EXHAUSTED;
    }
    const usedUp = (await this.attemptsMade(tries, wanted.role)) >= MAX_ATTEMPTS;
    if (usedUp) why = `it was tried ${MAX_ATTEMPTS} times without a usable answer`;
    if (!reported) this.report("choose-graphics", this.productionId, "skipped", why, started, this.costSince(fromUsd) || null);
    // Nothing to choose from is no failure: the step says so.
    if (noneFit) return null;
    const { length } = plan.asks;
    this.findings.push({
      code: "graphics_not_chosen",
      severity: "info",
      message: `no motion graphics were chosen for what ${length === 1 ? "one scene says" : `${length} scenes say`}, because ${why}${usedUp ? "" : `; ${advice}`}`,
      ...(usedUp ? {} : { resumable: true }),
    });
    return null;
  }

  /**
   * Both calls. The budget must cover the two before the first is made. Throws `Stop` when the choice cannot be made or
   * used, or could not be checked: nothing is shown unchecked, and the editor's answer is kept, so only the check is
   * made again. A check that was answered without passing a graphic is a no to it (R16), and final.
   */
  private async askForGraphics(plan: GraphicsPlan, tries: string, started: number, wanted: { role: ModelRole }): Promise<PlannedGraphic[]> {
    const { format, brandId, brief } = this.doc;
    const fromFootage = this.run.source !== undefined;
    const look = this.graphicsLook();
    const { kinds = {}, pace } = brief.playbook?.graphics ?? {};
    const never = GRAPHIC_KINDS.filter((kind) => kinds[kind] === "never");
    const film = await this.filmShown();
    const scenes = this.graphicsScenes(plan, film);
    const about = scenes.flatMap((s) => (s.kind === "narrator" ? s.lines : [])).filter((l) => l.asked);
    const pictures: OfferedPicture[] = [];
    for (const picture of picturesOffered(about.flatMap((l) => [l.text, ...l.claims.map((c) => c.text)]), this.seen?.watched ?? [], new Set(plan.asks.flatMap((a) => film.get(a.sceneId)?.films ?? [])), this.aloneIn)) if ((await this.deps.service.mediaKind(picture.value.mediaId)) === "video") pictures.push(picture);
    if (this.craft) {
      const evidence = this.library && this.run.source ? this.evidenceIn(this.library, this.run.source.collectionId) : () => [];
      for (const picture of eventsOffered(about.map((l) => ({ lineId: l.id, ranges: l.claims.flatMap((c) => evidence(c.id)) })), this.seen?.watched ?? [], pictures)) if ((await this.deps.service.mediaKind(picture.value.mediaId)) === "video") pictures.push(picture);
    }
    let offered: OfferedGraphic[];
    try {
      offered = asOfferedAll(offeredGraphics(this.asGraphicsHere((await this.deps.graphics?.()) ?? []), { brandId, ...(look ? { brand: look } : {}), never, ...(pace ? { pace } : {}), footage: fromFootage, pictures: pictures.length, format, ...(this.run.directs ? { suits: true, about: `${brief.objective?.value ?? ""} ${about.map((l) => l.text).join(" ")}` } : {}) }), format, look ?? undefined);
    } catch (error) {
      this.deps.log("graphics_unreadable", { productionId: this.productionId, name: (error as Error)?.name });
      this.report("choose-graphics", this.productionId, "skipped", "the motion graphics library could not be read", started);
      throw new Stop("failed", null);
    }
    const request: GraphicsRequest = { instruction: `${brief.objective?.value ?? ""}${this.treatment ? argumentNote(this.treatment) : ""}`, scenes, graphics: offered, ...(pictures.length > 0 ? { pictures } : {}), ...(this.craft ? { planned: (this.doc.storyboard?.structure?.plan?.pictures ?? []).map((p) => `${p.kind}: ${p.shows}`) } : {}), taken: plan.taken, ...(brief.playbook ? { playbook: brief.playbook } : {}), fromFootage };
    const inReach = { ...request, graphics: graphicsInReach(request) };
    if (inReach.graphics.length === 0) throw new Stop("failed", [...NO_GRAPHICS_TO_READ][offered.length === 0 ? 0 : 1]);
    const input = graphicsEditorInput(inReach);
    // The answer names graphics and lines by number, so it is an answer to exactly what was read.
    const reading = fingerprint({ kind: "choose-graphics", unit: this.productionId, inputs: { version: GRAPHICS_CHOICE_VERSION, input } });
    const kept = await this.deps.ledger.readStep(reading.fingerprint);
    const paid = kept?.status === "succeeded" ? { output: kept.proposal, costUsd: 0, model: kept.model ?? "" } : null;
    this.covered((paid ? 0 : this.deps.runtime.route("footage.editor").capUsd) + this.deps.runtime.route("verifier").capUsd);
    const call = { fingerprint: tries, step: { kind: "choose-graphics" as const, unit: this.productionId, started }, exhausted: GRAPHICS_EXHAUSTED, optional: { fromUsd: this.cost } };
    const editor = paid ?? (await this.callModel({ ...call, what: "the choice of motion graphics", role: "footage.editor", systemPrompt: `${this.craft ? GRAPHICS_EDITOR_BY_SHOT_PROMPT : GRAPHICS_EDITOR_SYSTEM_PROMPT}${this.treatment ? `\n\n${this.craft ? LISTENER_GRAPHICS_ADDENDUM : TREATMENT_GRAPHICS_ADDENDUM}` : ""}${scenes.some((s) => s.kind === "narrator" && s.lines.some((l) => l.wish)) ? `\n\n${WISHED_GRAPHICS_ADDENDUM}` : ""}${this.graphicsOnly ? `\n\n${GRAPHICS_ONLY_ADDENDUM}` : ""}`, schema: GRAPHICS_EDITOR_SCHEMA, input }));
    const answer = parseGraphicsChoice(editor.output, inReach);
    if (!answer) {
      this.report("choose-graphics", this.productionId, "skipped", "the answer was not in the requested shape", started, editor.costUsd, editor.model);
      throw new Stop("failed", null);
    }
    if (!paid) await this.deps.ledger.writeStep(this.record("choose-graphics", this.productionId, reading, { proposal: editor.output, costUsd: editor.costUsd, model: editor.model }));
    wanted.role = "verifier";

    const refused = [...answer.refused];
    const judged = this.judged(answer.proposed, plan, pictures, refused).map(({ proposed, graphic }) => {
      const { lines, landsOn, why, offered: { graphic: { category } } } = proposed;
      return { proposed, entry: plannedEntry(this.doc, { fromLineId: lines[0].id, toLineId: lines.at(-1)!.id, kind: category, graphic, ...(landsOn ? { landsOn } : {}), why }) };
    });
    const byScene = new Map(plan.asks.map(({ sceneId }) => [sceneId, judged.flatMap(({ proposed, entry }) => (entry && proposed.sceneId === sceneId ? [entry] : []))]));
    const placed = new Map([...withTheirChanges(plan, byScene).values()].flat().map((entry) => [entry.id, entry]));
    const passed = judged.flatMap(({ proposed, entry: chosen }) => {
      // Its lines are no run of one scene now, so there is nothing to show it with.
      const entry = chosen && placed.get(chosen.id);
      if (!entry) {
        refused.push(3);
        return [];
      }
      const { sceneId, offered: { covers } } = proposed;
      const scene = this.doc.storyboard!.scenes.find((s) => s.id === sceneId)!;
      const reach = covers ? null : reachOf(entry, { said: this.saidLines(scene).lines, format, ...film.get(sceneId)?.people });
      return { proposed, graphic: entry.changed?.graphic ?? entry.graphic, entry, over: covers ? null : reach ? (film.get(sceneId)?.over(reach.from, reach.to) ?? "") : "" };
    });
    let checkUsd = 0;
    let checked: ReturnType<typeof parseGraphicsCheck> = null;
    if (passed.length > 0) {
      const drawn = graphicsCheckInput(passed.map(({ proposed: { offered: { graphic: g }, lines }, graphic, over }) => ({ name: g.name, purpose: g.editorial.purpose, words: drawnWords(graphic, format), shapes: shapesShown(graphic, format), over, pictures: picturesIn(graphic, this.seen?.watched ?? [], this.aloneIn), lines })), format);
      const check = await this.callModel({ ...call, what: "the check of the motion graphics", role: "verifier", systemPrompt: this.craft ? GRAPHICS_CHECK_BY_SHOT_PROMPT : GRAPHICS_CHECK_SYSTEM_PROMPT, schema: GRAPHICS_CHECK_SCHEMA, input: drawn });
      checkUsd = check.costUsd;
      checked = parseGraphicsCheck(check.output, passed.length);
    }
    const chosen = new Map<string, PlannedGraphic[]>();
    for (const [i, { proposed, entry }] of passed.entries()) {
      if (entry && checked?.[i].ok) chosen.set(proposed.sceneId, [...(chosen.get(proposed.sceneId) ?? []), entry]);
      else refused.push(16);
    }
    if (checked) for (const [i, { entry, over }] of passed.entries()) if (entry && over !== null) await this.keepOverFilm(entry.id, over, checked[i]);
    // What the person had changed goes to one that is shown, when the one that had taken it over was refused: they put it there, so nothing is read again for that.
    const shown = withTheirChanges(plan, new Map([...chosen].map(([sceneId, entries]) => [sceneId, entries.map((e) => byScene.get(sceneId)!.find((own) => own.id === e.id)!)])));
    for (const entry of [...shown.values()].flat()) {
      const over = passed.find((p) => p.entry?.id === entry.id)?.over;
      if (entry.changed && typeof over === "string" && canonicalJson(entry) === canonicalJson(placed.get(entry.id)!)) await this.keepWhereTheirs(entry, over);
    }
    const { graphics, records } = withChosen(plan, shown);
    const costUsd = editor.costUsd + checkUsd;
    for (const [sceneId, record] of records) await this.deps.ledger.writeStep(this.record("choose-graphics", sceneId, this.graphicsFingerprint(sceneId), { proposal: record, costUsd: costUsd / records.size, model: editor.model }));
    const count = [...chosen.values()].flat().length;
    const rules = [...new Set(refused)].sort((a, b) => a - b).map((rule) => `R${rule} ${refused.filter((r) => r === rule).length}`);
    this.report("choose-graphics", this.productionId, "ran", `${count} ${count === 1 ? "graphic" : "graphics"} chosen for ${records.size} ${records.size === 1 ? "scene" : "scenes"} from ${inReach.graphics.length} read${refused.length > 0 ? `; ${refused.length} refused by rule: ${rules.join(", ")}` : ""}`, started, costUsd, editor.model);
    return graphics;
  }

  /** What a graphic over the film was checked with: what is on screen while it can be there. */
  private overFilmFingerprint(id: string, over: string) {
    return fingerprint({ kind: "choose-graphics", unit: id, inputs: { over } });
  }

  private keepOverFilm(id: string, over: string, { ok, problem }: GraphicVerdict, spent: { costUsd: number; model: string } | null = null): Promise<void> {
    return this.deps.ledger.writeStep(this.record("choose-graphics", id, this.overFilmFingerprint(id, over), { proposal: { ok, ...(!ok && problem ? { problem } : {}) }, costUsd: spent?.costUsd ?? null, model: spent?.model ?? null }));
  }

  /** What a graphic lay over when it was first seen where the person put it: what a later pass tells a change of the film from a move by. */
  private whereTheirs({ id, changed }: PlannedGraphic) {
    const { offset, duration } = changed ?? {};
    return fingerprint({ kind: "choose-graphics", unit: id, inputs: { theirs: { offset: offset ?? null, duration: duration ?? null } } });
  }

  private keepWhereTheirs(entry: PlannedGraphic, over: string): Promise<void> {
    return this.deps.ledger.writeStep(this.record("choose-graphics", entry.id, this.whereTheirs(entry), { proposal: { over }, costUsd: null, model: null }));
  }

  /**
   * The plan's graphics without those over the film that were not passed for the film now under them (#585). A name over
   * the film says who is seen there, and a look at the draft gives lines other footage without changing a word of them, so
   * what was on screen is kept with each verdict, and a graphic over anything else is read once more by the second reader.
   * One it does not pass, or that could not be read, is left out and said to be; it comes back when the film it was passed
   * for does. One the person changed is never left out: it is read again only when the film changed and not when they
   * moved it, and they are told when it may no longer fit. One in a scene they hold, one whose lines changed, which is not
   * shown, and one checked before verdicts were kept, stay as they are.
   */
  private async checkedOverFilm(graphics: PlannedGraphic[], buy: boolean): Promise<PlannedGraphic[]> {
    if (!this.seen) return graphics;
    const { format } = this.doc;
    const kept = (await this.deps.ledger.listSteps()).filter((r) => r.kind === "choose-graphics");
    const [verdicts, putThere] = ["over", "theirs"].map((input) => new Set(kept.filter((r) => input in r.inputs).map((r) => r.unit)));
    const about = graphics.filter((g) => verdicts.has(g.id) && !g.removed && graphicBasis(this.doc, g.fromLineId, g.toLineId) === g.basis);
    if (about.length === 0) return graphics;
    const started = Date.now();
    const film = await this.filmShown();
    const text = new Map(this.scriptLines().map((l) => [l.id, l]));
    const out = new Map<string, string>();
    const unread: Array<{ entry: PlannedGraphic; over: string; lines: string[] }> = [];
    for (const entry of about) {
      const scene = this.doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(entry.fromLineId));
      if (!scene || heldBy(this.doc, scene) !== null) continue;
      const { lines: said } = this.saidLines(scene);
      const overAt = (at: PlannedGraphic) => {
        const reach = reachOf(at, { said, format, ...film.get(scene.id)?.people });
        return reach && (film.get(scene.id)?.over(reach.from, reach.to) ?? "");
      };
      const over = overAt(entry);
      if (over === null) continue;
      const verdictOver = async (seen: string) => (await this.deps.ledger.readStep(this.overFilmFingerprint(entry.id, seen).fingerprint))?.proposal as { ok?: unknown; problem?: unknown } | null | undefined;
      const kept = await verdictOver(over);
      if (kept?.ok === true) continue;
      const { changed, ...chosen } = entry;
      if (changed) {
        const was = (await this.deps.ledger.readStep(this.whereTheirs(entry).fingerprint))?.proposal as { over?: unknown } | null | undefined;
        if (was?.over === over) continue;
        // Seen here for the first time, it is where the person put it, over film that was there: unless what it was chosen over changed as well.
        const first = overAt(chosen);
        if (!was && first !== over && (putThere.has(entry.id) || (first !== null && (await verdictOver(first))?.ok === true))) {
          await this.keepWhereTheirs(entry, over);
          continue;
        }
      }
      if (kept) out.set(entry.id, notPassed(kept.problem));
      else if (buy) unread.push({ entry, over, lines: scene.scriptLineIds.slice(scene.scriptLineIds.indexOf(entry.fromLineId), scene.scriptLineIds.indexOf(entry.toLineId) + 1) });
      // Nothing is shown by a pass that buys nothing: what the plan holds stays until it can be read.
      else if (!this.doc.storyboard?.structure?.graphics?.some((g) => g.id === entry.id)) out.set(entry.id, "the film under it changed since it was checked");
    }
    if (unread.length > 0) {
      const fromUsd = this.cost;
      try {
        const library = (await this.deps.graphics?.().catch(() => [])) ?? [];
        const input = graphicsCheckInput(
          unread.map(({ entry: { graphic: chosen, changed, kind }, over, lines }) => [changed?.graphic ?? chosen, kind, over, lines] as const).map(([graphic, kind, over, lines]) => ({
            name: graphic.from?.name ?? kind,
            purpose: library.find((g) => g.id === graphic.from?.id)?.editorial.purpose ?? kind,
            words: drawnWords(graphic, format),
            shapes: shapesShown(graphic, format),
            over,
            pictures: picturesIn(graphic, this.seen?.watched ?? [], this.aloneIn),
            lines: lines.flatMap((id) => text.get(id) ?? []).map((l) => ({ text: l.text, claims: this.citedClaims(l.claimIds) })),
          })),
          format
        );
        const { fingerprint: tries } = fingerprint({ kind: "choose-graphics", unit: this.productionId, inputs: { version: GRAPHICS_CHOICE_VERSION, checkedAgain: input } });
        this.covered(this.deps.runtime.route("verifier").capUsd);
        const check = await this.callModel({ fingerprint: tries, step: { kind: "choose-graphics", unit: this.productionId, started }, exhausted: GRAPHICS_EXHAUSTED, optional: { fromUsd }, what: "the check of the motion graphics over other film", role: "verifier", systemPrompt: this.craft ? GRAPHICS_CHECK_BY_SHOT_PROMPT : GRAPHICS_CHECK_SYSTEM_PROMPT, schema: GRAPHICS_CHECK_SCHEMA, input });
        const verdict = parseGraphicsCheck(check.output, unread.length);
        for (const [i, { entry, over }] of unread.entries()) {
          if (verdict) await this.keepOverFilm(entry.id, over, verdict[i], { costUsd: check.costUsd / unread.length, model: check.model });
          if (!verdict?.[i].ok) out.set(entry.id, verdict ? notPassed(verdict[i].problem) : "the film under it changed, and it could not be checked again");
        }
        this.report("choose-graphics", this.productionId, verdict ? "ran" : "skipped", `${unread.length} over film that changed checked again${verdict ? `, ${verdict.filter((v) => v.ok).length} passed` : ": the answer was not in the requested shape"}`, started, check.costUsd, check.model);
      } catch (error) {
        if (error instanceof Retry || (error instanceof Stop && error.state !== "failed" && error.state !== "budget_exhausted")) throw error;
        if (!(error instanceof Stop)) this.deps.log("graphics_failed", { productionId: this.productionId, name: (error as Error)?.name });
        for (const { entry } of unread) out.set(entry.id, "the film under it changed, and it could not be checked again");
      }
    }
    for (const g of graphics) {
      const why = out.get(g.id);
      if (why && g.changed) this.findings.push(filmChangedFinding(g));
      else if (why) this.findings.push({ code: "graphic_not_shown", severity: "info", lineIds: [...new Set([g.fromLineId, g.toLineId])], message: `the motion graphic "${g.graphic.from?.name ?? "without a name"}" is left out, because ${why}` });
    }
    return graphics.filter((g) => g.changed || !out.has(g.id));
  }

  /** The proposed graphics the server's rules allow (R4 to R15), in the order they are said; each other one's rule is added to `refused`. */
  private judged(proposed: readonly ProposedGraphic[], plan: GraphicsPlan, pictures: readonly OfferedPicture[], refused: number[]): Array<{ proposed: ProposedGraphic; graphic: PlannedGraphic["graphic"] }> {
    const { format, brief } = this.doc;
    const look = this.graphicsLook();
    const size = brief.playbook?.graphics?.size;
    const lapsed = new Set(plan.asks.flatMap((a) => a.lapsed));
    const passed: ReturnType<Pass["judged"]> = [];
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      const own = proposed.filter((p) => p.sceneId === scene.id);
      if (own.length === 0) continue;
      const { frames, lines } = this.saidLines(scene);
      const from = (lineId: string) => lines.find((l) => l.lineId === lineId)?.from ?? frames;
      // Where the graphics that stay begin; each one allowed joins them, the last first, so one before it ends in time.
      const begins = plan.graphics.filter((g) => !g.removed && !lapsed.has(g) && scene.scriptLineIds.includes(g.fromLineId)).map((g) => from(g.fromLineId));
      const allowed: typeof passed = [];
      for (const p of own.sort((a, b) => from(b.lines[0].id) - from(a.lines[0].id))) {
        const at = from(p.lines[0].id);
        const seconds = (Math.min(frames, ...begins.filter((b) => b > at)) - at) / format.fps;
        const verdict = judgeGraphic({ graphic: p.offered.graphic, values: p.values, sources: { lines: p.lines.map((l) => l.text), claims: p.lines.flatMap((l) => l.claims) }, pictures: new Map(pictures.filter((o) => !o.lineIds || p.lines.some((l) => o.lineIds!.includes(l.id))).map((o) => [o.label, o.value])), format, ...(look ? { brand: look } : {}), ...(size ? { size } : {}), seconds, ...(this.run.directs ? { suits: true } : {}) });
        if (!verdict.ok) {
          refused.push(verdict.rule);
          this.deps.log("graphic_refused", { productionId: this.productionId, graphic: p.offered.graphic.id, rule: verdict.rule });
          continue;
        }
        begins.push(at);
        allowed.unshift({ proposed: p, graphic: verdict.graphic });
      }
      passed.push(...allowed);
    }
    return passed;
  }

  /**
   * What is on screen between two frames of each narrator scene (`onScreen`), and the films it is from: read from the very cut the scenes are about
   * to get, with the film pinned to a line, held or put in to fill the time, never from what was chosen for one. A
   * scene nothing is known of is not among them.
   */
  private async filmShown(): Promise<Map<string, { over: (from: number, to: number) => string; films: string[]; people?: { people: PeopleSeen } }>> {
    if (!this.seen) return new Map();
    const { watched } = this.seen;
    const footageOf = await this.sceneFootage(await this.heldVideos());
    return new Map(
      (this.doc.storyboard?.scenes ?? []).flatMap((scene) => {
        const footage = footageOf.get(scene.id);
        const shots = footage ? this.shotsShown(scene, footage) : null;
        if (!footage || !shots) return [];
        const over = (from: number, to: number) => (this.craft ? shotsOnScreen(shots, from, to, watched, this.doc.format.fps) : onScreen(shots, from, to, watched));
        return [[scene.id, { over, films: filmOf(footage).map((r) => r.mediaId), ...(this.craft ? { people: this.peopleSeen(shots) } : {}) }] as const];
      })
    );
  }

  /** The shots a narrator scene shows, or null for one without film of its own. */
  private shotsShown(scene: Scene, footage: SceneFootage): readonly SceneShot[] | null {
    if (footage.kind === "shots") return footage.shots;
    if (footage.kind !== "footage") return null;
    const lengths = footagePieces(this.doc, this.saidLines(scene).frames);
    return footage.pieces.map((source, i): SceneShot => ({ kind: "film", frames: lengths[i], source }));
  }

  /** Who is seen alone, and when, in a scene's shots (#602): where a name over the film goes. */
  private peopleSeen(shots: readonly SceneShot[]): { people: PeopleSeen } {
    const watched = this.seen?.watched ?? [];
    const films = new Set(shotRanges(shots).map((r) => r.mediaId));
    const known = [...new Set(watched.filter((w) => films.has(w.mediaId)).flatMap((w) => w.moments.flatMap((m) => m.people.map((p) => p.who))))];
    return { people: { known, alone: timesAlone(shotsSeen(shots, watched)) } };
  }

  /** How who is in a picture is told in a run that goes by the shot (#602); absent in one that goes by whole moments. */
  private get aloneIn(): AloneIn | undefined {
    return this.craft ? (this.aloneAmong ??= aloneAmong(this.seen?.watched ?? [])) : undefined;
  }
  private aloneAmong: AloneIn | undefined;

  /** The brand's look for what this video draws: in one made from film since #602, never a light page beside it. */
  private graphicsLook(): Pick<Brand, "colors" | "fonts"> | undefined {
    const { look } = this.deps.brand;
    return this.craft && look ? lookBesideFilm(look) : look;
  }

  /** How the captions, labels and cards of a video made since #602 are drawn; null leaves them as they were. */
  private get filmStyle(): FilmStyle | null {
    return this.craft ? (this.drawnIn ??= filmStyle(this.deps.brand.look)) : null;
  }
  private drawnIn: FilmStyle | undefined;

  /** The library's graphics as this video would copy them. */
  private asGraphicsHere(library: readonly LibraryGraphic[]): LibraryGraphic[] {
    const { look } = this.deps.brand;
    if (!this.craft) return library.filter((g) => g.id !== twoEvents.id);
    return look ? library.map((g) => besideFilm(g, look)) : [...library];
  }

  /** The whole script as the graphics' editor reads it, with what each scene shows already. */
  private graphicsScenes(plan: GraphicsPlan, film: Awaited<ReturnType<Pass["filmShown"]>>): GraphicsScene[] {
    const text = new Map(this.scriptLines().map((l) => [l.id, l]));
    const asked = new Set(plan.asks.flatMap((a) => a.lines.map((l) => l.lineId)));
    const lapsed = new Set(plan.asks.flatMap((a) => a.lapsed));
    const wishes = wishesOn(this.doc);
    return (this.doc.storyboard?.scenes ?? []).map((scene): GraphicsScene => {
      const { id: sceneId, title } = scene;
      if (hasQuotedLine(this.doc, scene) || momentOf(scene)) return { kind: "dialogue", sceneId, title, lines: scene.scriptLineIds.map((id) => ({ text: text.get(id)?.text ?? "" })) };
      const stay = plan.graphics.filter((g) => !g.removed && !lapsed.has(g) && scene.scriptLineIds.includes(g.fromLineId));
      return {
        kind: "narrator", sceneId, title, lineIds: scene.scriptLineIds,
        lines: this.saidLines(scene).lines.map(({ lineId, text: words, from, to }) => {
          const shows = film.get(sceneId)?.over(from, to);
          return { id: lineId, text: words, seconds: (to - from) / this.doc.format.fps, claims: this.citedClaims(text.get(lineId)?.claimIds ?? []), asked: asked.has(lineId), ...(asked.has(lineId) && wishes.has(lineId) ? { wish: wishes.get(lineId)!.what } : {}), ...(shows ? { shows } : {}) };
        }),
        has: [
          ...(this.run.source ? [] : [`a card with the title "${title}" on a plain ground, no film`]),
          ...(scene.visual.pictures ?? []).map((p) => (p.kind === "card" ? `a card that says "${p.text}"` : `a held picture: ${p.purpose}`)),
          ...stay.map((g) => `a motion graphic, ${g.graphic.from?.name ?? g.kind}`),
        ],
      };
    });
  }

  /**
   * The claims a line cites with the words they rest on, as a graphic on it is written and judged by them. What a note
   * says is seen in the footage (#537) was said by no one, so it stands with the claim and is never there to be quoted.
   */
  private citedClaims(claimIds: readonly string[]): CitedClaim[] {
    const claims = new Map((this.doc.research?.claims ?? []).map((c) => [c.id, c]));
    return claimIds.flatMap((id) => {
      const claim = claims.get(id);
      if (!claim) return [];
      const sources = this.evidenceSources(claim);
      const quotes = (claim.evidence ?? []).map((e, i) => ({ quote: e.quote, seen: sources[i] !== null && isSeenSource(sources[i]) }));
      return [{ id, text: [claim.text, ...quotes.filter((q) => q.seen).map((q) => `Seen in the footage: ${q.quote}`)].join(" "), quotes: quotes.filter((q) => !q.seen).map((q) => q.quote) }];
    });
  }

  // -- realize and layout --------------------------------------------------------

  private realizeFingerprint(sceneId: string, narration: SceneNarration | null = this.narration.get(sceneId) ?? null, footage: SceneFootage | null = null, episode: SceneLabel | null = null) {
    const scene = this.doc.storyboard!.scenes.find((s) => s.id === sceneId)!;
    const graphics = plannedIn(this.doc, scene);
    return fingerprint({
      kind: "realize",
      unit: sceneId,
      inputs: {
        title: scene.title,
        caption: sceneCaption(this.doc, scene),
        durationMs: sceneMs(scene, narration, footage),
        background: backgroundMediaId(this.doc),
        canvas: { width: this.doc.format.width, height: this.doc.format.height, fps: this.doc.format.fps },
        capabilities: [TITLE_CARD, CAPTION_CAP],
        // Only a narrated scene names its take (whose words its media id fixes), so a silent scene's evidence is what it was before narration existed.
        ...(narration ? { narration: narration.mediaId } : {}),
        // Only where the narrator is turned down to stand beside the film (#600).
        ...(narration && this.level?.downDb ? { voiceDown: this.level.downDb } : {}),
        // Only a scene of a run made from a source collection shown with film footage names it (#483): a generated scene's evidence is unchanged.
        ...(footage ? { footage } : {}),
        ...(episode !== null ? { episode: `${episode.title ? `${episode.title}, ` : ""}${episode.text}${episode.at === 0 ? "" : ` at ${episode.at}`}${episode.seconds === undefined ? "" : ` for ${episode.seconds}`}` } : {}),
        // How a run made since #602 draws its captions, labels and cards.
        ...(this.filmStyle ? { look: this.filmStyle } : {}),
        // Only a scene with motion graphics in the plan names them (#531), as chosen: what the person changed of one is theirs, and no reason to say that their scene is out of date.
        ...(graphics.length > 0 ? { graphics: graphics.map(({ id, fromLineId, toLineId, basis, graphic, landsOn }) => ({ id, fromLineId, toLineId, basis, graphic, landsOn })) } : {}),
      },
    });
  }

  /** Whether the graphics are the only pictures of this video: a cut that is directed and has no film (#615). */
  private get graphicsOnly(): boolean {
    return this.run.directs === true && this.run.source === undefined;
  }

  /** Where a scene's motion graphics go now (#531): none in one that narrates nothing, and none that `working` still has in a scene the person keeps. */
  private sceneGraphics(scene: Scene, backgroundId: string, footage: SceneFootage | null, working: Production): GraphicsLayout {
    const kept = new Set(working.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId !== scene.id).map((c) => c.id)));
    const shown = shownGraphics(this.doc, scene, this.narratableIds()).filter((s) => !kept.has(s.entry.id));
    if (shown.length === 0) return { placed: [], left: [] };
    const { frames, lines } = this.saidLines(scene);
    const shots = this.craft && footage ? this.shotsShown(scene, footage) : null;
    return placeGraphics(shown, { ...(shots ? this.peopleSeen(shots) : {}), ...(this.graphicsOnly ? { stay: true as const } : {}), format: this.doc.format, frames, said: lines, clips: desiredClips(this.doc, scene, backgroundId, 0, this.narration.get(scene.id) ?? null, footage, [], null, this.filmStyle), backgroundId });
  }

  /**
   * The film footage each scene of a run made from a source collection is realized with (#483), in storyboard order: a
   * dialogue scene's quoted words resolved through the library into one range, snapped to whole sentences and shot cuts;
   * a narrator scene's footage near the evidence of the first observation it cites (a scene citing none uses the nearest
   * scene's), as long as the scene, from whole shots where it can be. Footage placed is not offered again. Empty in a run
   * made from the web or without the library; a scene whose footage cannot be found keeps the brand background, and one
   * that quotes words the transcript no longer has where its anchor names them has none and is in `movedQuotes` (#544).
   * A narrator scene with pictures chosen for its lines (#513) is laid out around them (`pictureShots`), and as any other
   * when they cannot be shown. Footage chosen for the lines (#536) comes before footage near the evidence, and a scene
   * that keeps the film it has (`keptFilm`) is not laid out again: the others are laid out clear of it. `held` is the videos pictures are held from, with their picture sizes (`heldVideos`).
   * In a run that chooses footage, the film laid out now is measured, and laid out again without what had no picture in it (#581).
   */
  private async sceneFootage(held: ReadonlyMap<string, PictureSize | null>): Promise<Map<string, SceneFootage>> {
    await this.cutFilm();
    if (!this.run.source?.choosesFootage) return (await this.layFootage(held)).footage;
    for (let round = 1; ; round++) {
      const { footage, laid } = await this.layFootage(held);
      for (const sceneId of laid) this.wereLaid.add(sceneId);
      const shown = laid.map((sceneId) => ({ sceneId, film: filmOf(footage.get(sceneId)!) }));
      const pieces = shown.flatMap((s) => s.film);
      await eachLimited(pieces, FILM_CONCURRENCY, (r) => this.looks.blankIn(r));
      // A stop cuts the measuring short: what it left is not known to be unmeasurable.
      this.checkAbort();
      const found = (await Promise.all(pieces.map((r) => this.looks.blankIn(r)))).flatMap((r) => r ?? []);
      const fresh = found.filter((r, i) => ![...this.blank, ...found.slice(0, i)].some((b) => b.mediaId === r.mediaId && b.inUs <= r.inUs && r.outUs <= b.outUs));
      this.blank = [...this.blank, ...fresh.map(keptClear)];
      if (fresh.length > 0 && round < FILM_ROUNDS) continue;
      this.unsure.clear();
      for (const sceneId of this.wereLaid) if (!footage.has(sceneId)) this.unsure.set(sceneId, "none");
      for (const { sceneId, film } of shown) {
        const blank = await Promise.all(film.map((r) => this.looks.blankIn(r)));
        if (blank.some((r) => r === null)) this.unsure.set(sceneId, "unmeasured");
        else if (blank.some((r) => r!.length > 0)) this.unsure.set(sceneId, "blank");
      }
      if (this.blank.length > 0 || this.unsure.size > 0) this.deps.log("autopilot.film_measured", { productionId: this.productionId, rounds: round, blank: this.blank.length, unsure: this.unsure.size });
      return footage;
    }
  }

  /** Something worked out once and kept for the life of the run (#600): what is there is used, and what cannot be made now is not kept. */
  private async keep<T>(unit: string, inputs: Record<string, unknown>, valid: (value: unknown) => value is T, make: () => Promise<T | null>): Promise<T | null> {
    const fp = fingerprint({ kind: "find-footage", unit, inputs });
    const had = await this.deps.ledger.readStep(fp.fingerprint);
    if (had?.status === "succeeded" && valid(had.proposal)) return had.proposal;
    const made = await make();
    this.checkAbort();
    if (made !== null) await this.deps.ledger.writeStep(this.record("find-footage", unit, fp, { proposal: made }));
    return made;
  }

  /**
   * Works out how the film each scene plays with its own sound is cut (#600), from its subtitles and what is heard in it,
   * scene by scene, because a moment can go straight on from the quotation before it. Kept as it is measured, so a scene
   * never moves by itself; a film that does not answer now is cut by its transcript, and measured again another time.
   */
  private async cutFilm(): Promise<void> {
    const { library } = this;
    const collectionId = this.run.source?.collectionId ?? null;
    if (!this.craft || !library || collectionId === null) return;
    const { fps } = this.doc.format;
    const cuts: typeof this.cuts = new Map();
    let unheard = 0;
    let previous: SourceRange | null = null;
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      const follows: SourceRange | null = previous;
      previous = null;
      const moment = momentOf(scene);
      if (!moment && !hasQuotedLine(this.doc, scene)) continue;
      try {
        const said = moment ?? this.quotedRange(scene, library, collectionId);
        const analysis = said && said !== "moved" ? library.analysis(said.mediaId) : null;
        if (!said || said === "moved" || !analysis || said.outUs > analysis.durationUs) continue;
        const found: { cut: FilmCut; heard: boolean } | null = moment ? await this.cutMoment(scene.id, moment, analysis, follows) : await this.cutQuotation(scene, snapRange(library, said, { to: "sentences", handlesUs: 0 }), analysis);
        if (!found) continue;
        if (!found.heard) unheard++;
        cuts.set(scene.id, { ...found.cut, kind: moment ? "moment" : "dialogue" });
        // Where its picture really ends: whole frames.
        const source: SourceRange = found.cut.source;
        previous = { ...source, outUs: source.inUs + framesToSourceSpanUs(Math.floor(((source.outUs - source.inUs) * fps) / 1_000_000), fps) };
      } catch (error) {
        if (this.deps.signal.aborted) throw error;
        // Words or film the library cannot place leave the scene as `layFootage` finds it.
      }
    }
    this.cuts = cuts;
    if (unheard > 0 && !this.findings.some((f) => f.code === "film_not_heard")) this.findings.push({ code: "film_not_heard", severity: "info", message: `${unheard} ${unheard === 1 ? "scene that plays film with its own sound was" : "scenes that play film with their own sound were"} cut by the transcript alone and at the film's own level, because the film could not be listened to now` });
  }

  /** How a quotation's film is cut: its whole sentences, with the room its scene keeps. */
  private async cutQuotation(scene: Scene, said: SourceRange, analysis: MediaAnalysis): Promise<{ cut: FilmCut; heard: boolean } | null> {
    const room = roomOf(this.doc, scene) ?? DEFAULT_ROOM;
    const { hearing, signal } = this.deps;
    const around = { mediaId: said.mediaId, inUs: Math.max(0, said.inUs - AROUND_US), outUs: Math.min(analysis.durationUs, said.outUs + AROUND_US + room.afterMs * 1_000) };
    const kept = await this.keep(scene.id, { part: "cut", version: FILM_CUT_VERSION, said, room }, isFilmCut, async () => {
      const voice = hearing?.voice ? await hearing.voice(around, signal) : null;
      if (!hearing || !voice) return null;
      const cues = await hearing.cues(around, signal);
      const edges = quotationEdges(analysis, said, room, { cues, voice: { fromUs: around.inUs, levels: voice } });
      const heard = edges && (await hearing.heard(edges.source, signal));
      return edges && heard && { ...edges, lufs: heard.lufs, ...(await this.besideFilm(edges.source, analysis, cues)) };
    });
    if (kept) return { cut: kept, heard: true };
    const edges = quotationEdges(analysis, said, room, { cues: null, voice: null });
    return edges && { cut: { ...edges, lufs: null }, heard: false };
  }

  /** How a moment of film is cut: from the end of the quotation it follows, or from before a blow that belongs to it. */
  private async cutMoment(sceneId: string, moment: SourceRange, analysis: MediaAnalysis, previous: SourceRange | null): Promise<{ cut: FilmCut; heard: boolean }> {
    const { hearing, signal } = this.deps;
    const follows = previous?.mediaId === moment.mediaId ? previous : null;
    const kept = await this.keep(sceneId, { part: "cut", version: FILM_CUT_VERSION, moment, follows }, isFilmCut, async () => {
      const from = { ...moment, inUs: Math.max(0, moment.inUs - BLOW_BEFORE_US) };
      const wide = hearing ? await hearing.heard(from, signal) : null;
      if (!hearing || !wide) return null;
      const cues = await hearing.cues(from, signal);
      let edges = momentEdges(analysis, cues, moment, wide.onsets ?? [], follows);
      // What it now begins with may have no picture.
      if (edges.source.inUs < moment.inUs && (await this.looks.blankIn({ ...moment, inUs: edges.source.inUs, outUs: moment.inUs }))?.length) edges = momentEdges(analysis, cues, moment, [], null);
      const heard = await hearing.heard(edges.source, signal);
      if (!heard) return null;
      if (isMusic(heard)) return { ...edges, lufs: heard.lufs, music: true as const };
      return { ...edges, lufs: heard.lufs, ...(await this.besideFilm(edges.source, analysis, cues)) };
    });
    return kept ? { cut: kept, heard: true } : { cut: { ...momentEdges(analysis, null, moment, [], follows), lufs: null }, heard: false };
  }

  /** What of the film can be heard before a stretch of it and after it: where nobody speaks or sings, and no score plays. */
  private async besideFilm(source: SourceRange, analysis: MediaAnalysis, read: readonly FilmCue[] | null): Promise<Pick<FilmCut, "lead" | "trail">> {
    const { hearing, signal } = this.deps;
    const cues = read && [...read, ...((await hearing!.cues({ ...source, inUs: source.outUs, outUs: Math.min(analysis.durationUs, source.outUs + AROUND_US) }, signal)) ?? [])];
    const usable = async (range: SourceRange | null) => {
      const heard = range && (await hearing!.heard(range, signal));
      return heard && !isMusic(heard) ? range : null;
    };
    const lead = await usable(before(analysis, cues, source.mediaId, source.inUs));
    const trail = await usable(after(analysis, cues, source.mediaId, source.outUs));
    return { ...(lead ? { lead } : {}), ...(trail ? { trail } : {}) };
  }

  /** The level and the edges of the film a scene plays with its own sound (#600). */
  private soundOf(scene: Scene): Partial<Extract<SceneFootage, { kind: "dialogue" | "moment" }>> {
    const cut = this.cuts.get(scene.id);
    if (!cut) return {};
    return { edges: { inMs: cut.inMs, outMs: cut.outMs }, ...(cut.music ? { silent: true as const } : {}) };
  }

  /**
   * How loud the narrator is and how far it is turned down to stand beside the film's quietest quotation (#600), for the
   * voice that speaks now. Kept once every quotation was measured, so that a scene added later never changes the level of all the others.
   */
  private async voiceLevel(): Promise<{ lufs: number; downDb: number }> {
    if (this.level) return this.level;
    const takes = [...this.narration.values()].map((t) => t.mediaId);
    const quotations = [...this.cuts.values()].filter((c) => c.kind === "dialogue").map((c) => c.lufs);
    let measured: number | null = null;
    const { engine, voiceId, model } = this.doc.voice ?? {};
    const kept = await this.keep(this.productionId, { part: "voice-level", voice: this.standsIn() ? "draft" : `own:${digest([engine ?? null, voiceId ?? null, model ?? null])}` }, isVoiceLevel, async () => {
      measured = await this.voiceLoudness(takes);
      return measured === null || quotations.includes(null) ? null : { lufs: measured, downDb: voiceDown(measured, quotations) };
    });
    return (this.level = kept ?? { lufs: measured ?? USUAL_VOICE_LUFS, downDb: 0 });
  }

  /**
   * Sets the film that plays with its own sound beside the narrator (#600): each stretch at one level, and what is heard
   * of it before its picture and after it laid under the narrated scenes beside it, so that no cut is a switch.
   */
  private async besideNarration(footageOf: ReadonlyMap<string, SceneFootage>): Promise<Map<string, SceneFootage>> {
    const out = new Map(footageOf);
    if (!this.craft) return out;
    // A scene that keeps its film was recorded with what lay beside it then.
    for (const [sceneId, footage] of out) {
      if (footage.kind !== "shots" || !(footage.lead || footage.trail)) continue;
      const shots = { ...footage };
      delete shots.lead;
      delete shots.trail;
      out.set(sceneId, shots);
    }
    const { lufs, downDb } = await this.voiceLevel();
    if (downDb > 0) for (const [sceneId, take] of this.narration) this.narration.set(sceneId, { ...take, downDb });
    const { fps } = this.doc.format;
    const scenes = this.doc.storyboard?.scenes ?? [];
    scenes.forEach((scene, i) => {
      const cut = this.cuts.get(scene.id);
      const footage = out.get(scene.id);
      if (!cut || (footage?.kind !== "dialogue" && footage?.kind !== "moment")) return;
      const edges = { inMs: cut.inMs, outMs: cut.outMs };
      const gainDb = levelFor(cut.kind, cut.lufs, lufs - downDb);
      const { source } = footage;
      const endsUs = source.inUs + framesToSourceSpanUs(Math.floor(((source.outUs - source.inUs) * fps) / 1_000_000), fps);
      /** The narrated scene beside it, when film is laid out there now. */
      const narrated = (at: number) => {
        const beside = scenes[at] && heldBy(this.doc, scenes[at]) === null && this.narration.has(scenes[at].id) ? out.get(scenes[at].id) : undefined;
        return beside?.kind === "shots" ? { id: scenes[at].id, beside, most: Math.floor(beside.shots.reduce((sum, s) => sum + s.frames, 0) / 2) } : null;
      };
      const [earlier, later] = [narrated(i - 1), narrated(i + 1)];
      const lead = earlier && cut.lead ? leadIn(cut.lead, source.inUs, earlier.most, fps) : null;
      const trail = later && cut.trail && !footage.still ? trailOut(cut.trail, endsUs, later.most, fps) : null;
      if (lead) {
        out.set(earlier!.id, { ...earlier!.beside, lead: { source: lead, gainDb } });
        edges.inMs = 0;
      }
      if (trail) {
        out.set(later!.id, { ...later!.beside, trail: { source: trail, gainDb } });
        edges.outMs = 0;
      }
      const next = scenes[i + 1] && this.cuts.get(scenes[i + 1].id);
      if (next?.kind === "moment" && !next.music && next.source.mediaId === source.mediaId && next.source.inUs === endsUs) edges.outMs = 0;
      out.set(scene.id, { ...footage, edges, ...(gainDb < 0 ? { gainDb } : {}) });
    });
    return out;
  }

  /** One laying out of `sceneFootage`, clear of the film known by now to have no picture in it (#581), and the narrator scenes it laid out anew. */
  private async layFootage(held: ReadonlyMap<string, PictureSize | null>): Promise<{ footage: Map<string, SceneFootage>; laid: string[] }> {
    const out = new Map<string, SceneFootage>();
    const laid: string[] = [];
    const collectionId = this.run.source?.collectionId ?? null;
    const library = this.library;
    if (collectionId === null || !library) return { footage: out, laid };
    const scenes = this.doc.storyboard?.scenes ?? [];
    const lines = new Map((this.doc.script?.sections ?? []).flatMap((s) => s.lines.map((l) => [l.id, l] as const)));
    const evidenceOf = this.evidenceIn(library, collectionId);
    // The evidence of each narrator scene, then a scene citing none takes the nearest earlier one's, else the nearest later one's.
    const evidence = scenes.map((scene) => {
      if (hasQuotedLine(this.doc, scene)) return null;
      for (const id of scene.scriptLineIds) for (const claimId of lines.get(id)?.claimIds ?? []) {
        const [range] = evidenceOf(claimId);
        if (range) return range;
      }
      return null;
    });
    const filled = evidence.map((e, i) => e ?? [...evidence.slice(0, i)].reverse().find((x) => x !== null) ?? evidence.slice(i + 1).find((x) => x !== null) ?? null);
    const placed: SourceRange[] = [];
    // The moments chosen for lines (#536), which no other scene uses up while there is other footage.
    const chosenMoments = scenes.flatMap((s) => this.choiceFor(s)).flatMap((l) => l.moments);
    const keeps = await this.keptFilm(evidence, held);
    // What the scenes not laid out now show, wherever they are in the video.
    const stands = this.run.source?.choosesFootage ? scenes.filter((s) => keeps.has(s.id) || hasQuotedLine(this.doc, s) || momentOf(s) || heldBy(this.doc, s) !== null).flatMap((s) => this.shownBy(s, library, collectionId)) : [];
    // Footage only from the stretch of each film where anyone speaks (#485): its opening titles and end credits are outside it.
    const silentEnds = new Map<string, SourceRange[]>();
    const outsideSpeech = (mediaId: string): SourceRange[] => {
      if (!silentEnds.has(mediaId)) {
        const analysis = library.analysis(mediaId);
        const words = analysis?.transcript.words.filter((w) => w.kind === "word") ?? [];
        silentEnds.set(mediaId, analysis && words.length > 0 ? [{ mediaId, inUs: 0, outUs: words[0].startUs }, { mediaId, inUs: words[words.length - 1].endUs, outUs: analysis.durationUs }].filter((r) => r.outUs > r.inUs) : []);
      }
      return silentEnds.get(mediaId)!;
    };
    scenes.forEach((scene, i) => {
      try {
        if (hasQuotedLine(this.doc, scene)) {
          const source = this.dialogueRange(scene, library, collectionId);
          if (source === "moved") this.movedQuotes.add(scene.id);
          if (!source || source === "moved") return;
          out.set(scene.id, { kind: "dialogue", source, ...this.captionedWords(scene, source, library), ...this.endsOn(scene, source, library), ...this.soundOf(scene) });
          placed.push(source);
          return;
        }
        const moment = momentOf(scene);
        if (moment) {
          // Film that cannot be read now, or a stretch past its end: the scene waits, and says so (`realizeBlockers`).
          if ((library.analysis(moment.mediaId)?.durationUs ?? 0) < moment.outUs) return;
          const source = this.cuts.get(scene.id)?.source ?? moment;
          out.set(scene.id, { kind: "moment", source, ...this.captionedWords(scene, source, library), ...this.endsOn(scene, source, library), ...(this.steadySound ? { edgeMs: MOMENT_EDGE_MS } : {}), ...this.soundOf(scene), ...(this.craft && scene.cut?.filmSound === "quiet" ? { sound: "quiet" as const } : {}), ...(this.craft && scene.cut?.filmSound === "off" ? { silent: true as const } : {}) });
          placed.push(source);
          return;
        }
        const keep = keeps.get(scene.id);
        if (keep) {
          out.set(scene.id, keep);
          placed.push(...filmOf(keep));
          return;
        }
        const near = filled[i];
        // One the person holds is laid out only to be compared with what it was made with, so what is known since says nothing of it.
        const blank = heldBy(this.doc, scene) === null ? this.blank : [];
        const shotsOf = this.shotsIn(library, blank);
        const never = (mediaId: string) => [...this.titlesFor(scene.id, mediaId), ...blank.filter((r) => r.mediaId === mediaId)];
        const asides = (mediaId: string) => (this.madeUnwatched.has(scene.id) ? [] : (this.watched.get(mediaId)?.asides ?? []));
        /**
         * The nearest footage of a length to some evidence: clear of all that is shown and of the moments chosen for lines,
         * then of their pictures only, then not shown yet, first without a dream, a memory or a recap the evidence is not in,
         * then with them. Only then film shown already: by a later scene, then by an earlier one, then in this one.
         */
        const nearest = (to: SourceRange, frames: number, own: readonly SourceRange[]): SourceRange | null => {
          const shown = [...placed, ...own, ...stands];
          const aside = asides(to.mediaId).filter((r) => r.outUs <= to.inUs || to.outUs <= r.inUs);
          // Unless the evidence is in one: a claim can rest on something seen before the first word or after the last (#537).
          const silent = outsideSpeech(to.mediaId).filter((r) => r.outUs <= to.inUs || to.outUs <= r.inUs);
          const unshown = [[...shown, ...chosenMoments], [...shown, ...picturesOf(chosenMoments)], shown];
          for (const exclude of [...unshown.map((e) => [...e, ...aside]), ...unshown, [...placed, ...own], own, []]) {
            const [found] = footageCandidates(library, to, { durationUs: framesToSourceSpanUs(frames, this.doc.format.fps), exclude: [...exclude, ...silent, ...never(to.mediaId)], limit: 1 });
            if (found) return found.range;
          }
          return null;
        };
        // Footage chosen for what the line said then means (#536), else the nearest to the evidence.
        const own = this.choiceFor(scene);
        const choice = own.some((l) => l.moments.length > 0) ? own : null;
        const said = this.saidLines(scene);
        const chosen = choice && (this.craft ? filmOnWords(said.lines, choice, said.frames, { library, fps: this.doc.format.fps, shotsOf, never, asides, all: chosenMoments }) : chosenFilm(library, choice, said.lines, this.doc.format.fps, { never, asides, shotsOf, all: chosenMoments, shorter: directsCut(this.doc, scene) }));
        const film = (frames: number, own: readonly SourceRange[], at: number, to: SourceRange | null): SceneShot | null => {
          const shot = chosen?.(frames, [...placed, ...own, ...stands], at, own);
          // It moves for as long as it is there, which can be less than the time asked for (#602); one there for a blink stands, or the move would be a jerk.
          if (shot) return shot.kind === "hold" && !(this.craft && shot.frames < LEAST_MOVE_SECONDS * this.doc.format.fps) ? { ...shot, ...this.heldFraming(held.get(shot.mediaId), "push-in", shot.frames) } : shot;
          // Film near the evidence is cut every few seconds; what was chosen for words is asked for in one piece (#602).
          const length = this.craft ? footagePieces(this.doc, frames)[0] : frames;
          const source = to && nearest(to, length, own);
          return source && { kind: "film", frames: length, source };
        };
        // What the film beside a held frame keeps clear of; a run started before (#536) lays its scenes out as it did.
        const avoid = (mediaId: string) => (this.run.source?.choosesFootage ? [...never(mediaId), ...placed, ...stands, ...shotsAround(chosenMoments, shotsOf)] : []);
        const shots = this.pictureShots(scene, near, library, held, blank, avoid, film, choice) ?? (choice && this.chosenShots(said, choice, shotsOf, (frames, own, at) => film(frames, own, at, near ?? choice.flatMap((l) => l.moments)[0])));
        if (shots) {
          const sounding = this.withFilmSound(scene, shots, library, blank);
          out.set(scene.id, { kind: "shots", shots: sounding });
          if (heldBy(this.doc, scene) === null) laid.push(scene.id);
          placed.push(...shotRanges(sounding));
          return;
        }
        if (!near) return;
        // Pieces of at most a few seconds, each the nearest footage to the evidence not shown yet; when the film near it is used up, the nearest not in this scene, then the nearest at all, which still leaves out the stretches before the film's first and after its last spoken word (#485).
        const pieces: SourceRange[] = [];
        for (const frames of footagePieces(this.doc, framesFor(this.doc, sceneMs(scene, this.narration.get(scene.id) ?? null)))) {
          const best = nearest(near, frames, pieces);
          if (!best) return;
          pieces.push(best);
          placed.push(best);
        }
        const sounding = this.filmSoundOf(scene) ? footagePieces(this.doc, said.frames).map((frames, n): SceneShot => ({ kind: "film", frames, source: pieces[n] })) : null;
        out.set(scene.id, sounding ? { kind: "shots", shots: this.withFilmSound(scene, sounding, library, blank) } : { kind: "footage", pieces });
        if (heldBy(this.doc, scene) === null) laid.push(scene.id);
      } catch {
        // A range the library cannot place (outside its media, too long for it) leaves the scene as it would be without footage.
      }
    });
    return { footage: out, laid };
  }

  /** The footage chosen for a scene's lines (#536), with what its plan pins to them in its place (#554). */
  private choiceFor(scene: Scene): LineFootage[] {
    return withPinned(scene, this.footageChoice.get(scene.id) ?? []);
  }

  /** How much of the film is heard under a scene's narration (#554): none unless its plan, or its video's, says so. */
  private filmSoundOf(scene: Scene): FilmSound | null {
    const sound = scene.cut?.filmSound ?? directionOf(this.doc)?.filmSound;
    return sound && sound !== "off" && this.narration.has(scene.id) ? sound : null;
  }

  /** Whether the video is told, cut, shown and reviewed by the rules of #600 to #603 (`source.craft`). */
  private get craft(): boolean {
    return this.run.source?.craft === true;
  }

  /** Whether this run lays one steady sound under each narrated scene (#582): its records of the film a scene keeps hold it. */
  private get steadySound(): boolean {
    return this.run.source?.steadySound === true && this.run.source.choosesFootage === true;
  }

  /** When the narrator speaks in a scene, in seconds: each run of words with no silence of `least` seconds in it. */
  private voiceIn(take: SceneNarration, least?: number) {
    return voiceSpans(take.pieces ? wordsInPieces(take.words, take.pieces) : take.words, take.pieces ? piecesUs(take.pieces) : take.durationUs, least);
  }

  /** A scene's shots with the film's own sound under them, where nobody in the film speaks, and its held frames let go in a silence (#554). In a run with a steady sound they are silent themselves (#582). */
  private withFilmSound(scene: Scene, shots: SceneShot[], library: SourceLibrary, blank: readonly SourceRange[]): SceneShot[] {
    const sound = this.filmSoundOf(scene);
    const take = this.narration.get(scene.id);
    if (!sound || !take) return shots;
    const { fps } = this.doc.format;
    const voice = this.voiceIn(take);
    const film = (mediaId: string) => {
      const analysis = library.analysis(mediaId);
      return analysis && { durationUs: analysis.durationUs, shots: this.shotsIn(library, blank)(mediaId), blank: blank.filter((b) => b.mediaId === mediaId) };
    };
    const released = releaseHolds(shots, voice, fps, film, { within: this.run.directs === true });
    if (this.steadySound) return released;
    let at = 0;
    return released.map((shot) => {
      const from = at / fps;
      at += shot.frames;
      const words = shot.kind === "film" ? library.analysis(shot.source.mediaId)?.transcript.words : undefined;
      return shot.kind === "film" && words ? { ...shot, gainDb: filmGain(sound, shot.source, shot.frames, from, voice, words, fps) } : shot;
    });
  }

  /**
   * The footage with the steady sound under each narrated scene (#582). One a scene was made with is kept as recorded,
   * whatever can be read now, and a scene the person holds gets none and loses none. `unread`: the scenes that wait,
   * because the film their sound would come from cannot be read; each stays as it was.
   */
  private async withRooms(footageOf: ReadonlyMap<string, SceneFootage>): Promise<{ footageOf: Map<string, SceneFootage>; unread: Set<string> }> {
    const out = new Map(footageOf);
    const unread = new Set<string>();
    // As it was heard: a song's words are no place for the sound of a room, and the subtitles take them out (#600).
    const library = this.deps.library;
    if (!this.steadySound || !library) return { footageOf: out, unread };
    const scenes = this.doc.storyboard?.scenes ?? [];
    const shotsOf = scenes.map((scene): SceneShot[] => {
      const footage = footageOf.get(scene.id);
      return !footage ? [] : footage.kind === "shots" ? footage.shots : filmOf(footage).map((source) => ({ kind: "film", frames: 1, source }));
    });
    const free = new Map<string, FreeStretch[]>();
    const freeIn = (mediaId: string): FreeStretch[] => {
      const analysis = library.analysis(mediaId);
      const { titles = [], songs = [] } = this.watched.get(mediaId) ?? {};
      if (!free.has(mediaId)) free.set(mediaId, analysis ? freeStretches({ durationUs: analysis.durationUs, words: analysis.transcript.words }, [...titles, ...songs]) : []);
      return free.get(mediaId)!;
    };
    const sounds = new Map<string, Heard | null>();
    // A film that did not answer is not waited for again in this pass.
    const unanswered = new Set<string>();
    const hear = async (range: SourceRange): Promise<Heard | null> => {
      if (unanswered.has(range.mediaId)) return null;
      const key = canonicalJson(range);
      if (!sounds.has(key)) sounds.set(key, await this.deps.service.filmLevels(range, this.deps.signal));
      this.checkAbort();
      if (sounds.get(key) === null) unanswered.add(range.mediaId);
      return sounds.get(key)!;
    };
    let voiceLufs: number | null = null;
    const voice = async () => {
      if (!this.craft) return (await this.voiceLoudness([...this.narration.values()].map((t) => t.mediaId))) ?? USUAL_VOICE_LUFS;
      const { lufs, downDb } = await this.voiceLevel();
      return lufs - downDb;
    };
    const besideOf = (i: number) => shotsOf.map((shots, at) => ({ shots, away: Math.abs(at - i) })).filter((s) => s.away > 0 && s.shots.length > 0).sort((a, b) => a.away - b.away).map((s) => s.shots);
    for (const [i, scene] of scenes.entries()) {
      const footage = footageOf.get(scene.id);
      if (footage?.kind === "moment" && footage.silent) {
        // Its own sound is a song: the picture is shown with the sound of its place (#600), kept as it was found.
        const under = directionOf(this.doc)?.filmSound ?? "quiet";
        if (under === "off") continue;
        const frames = framesFor(this.doc, sceneMs(scene, null, footage));
        const lufs = await voice();
        const found = await this.keep(scene.id, { part: "moment-room", source: footage.source, frames, sound: under }, isMomentRoom, async () => {
          const room = await roomUnder({ sound: under, shots: [{ kind: "film", frames, source: footage.source }], beside: besideOf(i), voice: [], fps: this.doc.format.fps, voiceLufs: lufs, free: freeIn, hear });
          return room === "unread" ? null : { room: room === "none" ? null : room };
        });
        out.set(scene.id, { ...footage, room: found?.room ?? null });
        continue;
      }
      const sound = this.filmSoundOf(scene);
      const take = this.narration.get(scene.id);
      if (!sound || sound === "off" || !take || heldBy(this.doc, scene) !== null) continue;
      if (footage?.kind !== "shots") {
        // On the brand's background there is no film whose place could be heard.
        if (!footage) this.findings.push({ code: "no_film_sound", severity: "info", sceneId: scene.id, message: NO_FILM_SHOWN });
        continue;
      }
      let room = footage.room;
      if (room === undefined) {
        voiceLufs ??= await voice();
        const found = await roomUnder({ sound, shots: footage.shots, beside: besideOf(i), voice: this.voiceIn(take, BREATH_S), fps: this.doc.format.fps, voiceLufs, free: freeIn, hear });
        if (found === "unread") {
          unread.add(scene.id);
          continue;
        }
        room = found === "none" ? null : found;
        out.set(scene.id, { ...footage, room });
      }
      if (!room || room.faint) this.findings.push({ code: "no_film_sound", severity: "info", sceneId: scene.id, message: room ? FAINT_FILM_SOUND : NO_FILM_SOUND });
    }
    return { footageOf: out, unread };
  }

  /** A film's titles, which a scene never shows (#536). Known only once the film is watched, so a scene made before that is not laid out again for them. */
  private titlesFor(sceneId: string, mediaId: string): SourceRange[] {
    return this.madeUnwatched.has(sceneId) ? [] : (this.watched.get(mediaId)?.titles ?? []);
  }

  /** The shots of each video: as the viewing cut them, which knows more cuts, else as the library holds them; cut again where a stretch of `blank` begins and ends (#581), so none runs into it. */
  private shotsIn(library: SourceLibrary, blank: readonly SourceRange[]): (mediaId: string) => readonly Shot[] {
    return (mediaId) => {
      const shots = this.watched.get(mediaId)?.shots ?? library.analysis(mediaId)?.shots ?? [];
      const cuts = blank.flatMap((r) => (r.mediaId === mediaId ? [r.inUs, r.outUs] : []));
      if (cuts.length === 0) return shots;
      return shots.flatMap((shot) => {
        const edges = [shot.startUs, ...new Set(cuts.filter((c) => shot.startUs < c && c < shot.endUs)), shot.endUs].sort((a, b) => a - b);
        return edges.slice(1).map((endUs, i) => ({ ...shot, startUs: edges[i], endUs }));
      });
    };
  }

  /** How a held frame moves while it is shown; nothing for one that stays still or whose size is not known. */
  private heldFraming(size: PictureSize | null | undefined, move: StillMove, length: number): { framing?: Keyframe<Rect>[] } {
    const framing = size ? framingFor({ move, closeness: "gentle", focus: DEFAULT_FOCUS }, size, this.doc.format, length) : [];
    return framing.length > 0 ? { framing } : {};
  }

  /**
   * The film each narrator scene keeps (#536), by scene id, in a run that chooses footage: what it was realized with, while
   * its lines' times, its choice (or, without one, the evidence it cites), its pictures and the titles known in the films it shows
   * are the same, so a line changed elsewhere never moves it. Otherwise it is laid out again only to make room for a
   * picture just chosen for another scene. `cites` is each scene's own evidence, in storyboard order.
   */
  private async keptFilm(cites: ReadonlyArray<SourceRange | null>, held: ReadonlyMap<string, PictureSize | null>): Promise<Map<string, SceneFootage>> {
    const out = new Map<string, SceneFootage>();
    if (!this.run.source?.choosesFootage) return out;
    const { width, height, fps } = this.doc.format;
    const scenes = (this.doc.storyboard?.scenes ?? []).map((scene, i) => ({ scene, cites: cites[i] })).filter(({ scene }) => !hasQuotedLine(this.doc, scene) && !momentOf(scene));
    const records = (await this.deps.ledger.listSteps()).filter((r) => r.kind === "realize" && r.status === "succeeded" && r.proposal !== null);
    // A scene the person holds is never laid out again, and is not narrated either: what it was made with is what it is compared with.
    const theirs = new Set(scenes.filter(({ scene }) => heldBy(this.doc, scene) !== null).map(({ scene }) => scene.id));
    for (const { scene, cites } of scenes) {
      const choice = this.choiceFor(scene).filter((l) => l.moments.length > 0);
      const sound = this.filmSoundOf(scene);
      const pictures = (scene.visual.pictures ?? []).map((p) => [p, p.kind === "hold" && held.has(p.mediaId) ? { size: held.get(p.mediaId) } : null]);
      const { frames, lines } = this.saidLines(scene);
      // Lines, not words: the digest a scene made before its words were timed (#531) was kept with.
      const said = { frames, lines: lines.map(({ lineId, text, from, to }) => ({ lineId, text, from, to })) };
      const inputs = { said, choice, cites: choice.length > 0 ? null : cites, pictures, format: { width, height, fps }, ...(sound ? { sound } : {}), ...(this.craft ? { layout: WORD_LAYOUT_VERSION } : {}) };
      // The titles of the films it shows, which for a scene citing nothing are those of a neighbour's evidence.
      const titles = (film: SceneFootage) => [...new Set(filmOf(film).map((r) => r.mediaId))].sort().map((id) => this.titlesFor(scene.id, id));
      const laidFor = (film: SceneFootage) => digest({ ...inputs, titles: titles(film) });
      this.laidFor.set(scene.id, laidFor);
      const made = records.find((r) => r.unit === scene.id && (theirs.has(scene.id) || r.outputs.laidFor === laidFor(r.proposal as SceneFootage)) && r.outputs.realization === scene.realization?.fingerprint && digest(r.proposal) === r.inputs.footage);
      if (made) out.set(scene.id, made.proposal as SceneFootage);
    }
    const justChosen = picturesOf(scenes.filter(({ scene }) => !out.has(scene.id)).flatMap(({ scene }) => this.choiceFor(scene).flatMap((l) => l.moments)));
    // Film other scenes play for itself, whose room or place can be new (#554): nothing beside it shows it again.
    const played = this.library && this.run.source ? (this.doc.storyboard?.scenes ?? []).filter((s) => directsCut(this.doc, s) && (hasQuotedLine(this.doc, s) || momentOf(s))).flatMap((s) => this.shownBy(s, this.library!, this.run.source!.collectionId)) : [];
    const inTheWay = (film: SceneFootage) => filmOf(film).some((a) => [...justChosen, ...played].some((b) => a.mediaId === b.mediaId && a.inUs < b.outUs && b.inUs < a.outUs));
    return new Map([...out].filter(([sceneId, film]) => theirs.has(sceneId) || !inTheWay(film)));
  }

  /** A narrator scene shown as the moments chosen for its lines (#536), cut as they are said; null when a part of it can be filled by nothing. */
  private chosenShots(said: ReturnType<Pass["saidLines"]>, choice: readonly LineFootage[], shotsOf: (mediaId: string) => readonly Shot[], film: (frames: number, own: readonly SourceRange[], at: number) => SceneShot | null): SceneShot[] | null {
    const shots: SceneShot[] = [];
    let at = 0;
    for (const frames of this.cutsOf(said.lines, choice, said.frames, shotsOf)) {
      const filled = fillTime(frames, at, shotRanges(shots), film);
      if (!filled) return null;
      shots.push(...filled);
      at += frames;
    }
    return shots.length > 0 ? shots : null;
  }

  /** Where film chosen for lines is cut: in a run that works from a treatment each shot plays for as long as it lasts (#584); one started before is laid out as it was. */
  private cutsOf(lines: Parameters<typeof footageCuts>[0], choice: readonly LineFootage[], frames: number, shotsOf: (mediaId: string) => readonly Shot[]): number[] {
    // Each shot comes in on its words (#602), which `filmOnWords` knows.
    if (this.craft) return [frames];
    const { fps } = this.doc.format;
    return footageCuts(lines, choice, frames, framesFor(this.doc, FOOTAGE_PIECE_MS), fps, this.run.source?.treats ? (m: ChosenMoment) => shotLasts(m, shotsOf, fps) : undefined);
  }

  /** The pictures a narrator scene can show (#513), each with when its line is said: those whose line it narrates now, as they can be drawn. A frame held from a stretch without a picture (#581) is none, so its line has moving film. */
  private scenePictures(scene: Scene, library: SourceLibrary, held: ReadonlyMap<string, PictureSize | null>, blank: readonly SourceRange[]) {
    const chosen = new Map((scene.visual.pictures ?? []).map((p) => [p.lineId, p]));
    if (chosen.size === 0) return [];
    return this.saidLines(scene).lines.flatMap(({ lineId, from, to }) => {
      const picture = chosen.get(lineId);
      let shows: ShownPicture | null = null;
      if (picture?.kind === "card" && !FORBIDDEN_TEXT.test(picture.text) && textLength(picture.text) <= TITLE_CARD_LIMITS.title) shows = { kind: "card", text: picture.text };
      if (picture?.kind === "hold") {
        const { mediaId, frameUs, move } = picture;
        const analysis = library.analysis(mediaId);
        const size = held.get(mediaId);
        if (analysis && size !== undefined && frameUs < analysis.durationUs && !blank.some((r) => r.mediaId === mediaId && r.inUs <= frameUs && frameUs < r.outUs)) {
          const framing = (length: number) => this.heldFraming(size, move, length).framing ?? [];
          shows = { kind: "hold", mediaId, frameUs, stretch: stretchAround(analysis, frameUs), framing };
        }
      }
      return shows ? [{ from, to, shows }] : [];
    });
  }

  /** A narrator scene laid out around its pictures (#513), or null when it has none to show or the rest of it cannot be filled: it is then realized as a scene without pictures. */
  private pictureShots(scene: Scene, near: SourceRange | null, library: SourceLibrary, held: ReadonlyMap<string, PictureSize | null>, blank: readonly SourceRange[], avoid: PictureLayout["avoid"], film: (frames: number, own: readonly SourceRange[], at: number, to: SourceRange | null) => SceneShot | null, choice: readonly LineFootage[] | null): SceneShot[] | null {
    const { frames, lines } = this.saidLines(scene);
    const pictures = this.scenePictures(scene, library, held, blank);
    // A scene near no evidence is filled from around the first frame it holds.
    const hold = pictures.flatMap(({ shows }) => (shows.kind === "hold" ? [{ mediaId: shows.mediaId, inUs: shows.frameUs, outUs: shows.frameUs + 1 }] : []))[0];
    const to = near ?? hold ?? null;
    if (pictures.length === 0) return null;
    // Between pictures, footage chosen for lines is cut where they are said (#554), so none of it is shown while another line is.
    const pieces = (n: number, at: number) => {
      const said = lines.filter((l) => l.to > at && l.from < at + n).map((l) => ({ lineId: l.lineId, from: Math.max(0, l.from - at), to: Math.min(n, l.to - at) }));
      return choice && said.length > 0 ? this.cutsOf(said, choice, n, this.shotsIn(library, blank)) : footagePieces(this.doc, n);
    };
    try {
      return layoutPictures({ fps: this.doc.format.fps, frames, pictures, longest: framesFor(this.doc, FOOTAGE_PIECE_MS), pieces, avoid, film: (n, own, at) => film(n, own, at, to) });
    } catch {
      return null;
    }
  }

  /** The videos the scenes' pictures are held from (#513), and those footage was chosen in for lines, which may be held too (#536), each with its upright picture size when that is known; a media the registry does not hold as video is left out. */
  private async heldVideos(): Promise<Map<string, PictureSize | null>> {
    if (!this.run.source || !this.library) return new Map();
    const pictures = (this.doc.storyboard?.scenes ?? []).flatMap((s) => (s.visual.pictures ?? []).flatMap((p) => (p.kind === "hold" ? [p.mediaId] : [])));
    const ids = [...new Set([...pictures, ...(this.doc.storyboard?.scenes ?? []).flatMap((s) => this.choiceFor(s)).flatMap((l) => l.moments.map((m) => m.mediaId))])];
    const sizes = await Promise.all(ids.map(async (id) => ((await this.deps.service.mediaKind(id)) === "video" ? [[id, await this.deps.service.pictureSize(id)] as const] : [])));
    return new Map(sizes.flat());
  }

  /**
   * Registers, as b-roll, the film media the scenes' footage is taken from that the production does not use yet (#483): a
   * narrator scene shows the film near its evidence, which no quoted line need anchor to, so the script step did not
   * register it. So is the film a motion graphic shows a picture of (#589). A media the production already has (a-roll,
   * say) is left as it is. Returns the footage to use, without
   * the scenes whose film the media registry does not hold as video, which are realized as they would be without footage.
   */
  private async registerFootage(footageOf: Map<string, SceneFootage>): Promise<Map<string, SceneFootage>> {
    const mediaIds = [...new Set([...footageOf.values()].flatMap(mediaOf))];
    const kinds = new Map(await Promise.all(mediaIds.map(async (id) => [id, await this.deps.service.mediaKind(id)] as const)));
    const usable = new Map([...footageOf].filter(([, footage]) => mediaOf(footage).every((id) => kinds.get(id) === "video")));
    const have = new Set(this.doc.media.map((m) => m.mediaId));
    const wanted = new Set<string>();
    for (const footage of usable.values()) for (const id of mediaOf(footage)) if (!have.has(id)) wanted.add(id);
    for (const { graphic, changed, removed } of this.doc.storyboard?.structure?.graphics ?? []) {
      if (removed) continue;
      for (const { mediaId } of imagesOf(changed?.graphic ?? graphic)) if (!have.has(mediaId) && (await this.deps.service.mediaKind(mediaId)) === "video") wanted.add(mediaId);
    }
    if (wanted.size === 0) return usable;
    const labelled = this.doc.media.flatMap((m) => /^Source footage (\d+)$/.exec(m.label)?.[1] ?? []).map(Number);
    const first = Math.max(0, ...labelled) + 1;
    const ops: ProductionOp[] = [...wanted].map((mediaId, i) => ({ op: "addMedia", media: { mediaId, role: "b-roll", label: `Source footage ${first + i}` } }));
    await this.commit("Source footage", [{ id: `cs-footage-${digest([...wanted]).slice(0, 16)}`, ops }]);
    return usable;
  }

  /** Says which scenes name their season and episode (#587), asked of each in the order they play; null in a video whose direction does not ask for it. */
  private async episodeNames(footageOf: ReadonlyMap<string, SceneFootage>): Promise<ReturnType<typeof episodeNamerByRun> | null> {
    if (!directionOf(this.doc)?.episodes) return null;
    const ids = [...new Set([...footageOf.values()].flatMap((footage) => filmOf(footage).map((range) => range.mediaId)))];
    return (this.craft ? episodeNamerByRun : episodeNamer)(new Map(await Promise.all(ids.map(async (id) => [id, (await this.deps.service.originalName(id)) ?? ""] as const))));
  }

  /**
   * Realizes every scene the person does not hold, with its take when it is
   * narrated (#348). With `keepNarrated` (a pass that stops before narration
   * is settled) a scene that has a take on the narration track is left as it is.
   */
  private async realize(keepNarrated = false): Promise<void> {
    const scenes = this.doc.storyboard?.scenes ?? [];
    const backgroundId = backgroundMediaId(this.doc);
    if (!backgroundId || scenes.length === 0) return;
    const batches: Array<{ id: string; ops: ProductionOp[]; scope?: { sceneIds: string[] } }> = [];
    const pending: Array<{ sceneId: string; changeSetId: string; fp: ReturnType<Pass["realizeFingerprint"]>; started: number; why: string; film: Partial<StepRecord> & { outputs: Record<string, string> } }> = [];
    const { footageOf: rooms, unread } = await this.withRooms(await this.registerFootage(await this.sceneFootage(await this.heldVideos())));
    const footageOf = await this.besideNarration(rooms);
    await this.placeFadeTrack();
    const names = await this.episodeNames(footageOf);
    // Each scene is realized against the document as the earlier scenes' changes leave it.
    let working = this.doc;
    /** A change made before a scene's own. */
    const first = (what: string, ops: ProductionOp[], sceneIds?: string[]) => {
      batches.push({ id: `cs-${what}-${digest([this.doc.revision, ops]).slice(0, 16)}`, ops, ...(sceneIds ? { scope: { sceneIds } } : {}) });
      working = provisional(working, ops);
    };
    const strays = keepNarrated ? [] : scenes.filter((s) => heldBy(this.doc, s) === null).flatMap((s) => strayGraphics(this.doc, s).map((op) => ({ sceneId: s.id, op })));
    if (strays.length > 0) first("graphics", strays.map((s) => s.op), [...new Set(strays.map((s) => s.sceneId))]);
    for (const scene of scenes) {
      const started = Date.now();
      // The engine's rule: a scene the person marked, edited by hand or filled
      // themselves is theirs. It is never regenerated, and named when its inputs
      // changed; a narrated one is compared with the take it still plays (#348).
      const held = heldBy(this.doc, scene);
      const footage = footageOf.get(scene.id) ?? null;
      const spoken = this.narration.get(scene.id) ?? null;
      const room = (at: number, seconds?: number) => roomForLabel(working, scene, desiredClips(this.doc, scene, backgroundId, 0, spoken, footage, this.sceneGraphics(scene, backgroundId, footage, working).placed, null, this.filmStyle), at, seconds);
      const last = await this.lastRecord("realize", scene.id);
      // Left as it is, it says what it says now. A label the person took off counts as said, or it would come back in the next scene of its episode.
      const asIs = held !== null || (keepNarrated && ownedClips(this.doc, scene.id).some((o) => o.trackId === STUDIO_TRACKS.narration));
      const keeps = asIs ? { keeps: shownLabel(this.doc, scene.id) ?? (held !== null && last && "episode" in last.inputs ? { text: last.outputs.episode ?? null, at: 0, takenOff: true as const } : null) } : {};
      const episode = names?.({ seconds: sceneMs(scene, spoken, footage) / 1000, footage, ...keeps }, room) ?? null;
      // What changed of a held scene since it was made, but for its label (#587): that follows the scenes around it, and leaves the person nothing to decide.
      const since = (now: ReturnType<Pass["realizeFingerprint"]>) => (last && last.fingerprint !== now.fingerprint ? changedInputs(last.inputs, now.inputs).filter((name) => name !== "episode") : []);
      const placed = held ? await this.heldTake(scene, (take) => last !== null && since(this.realizeFingerprint(scene.id, take, footage, episode)).length === 0) : null;
      const fp = held ? this.realizeFingerprint(scene.id, placed?.take ?? null, footage, episode) : this.realizeFingerprint(scene.id, undefined, footage, episode);
      if (held) {
        // What changed: the scene's realize inputs, and its narration when the take it plays is not the one it would be narrated with now.
        const wanted = this.heldNarrate.get(scene.id);
        const standsIn = !!placed?.standsIn && !this.drafting();
        const changes = [...since(fp), ...(placed && !standsIn && wanted !== undefined && placed.fingerprint !== wanted ? ["narration"] : [])];
        const changed = changes.length > 0;
        if (standsIn) this.findings.push({ code: "narration_draft_voice", severity: "material", sceneId: scene.id, message: `this scene was ${held}, so it still speaks with the voice that stood in while the draft was made, and not with the video's own; ${ownVoiceAgain(scene)}` });
        if (held === "edited by hand" && changed) {
          this.findings.push({ code: "hand_edit_kept", severity: "material", sceneId: scene.id, message: `this scene's clips were edited by hand, and its ${[...new Set(changes)].join(" and ")} changed since; automatic production will not overwrite your edit` });
        } else if (held !== "edited by hand" && (changed || !scene.realization)) {
          this.findings.push({ code: held === "made by hand" ? "hand_made_kept" : "person_decision_kept", severity: "material", sceneId: scene.id, message: `this scene was ${held}; automatic production leaves it as it is, so ${scene.realization ? "its changed inputs are not applied" : "it gets no title card from automatic production"}` });
        }
        this.report("realize", scene.id, "skipped", held === "edited by hand" ? "edited by hand; never regenerated" : `${held}; left as it is`, started);
        continue;
      }
      if (asIs) {
        this.report("realize", scene.id, "skipped", "narrated; narration is not settled in this pass, so it is left as it is", started);
        continue;
      }
      const narration = this.narration.get(scene.id) ?? null;
      const blockers = [...realizeBlockers(this.doc, scene, narration, footage, this.movedQuotes.has(scene.id)), ...(unread.has(scene.id) ? [{ code: "film_sound_not_read", severity: "material" as const, sceneId: scene.id, message: FILM_SOUND_NOT_READ, resumable: true as const }] : [])];
      if (blockers.length > 0) {
        this.findings.push(...blockers);
        this.report("realize", scene.id, "skipped", blockers.map((b) => b.code).join(", "), started);
        continue;
      }
      const { placed: graphics, left } = this.sceneGraphics(scene, backgroundId, footage, working);
      this.findings.push(...left.map((l) => notShownFinding(scene.id, l)));
      const record = await this.deps.ledger.readStep(fp.fingerprint);
      const unsure = this.unsure.get(scene.id);
      if (unsure) this.findings.push(unsureFilmFinding(scene.id, unsure));
      // The film is recorded with what it was laid out for, so the scene can keep it (`keptFilm`); without that when nobody
      // knows that it has a picture throughout (#581), so the next pass lays it out and measures it again.
      const laidFor = footage && this.laidFor.get(scene.id)?.(footage);
      const says: Record<string, string> = episode ? { episode: episode.text } : {};
      const film = laidFor ? { proposal: footage, outputs: unsure ? says : { ...says, laidFor } } : { outputs: says };
      if (realizedAsDesired(this.doc, scene, backgroundId, narration, footage, graphics, episode, this.filmStyle)) {
        await this.keepRealizedCaptions(scene.id);
        if (record?.status !== "succeeded" || record.outputs.laidFor !== film.outputs.laidFor) await this.deps.ledger.writeStep(this.record("realize", scene.id, fp, { ...film, outputs: { ...film.outputs, realization: scene.realization!.fingerprint } }));
        this.report("realize", scene.id, "reused", record?.status === "succeeded" ? "unchanged" : "already as it would be made; recorded", started);
        continue;
      }
      // Above the captions, which a graphic that fills the picture hides, and under the closing fade.
      if (graphics.length > 0 && !working.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.motion)) {
        const fade = working.timeline.tracks.findIndex((t) => t.id === STUDIO_TRACKS.fade);
        first("motion-track", [{ op: "addTrack", track: { id: STUDIO_TRACKS.motion, kind: "graphics", hidden: false, clips: [] }, index: fade === -1 ? working.timeline.tracks.length : fade }]);
      }
      // Over the titles, on a track of its own (#587), so that a label never keeps anything from being put or moved there.
      if (episode !== null && !working.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.labels)) {
        first("labels-track", [{ op: "addTrack", track: { id: STUDIO_TRACKS.labels, kind: "graphics", hidden: false, clips: [] }, index: working.timeline.tracks.findIndex((t) => t.id === STUDIO_TRACKS.titles) + 1 }]);
      }
      // Beside the narration it lies under (#582).
      if ((footage?.kind === "shots" || footage?.kind === "moment") && footage.room && !working.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.room)) {
        const voice = working.timeline.tracks.findIndex((t) => t.id === STUDIO_TRACKS.narration);
        first("room-track", [{ op: "addTrack", track: { id: STUDIO_TRACKS.room, kind: "audio", role: "ambience", muted: false, clips: [] }, index: voice === -1 ? working.timeline.tracks.length : voice + 1 }]);
      }
      // Also what tells the compiler that a quotation's captions are all that is said in it.
      if (((footage?.kind === "shots" && (footage.lead || footage.trail)) || (footage?.kind === "dialogue" && footage.whole)) && !working.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.beside)) {
        const voice = working.timeline.tracks.findIndex((t) => t.id === STUDIO_TRACKS.narration);
        first("beside-track", [{ op: "addTrack", track: { id: STUDIO_TRACKS.beside, kind: "audio", role: "ambience", muted: false, clips: [] }, index: voice === -1 ? working.timeline.tracks.length : voice + 1 }]);
      }
      const why = last ? `changed: ${changedInputs(last.inputs, fp.inputs).join(", ") || "clips"}` : "not realized yet";
      const workingScene = working.storyboard!.scenes.find((s) => s.id === scene.id)!;
      const ops = realizeOps(working, workingScene, backgroundId, { policy: "autopilot.realize@1", evidence: [fp.fingerprint] }, narration, footage, graphics, episode, this.filmStyle);
      const after = provisional(working, ops);
      const clip = inTheWay(after);
      if (clip) {
        this.findings.push(inTheWayFinding(this.doc, this.clipNow(clip), scene.id));
        this.report("realize", scene.id, "skipped", "clip_in_the_way", started);
        continue;
      }
      const changeSetId = `cs-realize-${scene.id}-${fp.fingerprint.slice(0, 12)}`;
      batches.push({ id: changeSetId, ops, scope: { sceneIds: [scene.id] } });
      pending.push({ sceneId: scene.id, changeSetId, fp, started, why, film });
      // Later scenes start after this one's clips: account for them without committing yet.
      working = after;
    }
    const fresh = new Set(pending.filter((p) => ownedClips(this.doc, p.sceneId).length === 0).map((p) => p.sceneId));
    // Realizing is deterministic and spends nothing, so it needs no committing record: after a crash the
    // next pass finds the clips already as they would be made and records them, or makes them again.
    await this.commit("Realize scenes", batches);
    for (const p of pending) {
      const scene = this.doc.storyboard!.scenes.find((s) => s.id === p.sceneId);
      await this.keepRealizedCaptions(p.sceneId);
      await this.deps.ledger.writeStep(this.record("realize", p.sceneId, p.fp, { ...p.film, outputs: { ...p.film.outputs, realization: scene?.realization?.fingerprint ?? "" }, changeSetId: p.changeSetId }));
      this.report("realize", p.sceneId, "ran", p.why, p.started);
    }
    await this.layout(fresh);
    await this.placeMusic();
    const all = (this.doc.storyboard?.scenes ?? []).every((s) => s.realization);
    if (all) await this.advanceStage("assembly", (this.doc.storyboard?.scenes ?? []).map((s) => s.realization!.fingerprint));
  }

  /**
   * Keeps the words of the captions a scene's realization holds as automatic production's (#372), so the production
   * view can say who wrote them once the journal no longer reaches their realization. Kept before the realize record,
   * so a scene recorded as realized has its words kept.
   */
  private async keepRealizedCaptions(sceneId: string): Promise<void> {
    for (const { clip } of ownedClips(this.doc, sceneId)) {
      const texts = clip.kind === "graphics" && isCaptionsClip(clip) ? captionTexts(clip) : null;
      if (texts) await this.deps.ledger.keepRealizedCaptions(clip.id, texts);
    }
  }

  /** A clip as the timeline has it now, where the person finds it. */
  private clipNow(clip: Clip): Clip {
    return this.doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.id === clip.id) ?? clip;
  }

  /** `fresh`: the scenes this pass realized for the first time, which it put after everything else. */
  private async layout(fresh: ReadonlySet<string>): Promise<void> {
    const started = Date.now();
    const { ops, moved, apart, music } = layoutOps(this.doc, { fresh });
    if (ops.length === 0) {
      this.report("layout", this.productionId, "reused", "scenes already follow one another", started);
      return;
    }
    const clip = inTheWay(provisional(this.doc, ops));
    if (clip) {
      this.findings.push(inTheWayFinding(this.doc, this.clipNow(clip)));
      this.report("layout", this.productionId, "skipped", "clip_in_the_way", started);
      return;
    }
    await this.commit("Lay scenes out in order", [{ id: `cs-layout-${digest(ops).slice(0, 16)}`, ops, ...(apart.length > 0 || music ? {} : { scope: { sceneIds: moved } }) }]);
    this.report("layout", this.productionId, "ran", moved.length > 0 ? `moved ${moved.join(", ")}` : "kept what was placed by hand, and its music, in place", started);
  }

  // -- verification --------------------------------------------------------------

  private async verifyScenes(): Promise<void> {
    const profile = profileFor(this.doc.format);
    for (const scene of this.doc.storyboard?.scenes ?? []) {
      const started = Date.now();
      const fp = fingerprint({
        kind: "check-scene",
        unit: scene.id,
        inputs: {
          validator: SCENE_VALIDATOR,
          policy: CHECK_POLICY,
          profile: { id: profile.id, version: profile.version },
          usageIntent: this.doc.usageIntent,
          scene: sceneSlice(scene),
          // Relative to the scene's first frame, so a ripple from an earlier scene keeps this evidence valid.
          clips: relativeClips(this.doc, scene.id),
        },
      });
      const record = await this.deps.ledger.readStep(fp.fingerprint);
      if (record?.status === "succeeded") {
        this.findings.push(...record.findings);
        this.report("check-scene", scene.id, "reused", "evidence still valid", started);
        continue;
      }
      const findings = checkScene(this.doc, scene);
      await this.deps.ledger.writeStep(this.record("check-scene", scene.id, fp, { findings }));
      this.findings.push(...findings);
      this.report("check-scene", scene.id, "ran", "scene or check changed", started);
    }
  }

  private async renderAndCheck(): Promise<void> {
    // Said again below only when the video is left for later, so a render that cannot be made is not waited for.
    delete this.run.renderDue;
    const scenes = this.doc.storyboard?.scenes ?? [];
    if (scenes.length === 0 || !scenes.every((s) => s.realization)) return;
    // A dialogue scene is rendered only as the film saying its words (#483): one realized before it quoted the source, or
    // left as it was because the library could not be read, is not what the scene says now (#476). A dialogue clip an
    // earlier pass left is not enough when this pass found the scene cannot be realized (#489).
    const unrealized = this.findings.find((f) => f.code === "dialogue_not_realized" || f.code === "moment_not_realized" || f.code === "film_sound_not_read" || f.code === "clip_in_the_way");
    if (unrealized || scenes.some((s) => hasQuotedLine(this.doc, s) && !ownedClips(this.doc, s.id).some((o) => o.clip.id === `${s.id}-dialogue`))) {
      this.report("render", this.productionId, "skipped", unrealized?.code ?? "dialogue_not_realized", Date.now());
      return;
    }
    const started = Date.now();
    const compiled = await this.deps.service.preview(this.doc);
    if (!compiled.ok) {
      this.findings.push({ code: "cannot_export", severity: "material", message: `this revision cannot be exported: ${[...new Set(compiled.issues.map((i) => i.code))].join(", ")}` });
      this.report("render", this.productionId, "skipped", "cannot be exported", started);
      return;
    }
    const profile = profileFor(this.doc.format);
    // The plan names the revision it was compiled from, a server stamp: the picture is the plan without it.
    const picture = { ...compiled.plan, revision: undefined };
    const draft = this.rendersDraft();
    const fp = fingerprint({ kind: "render", unit: this.productionId, inputs: { plan: picture, profile: { id: profile.id, version: profile.version }, ...(draft ? { draft: DRAFT_VERSION } : {}) } });
    let record = await this.deps.ledger.readStep(fp.fingerprint);
    let video: { renderId: string; sha256: string; path: string } | null = null;
    if (record?.status === "succeeded") video = await this.renderOutput(record.outputs.renderId);
    if (video && video.sha256 === record!.outputs.video) {
      this.report("render", this.productionId, "reused", "the plan is unchanged and its video is still there", started);
    } else if (this.deps.deferRender) {
      this.run.renderDue = true;
      this.report("render", this.productionId, "skipped", "the finished video is made once you stop editing", started);
      return;
    } else {
      this.checkAbort();
      // A render already in progress for this revision is joined, not duplicated: after a restart it is
      // usually this run's own, queued again, so stopping cancels whichever render the pass waits for.
      // One the person exported of this very document is the finished video, so it is not made again (#556).
      const exported = await this.deps.service.finishedRender(this.doc, draft);
      const ready = exported && (await this.renderOutput(exported.renderId)) ? exported : null;
      const { created, job } = ready ? { created: false, job: ready } : await this.deps.service.requestRender(this.doc, draft);
      const done = await this.waitForRender(job.renderId, created);
      if (done.state === "superseded") {
        this.run.renderDue = true;
        this.report("render", this.productionId, "skipped", "the video was edited while it was being made", started);
        return;
      }
      if (done.state !== "succeeded") {
        this.findings.push({ code: "render_failed", severity: "material", message: "the render did not succeed" });
        this.report("render", this.productionId, "failed", done.state, started);
        throw new Stop("failed", "the render did not succeed; Resume tries again");
      }
      video = await this.renderOutput(job.renderId);
      if (!video) throw new Stop("failed", "the render's files cannot be read");
      record = this.record("render", this.productionId, fp, { outputs: { renderId: job.renderId, video: video.sha256 } });
      await this.deps.ledger.writeStep(record);
      this.report("render", this.productionId, "ran", "the plan changed or no video yet", started);
    }

    if (draft) {
      // It is looked at and thrown away: what is checked, and told of, is the video made after it.
      this.finished = video;
      return;
    }

    const checkStarted = Date.now();
    const checkedBy = (validator: { id: string; version: number }) => fingerprint({ kind: "check-render", unit: this.productionId, inputs: { validator, policy: CHECK_POLICY, video: video!.sha256, plan: digest(picture), profile: { id: profile.id, version: profile.version } } });
    let checkFp = checkedBy(RENDER_VALIDATOR);
    let checked = await this.deps.ledger.readStep(checkFp.fingerprint);
    if (checked?.status !== "succeeded") {
      // A video checked before its whole picture was read (#581) stays checked: nothing in it changed.
      const before = checkedBy({ ...RENDER_VALIDATOR, version: RENDER_VERSION_ACCEPTED });
      const earlier = await this.deps.ledger.readStep(before.fingerprint);
      if (earlier?.status === "succeeded") [checkFp, checked] = [before, earlier];
    }
    let findings: Finding[];
    if (checked?.status === "succeeded") {
      findings = checked.findings;
      this.report("check-render", this.productionId, "reused", "the video is unchanged", checkStarted);
    } else {
      const job = await this.deps.service.readRender(this.productionId, video.renderId);
      // Where the plan mixes a take in, its sound must be heard in the video (#366), as much quieter as the person turned it down,
      // unless they turned it down until it is hardly heard.
      const clipScene = new Map((this.doc.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.narration)?.clips ?? []).map((c) => [c.id, c.sceneId]));
      const narration = compiled.plan.audio.flatMap((a) => {
        const loudest = Math.max(...a.envelope.map((p) => p.gain));
        if (!clipScene.has(a.clipId) || !(loudest >= NARRATION_AUDIBLE_GAIN)) return [];
        const sceneId = clipScene.get(a.clipId);
        return [{ ...(sceneId ? { sceneId } : {}), startFrame: a.startFrame, durationFrames: a.durationFrames, gainDb: Math.round(20 * Math.log10(loudest) * 10) / 10 || 0 }];
      });
      findings = await (this.deps.checkRender ?? checkRender)({ state: job?.state ?? "missing", verificationOk: !!job?.verification?.ok, videoPath: video.path, canvas: compiled.plan.canvas, durationFrames: compiled.plan.durationFrames, sceneFrames: sceneMiddles(this.doc, compiled.plan), narration, film: filmSpans(this.doc, compiled.plan), captions: captionSpans(compiled.plan) }, this.deps.signal);
      this.checkAbort();
      // A check the environment prevented (no FFmpeg, a timeout) is not evidence about the video: it runs again next pass.
      const environmental = findings.some((f) => ENVIRONMENT_FINDINGS.has(f.code));
      await this.deps.ledger.writeStep(this.record("check-render", this.productionId, checkFp, { findings, ...(environmental ? { status: "failed" as const, failure: "the check could not run here" } : {}) }));
      this.report("check-render", this.productionId, environmental ? "failed" : "ran", environmental ? "the check could not run; it runs again on the next pass" : "a new video", checkStarted);
    }
    findings = findings.map((f) => settledByPerson(this.doc, f));
    this.findings.push(...findings);
    this.finished = video;
    if (this.drafting()) return;
    if (this.craft) await this.measureLastFile(video, picture);
    // Review follows the video's check. A scene the person keeps against changed inputs is reported on
    // every pass but never holds review: only the person can settle it, and they may choose to keep it.
    // An editorial finding still open on what automatic production wrote holds it too (#346), and so does
    // narration the person asked for and did not get, or a take that does not say its scene's words (#348).
    if (!findings.some((f) => f.severity === "material") && !this.findings.some(holdsReadiness)) await this.advanceStage("review", [fp.fingerprint, checkFp.fingerprint]);
  }

  /** What is measured of a video's file: the finished one's, or that of the draft before the last look, for some of its scenes. */
  private measured(doc: Production, file: string | null, only?: ReadonlySet<string>): ReturnType<typeof lastFacts> {
    const { service, signal, hearing } = this.deps;
    const levels = file ? loudnessOf(file, signal).catch(() => null) : Promise.resolve(null);
    return levels.then((heard) => (this.deps.measureLast ?? lastFacts)({
      doc,
      levels: heard,
      take: (range) => service.levelAt(range, signal),
      says: (range) => service.clipWords(range, signal),
      watched: this.seen?.watched ?? [],
      ...(hearing ? { hearing } : {}),
    }, only, signal)).catch((error: unknown) => {
      // The video is finished whether or not it can be measured.
      this.checkAbort();
      this.deps.log("last_file_not_measured", { productionId: this.productionId, name: (error as Error)?.name });
      return { facts: [], unmeasured: Object.values(MEASURED_BY) };
    });
  }

  /**
   * Measures the finished file (#603) and tells what came out wrong, which holds nothing. What the last look's own change
   * brought is taken back and the video made once more: nobody sees that change otherwise, and it happens once.
   */
  private async measureLastFile(video: { renderId: string; path: string; sha256: string }, picture: unknown): Promise<void> {
    const started = Date.now();
    const fp = fingerprint({ kind: "check-render", unit: this.productionId, inputs: { validator: LAST_FILE, video: video.sha256, plan: digest(picture) } });
    const kept = await this.deps.ledger.readStep(fp.fingerprint);
    let found = kept?.status === "succeeded" ? (kept.proposal as { facts: LastFact[]; unmeasured: Unmeasured[] }) : null;
    if (!found) {
      found = await this.measured(this.doc, video.path);
      this.checkAbort();
      // What could not be measured here is measured by the next pass that comes this way, and never waited for.
      await this.deps.ledger.writeStep(this.record("check-render", this.productionId, fp, { proposal: found, ...(found.unmeasured.length > 0 ? { status: "failed" as const, failure: "some of it could not be measured here" } : {}) }));
      this.report("check-render", this.productionId, "ran", "the finished file was measured", started);
    }
    const { facts, unmeasured } = found;
    const { last, ...draft } = this.run.draft ?? { looks: 0 };
    if (last) {
      const back = await this.takeBack(last, facts);
      this.run.draft = { ...draft, ...(back ? { open: { video: null, told: [...(draft.open?.told ?? []), back], ...(draft.open?.unwatched ? { unwatched: draft.open.unwatched } : {}) } } : {}) };
      await this.save();
      if (back) throw new Again();
    }
    for (const { message, sceneId } of facts) this.findings.push({ code: "watched_open", severity: "info", message, sceneId });
    if (unmeasured.length > 0) this.findings.push({ code: "last_file_not_measured", severity: "info", message: `not everything could be measured on the finished video here: ${unmeasured.join(", ")}` });
    await this.deps.tellMeasured?.([...(this.run.draft?.open?.told ?? []), ...facts.map((f) => f.message)]).catch(() => undefined);
  }

  /** Takes back what the last look changed in the scenes that came out worse than in the draft it saw, and says so; null when nothing did, or nothing can be. */
  private async takeBack(last: NonNullable<NonNullable<RunRecord["draft"]>["last"]>, facts: readonly LastFact[]): Promise<string | null> {
    const scenes = new Set(facts.map((f) => f.sceneId).filter((id) => last.scenes.includes(id)));
    const look = this.state.history.undo.find((s) => s.changeSetIds.includes(last.changeSetId));
    if (scenes.size === 0 || !look) return null;
    const seen = (await this.renderOutput(last.renderId))?.path ?? null;
    const before = await this.measured(look.before, seen, scenes);
    this.checkAbort();
    // Compared only with what could be measured of the draft as well.
    const unknown = (f: LastFact) => before.unmeasured.some((u) => u === MEASURED_BY[f.code]);
    const worse = facts.filter((f) => scenes.has(f.sceneId) && !unknown(f) && !before.facts.some((b) => b.code === f.code && b.sceneId === f.sceneId));
    const back = takenBack(this.doc, look, new Set(worse.map((f) => f.sceneId)));
    if (back.ops.length === 0) return null;
    const stored = await this.commitImprovements({ id: `cs-back-${digest([last.changeSetId, back.scenes]).slice(0, 16)}`, baseRevision: this.doc.revision, summary: "Take back a change that did not come out well", ops: back.ops, scenes: back.scenes });
    if (this.lookHeld) throw this.lookHeld;
    if (stored !== "applied") return null;
    const why = worse.filter((f) => back.scenes.includes(f.sceneId)).map((f) => f.message.replace(/\.$/, "")).join("; ");
    return `The last change to ${back.scenes.length === 1 ? "one scene" : `${back.scenes.length} scenes`} was taken back, because it came out worse than it was: ${why}.`;
  }

  /** The render's video and the SHA-256 of its actual bytes, or null when it is not there to reuse. */
  private async renderOutput(renderId: string | undefined): Promise<{ renderId: string; sha256: string; path: string } | null> {
    if (!renderId) return null;
    const job = await this.deps.service.readRender(this.productionId, renderId);
    if (job?.state !== "succeeded") return null;
    const file = this.deps.service.renderFile(this.productionId, renderId, "video.mp4");
    try {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      return { renderId, sha256: hash.digest("hex"), path: file };
    } catch {
      return null;
    }
  }

  private async waitForRender(renderId: string, own: boolean): Promise<{ state: string }> {
    for (;;) {
      const job = await this.deps.service.readRender(this.productionId, renderId);
      if (!job) return { state: "missing" };
      if (job.state === "succeeded" || job.state === "failed" || job.state === "cancelled") return job;
      if (this.deps.signal.aborted) {
        await this.deps.service.cancelRender(this.productionId, renderId);
        throw new Stop("stopped", null);
      }
      if (this.deps.superseded?.()) {
        // One the person asked for is theirs, whatever they changed since.
        if (own && !this.deps.service.renderAskedAgain(renderId)) await this.deps.service.cancelRender(this.productionId, renderId);
        return { state: "superseded" };
      }
      await new Promise((r) => setTimeout(r, this.deps.pollMs ?? RENDER_POLL_MS));
    }
  }
}

/**
 * The document as the given realize operations would leave its timeline, for
 * placing later scenes; never committed. Clip inserts, removals and moves
 * (the ripple that follows a scene's change of length) all count.
 */
function provisional(doc: Production, ops: ProductionOp[]): Production {
  const tracks = doc.timeline.tracks.map((t) => ({ ...t, clips: [...t.clips] }));
  for (const op of ops) {
    if (op.op === "addTrack") tracks.splice(op.index, 0, { ...op.track, clips: [...op.track.clips] } as (typeof tracks)[number]);
    if (op.op === "removeClip") for (const t of tracks) t.clips = t.clips.filter((c) => c.id !== op.clipId) as typeof t.clips;
    if (op.op === "moveClip") {
      for (const t of tracks) t.clips = t.clips.map((c) => (c.id === op.clipId ? { ...c, start: op.start } : c)) as typeof t.clips;
    }
    if (op.op === "insertClip") {
      const t = tracks.find((x) => x.id === op.trackId);
      if (t) (t.clips as unknown[]).push({ ...op.clip, provenance: { by: "system", changeSetId: "provisional" } });
    }
  }
  return { ...doc, timeline: { ...doc.timeline, tracks: tracks as Production["timeline"]["tracks"] } };
}

const scriptLinesOf = (proposal: ScriptProposal): ScriptLineProposal[] => proposal.chapters.flatMap((c) => c.sections).flatMap((s) => s.lines);

/** What the script step's report says of the pictures its writer chose (#513); nothing when there are none. */
function picturesChosen(proposal: ScriptProposal): string {
  const kinds = scriptLinesOf(proposal).flatMap((l) => (l.picture ? [l.picture.kind] : []));
  const count = (kind: LinePicture["kind"], one: string, many: string) => {
    const n = kinds.filter((k) => k === kind).length;
    return n === 0 ? [] : [`${n} ${n === 1 ? one : many}`];
  };
  const parts = [...count("hold", "held frame", "held frames"), ...count("card", "text card", "text cards")];
  return parts.length === 0 ? "" : `, with ${parts.join(" and ")}`;
}

/** How a finding names the person's "Try once more" (#366); the Studio's button resumes the run as it sends that request. */
const TRY_ONCE_MORE = "press Try once more and resume to send the same request once more";

/** What came of a request tried once more, for the finding that keeps it from being sent again (#366). */
function retriedOutcome(outputs: Record<string, string>): string {
  const tried = "this scene's narration was tried once more, as you asked";
  const code = outputs.code ?? "unknown";
  if (outputs.retryOutcome === "unknown") return `${tried}, and the server stopped before its answer came: whether it was charged again is not known`;
  if (outputs.possiblyCharged === "true") return `${tried}, and it ended (${code}) without an answer: it may have been charged again`;
  const charged = Number(outputs.charged ?? "0");
  return `${tried}, and it failed again (${code}) ${charged > 0 ? `after the narration engine charged ${charged} characters for it` : "without a charge"}`;
}

/** What gives a held scene the video's own voice (#584): no change is taken by a scene that is locked or rejected, so only an undo ends that. */
function ownVoiceAgain(scene: Scene): string {
  const undo = "undo until that is taken back, with everything done since, and press Continue";
  if (scene.status === "locked" || scene.status === "rejected") return `a ${scene.status} scene cannot be changed, so to have it narrated again, ${undo}`;
  return `to have it narrated again, ask the assistant for a change to this scene and agree that it is made again, which gives up your edit or mark, or ${undo}`;
}

/** What is said of a scene whose film may have a stretch without a picture, or has none for want of film with one (#581); nothing for a person to decide, as the finished video is checked for it. */
const UNSURE_FILM = {
  unmeasured: "this scene's film could not be checked for black or empty pictures; it is checked again on the next pass",
  blank: "this scene's film may still show a black or empty picture; automatic production looks for other film again on the next pass",
  none: "all the film found for this scene has black or empty pictures in it, so the scene shows the brand background",
} as const;
const unsureFilmFinding = (sceneId: string, why: keyof typeof UNSURE_FILM): Finding => ({ code: why === "unmeasured" ? "film_unmeasured" : "film_blank", severity: "info", sceneId, message: UNSURE_FILM[why] });

/** Render-check findings that say the check could not run, not that the video is wrong. */
const ENVIRONMENT_FINDINGS: ReadonlySet<string> = new Set(["tools_missing", "unreadable_video", "narration_unmeasured", "picture_unmeasured"]);
/** A take whose gain never reaches this (linear, -30 dB) was turned down by the person until it is hardly heard, so the render check does not expect it heard. */
const NARRATION_AUDIBLE_GAIN = 10 ** (-30 / 20);
/** Findings that keep a production from review until they are settled; a person's own decisions are reported but never hold it. */
const HOLDS_READINESS: ReadonlySet<string> = new Set(["editorial_open"]);
/** Whether a finding holds review: the codes above and every material `narration_` finding (#348). */
const holdsReadiness = (f: Finding): boolean => HOLDS_READINESS.has(f.code) || (f.severity === "material" && f.code.startsWith("narration_"));

/**
 * A hold saved before schema 4 (#342) digested the document with its schema
 * version in it, and that code read every older document as schema 3. The
 * same content read as schema 4 still matches such a hold, so a run paused
 * before the upgrade stays paused after it until the person goes on.
 */
function legacyHoldDigest(doc: Production): string {
  return digest({ ...(productionSlice(doc) as Record<string, unknown>), schemaVersion: 3 });
}

/** A scene's clips with their starts relative to the scene's first frame. */
function relativeClips(doc: Production, sceneId: string): Array<{ track: string; clip: Record<string, unknown> }> {
  const first = sceneSpan(doc, sceneId)?.start ?? 0;
  return ownedClips(doc, sceneId).map((o) => ({ track: o.trackId, clip: { ...(clipSlice(o.clip) as Record<string, unknown>), start: o.clip.start - first } }));
}

/**
 * Runs `work` on every item, at most `limit` at once. The first failure stops
 * new work (`stopped` tells work already picked up, so it starts nothing more)
 * and is returned once everything started has settled, so no call is left
 * running unaccounted. It never throws: the caller keeps what finished before
 * it decides what the failure means.
 */
async function eachLimited<T, R>(items: readonly T[], limit: number, work: (item: T, stopped: () => boolean) => Promise<R>): Promise<{ results: R[]; failed: boolean; failure: unknown }> {
  const results: Array<R | undefined> = new Array(items.length);
  let next = 0;
  let failed = false;
  let failure: unknown;
  const stopped = () => failed;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await work(items[i], stopped);
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return { results: results.filter((r): r is R => r !== undefined), failed, failure };
}
