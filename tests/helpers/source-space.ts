/** The fixture library with one moment that is seen, where nobody speaks for a while, and one passage that may be quoted. */
import { noteText, type SeenMoment } from "@/lib/video/autopilot/seen";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./source-library-fixture";
import { storedMoment } from "./understanding-fixtures";

const library = createSourceLibrary(fixtureSnapshot());
const CLIP = FIXTURE_MEDIA.clip;
const COLLECTION = FIXTURE_COLLECTIONS.shorts;
/** The fourth shot, from 12 to 16 seconds: a line ends at 13.7 s and the rest is quiet. */
const moment = storedMoment(library.analysis(CLIP)!.shots, 1, 3, 3, { seen: "She waits at the door and nobody answers.", pictures: [{ atUs: 15_000_000, shows: "her hand on the door", use: [], means: "" }] });
const seen: SeenMoment = { mediaId: CLIP, moment, note: noteText(moment) };
const quote = "Open the door, Theo.";
const passages = [{ claimId: "claim-door", passages: [{ quote, span: library.resolveChunkQuote(library.researchDocuments(COLLECTION)[0].id, quote)! }] }, { claimId: "claim-look", passages: [] }];

export const FOOTAGE = { library, CLIP, COLLECTION, seen, passages };
