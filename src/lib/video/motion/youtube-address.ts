/** The one address a video is known by; with a moment, one that opens there. */
export const addressOf = (videoId: string, atUs?: number): string => `https://www.youtube.com/watch?v=${videoId}${atUs ? `&t=${Math.floor(atUs / 1e6)}s` : ""}`;
