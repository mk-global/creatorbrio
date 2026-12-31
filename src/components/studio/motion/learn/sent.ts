/**
 * What the page says of what a request sends of a studied video: small pictures
 * to Claude (#529), or for a video on the web its address to Gemini (#530). It
 * stands beside every button that sends some; the privacy notes in Settings and
 * the README say the same in general.
 */
import { CALLS_FOR_EACH, makeCalls, mostCalls, watchCalls } from "@/lib/video/motion/reference-types";
import { RESEARCH_LIMITS, researchCalls, researchWatches } from "@/lib/video/motion/research-types";

export const COMPARED = "Very small grey pictures of the original go to Claude too, to compare the two.";
/** For a graphic by itself, whose video may have been forgotten or moved since. */
export const COMPARED_IF_THERE = "It was learned from a video: if that is still there, very small grey pictures of it go to Claude too, to compare the two.";
export const STUDIED = "Small pictures of these seconds are sent to Claude, in one call on your subscription.";
export const lookedThrough = (calls: number): string => `Small pictures of the video are sent to Claude, in at most ${calls} calls on your subscription.`;

/** Of a video on the web. */
const GOOGLE = "On Gemini's free plan, Google may use what it is sent to improve its products.";
export const WATCHED = `Google's Gemini watches these seconds on YouTube. It is sent the video's address, what you write here and what it saw there before. ${GOOGLE}`;
export const watchedAgain = `Asked again, the video's address, what you asked for and what it saw there before go to Google's Gemini again. ${GOOGLE}`;
/** `left`: how many graphics are still to be made. */
export const webLookedThrough = (left: number, looked = false): string =>
  `Google's Gemini watches the video on YouTube, in at most ${watchCalls(left, looked)} requests, asked again when it is overloaded. It is sent the video's address, what you write here and what it saw there before. ${GOOGLE} Claude makes the graphics, in at most ${makeCalls(left)} calls on your subscription.`;

const NONE_TWICE = "Claude is told the names and descriptions of your graphics, to make none twice.";
/**
 * Looking for every graphic of a video, or going on with it (#606): how much it
 * takes follows from the video, and no total is set. `left` is how many were
 * found and are still to be made, null while the video is not looked through.
 */
export function allLookedThrough(web: boolean, left: number | null = null): string {
  if (left !== null)
    return web
      ? `Google's Gemini watches the seconds of each on YouTube, in at most ${watchCalls(left, true)} requests, asked again when it is overloaded. It is sent the video's address, what you write here and what it saw there before. ${GOOGLE} Claude makes the graphics, in at most ${left * (CALLS_FOR_EACH - 1)} calls on your subscription. ${NONE_TWICE}`
      : `Small pictures of the seconds that hold them are sent to Claude, in at most ${left * CALLS_FOR_EACH} calls on your subscription. ${NONE_TWICE}`;
  const total = "There is no total, so a long video can use much of your plan; what is done is kept, and you can go on when the plan resets.";
  return web
    ? `Google's Gemini watches the video on YouTube, in one request and one more for each graphic found, asked again when it is overloaded. It is sent the video's address, what you write here and what it saw there before. ${GOOGLE} Claude makes each graphic, in at most ${CALLS_FOR_EACH - 1} calls on your subscription. ${NONE_TWICE} ${total}`
    : `Small pictures of the whole video are sent to Claude on your subscription: at least one call for every six minutes of it, and at most ${CALLS_FOR_EACH} for each graphic found. ${NONE_TWICE} ${total}`;
}

/** What looking through a video, or going on with it, sends; `count` is null for every graphic in it. */
export const searchSends = (web: boolean, count: number | null): string => (count === null ? allLookedThrough(web) : web ? webLookedThrough(count) : lookedThrough(mostCalls(count)));

export const researched = (count: number): string =>
  `Claude searches the web for your subject, chooses, and makes the graphics, in at most ${researchCalls(count)} calls on your subscription. It is told the names and descriptions of your graphics, to make none twice. YouTube is asked for the title and channel of the videos found. Google's Gemini watches up to ${RESEARCH_LIMITS.videos} videos on YouTube, in at most ${researchWatches(count)} requests, asked again when it is overloaded, and is sent only their addresses, the seconds to look at and what it saw there before. ${GOOGLE}`;
