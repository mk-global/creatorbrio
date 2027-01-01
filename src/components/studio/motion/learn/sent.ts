/**
 * What the page says of what a request sends of a studied video: small pictures
 * to Claude (#529), or for a video on the web its address to Gemini (#530). It
 * stands beside every button that sends some; the privacy notes in Settings and
 * the README say the same in general.
 */
import { learnCalls, SEARCH_WORKS_CALLS } from "@/lib/video/motion/reference-types";
import { RESEARCH_LIMITS, researchCalls, researchWatches } from "@/lib/video/motion/research-types";

export const COMPARED = "Very small grey pictures of the original go to Claude too, to compare the two.";
/** For a graphic by itself, whose video may have been forgotten or moved since. */
export const COMPARED_IF_THERE = "It was learned from a video: if that is still there, very small grey pictures of it go to Claude too, to compare the two.";
export const STUDIED = "Small pictures of these seconds are sent to Claude, in one call on your subscription.";

/** Of a video on the web. */
const GOOGLE = "On Gemini's free plan, Google may use what it is sent to improve its products.";
export const WATCHED = `Google's Gemini watches these seconds on YouTube. It is sent the video's address, what you write here and what it saw there before. ${GOOGLE}`;
export const watchedAgain = `Asked again, the video's address, what you asked for and what it saw there before go to Google's Gemini again. ${GOOGLE}`;

const TOLD = "Claude is told the names and descriptions of what your library has, to make nothing twice.";
const WORKS = ` Up to ${SEARCH_WORKS_CALLS} more calls then find out what your videos can use the described techniques for.`;
const LONG = "There is no total, so learning everything from a long video can use much of your plan. What is done is kept, and you can go on when the plan resets.";
/**
 * What learning from a whole video, or going on with it, sends (#608).
 * `seconds`: how long it is while it was not looked through yet, null once it
 * was, for it is never looked through again. `making`: how many techniques are
 * to be made, null while nobody knows.
 */
export function learnSends(web: boolean, seconds: number | null, making: number | null): string {
  const about = learnCalls(making ?? 0, seconds);
  const look = web
    ? `Google's Gemini watches the ${seconds === null ? "seconds of each technique" : "video"} on YouTube, in one request${seconds === null ? " for each" : " and one more for each technique"}, asked again when it is overloaded. It is sent the video's address and what it saw there before. ${GOOGLE} Claude makes the templates on your subscription, several in one call.`
    : seconds === null
      ? "The video is not looked through again. Small pictures of the seconds that show each technique are sent to Claude on your subscription, several techniques in one call."
      : "Small pictures of the whole video are sent to Claude on your subscription. That is done once for each video; what is asked of it later starts from there.";
  const calls = web ? "" : making === null ? (about === 0 ? " What is made takes about two calls for every three techniques." : ` That takes about ${about} calls, and what is then made about two for every three techniques.`) : ` About ${about} ${about === 1 ? "call" : "calls"} in all.`;
  return `${look}${calls}${WORKS} ${TOLD}${making === null ? ` ${LONG}` : ""}`;
}

/** For a search told of outside its video's own page, where how far it got is not known. */
export const LEARNED_AGAIN = (web: boolean): string => `It goes on from what is kept. ${web ? `Google's Gemini is sent the video's address again. ${GOOGLE}` : "Small pictures of the video are sent to Claude on your subscription, several techniques in one call."}`;

export const researched = (count: number): string =>
  `Claude searches the web for your subject, chooses, and makes the graphics, in at most ${researchCalls(count)} calls on your subscription. It is told the names and descriptions of your graphics, to make none twice. YouTube is asked for the title and channel of the videos found. Google's Gemini watches up to ${RESEARCH_LIMITS.videos} videos on YouTube, in at most ${researchWatches(count)} requests, asked again when it is overloaded, and is sent only their addresses, the seconds to look at and what it saw there before. ${GOOGLE}`;
