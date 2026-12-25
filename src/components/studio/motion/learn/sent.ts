/**
 * What the page says of the pictures of a studied video that a request sends to
 * Claude (#529). It stands beside every button that sends some; the privacy
 * notes in Settings and the README say the same in general.
 */
export const COMPARED = "Very small grey pictures of the original go to Claude too, to compare the two.";
/** For a graphic by itself, whose video may have been forgotten or moved since. */
export const COMPARED_IF_THERE = "It was learned from a video: if that is still there, very small grey pictures of it go to Claude too, to compare the two.";
export const STUDIED = "Small pictures of these seconds are sent to Claude, in one call on your subscription.";
export const lookedThrough = (calls: number): string => `Small pictures of the video are sent to Claude, in at most ${calls} calls on your subscription.`;
