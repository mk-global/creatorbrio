import type { NextConfig } from "next";

/**
 * The app's Content-Security-Policy, with the font sources a page may use.
 *
 * `frame-ancestors 'self'` lets no other site frame a page. The Video Studio
 * has no credential: its own page's requests are the person (#493), and a
 * frame of it on another site would send the same requests, so another site
 * could click its buttons through the frame. The app frames none of its own
 * pages (its iframes are `srcdoc` previews), so nothing else is affected.
 *
 * The one other site a page may frame is YouTube's player without cookies,
 * where the Studio plays a public video that is studied (#530). Every page
 * allows it, because moving to the Studio inside the app keeps the policy of
 * the page that was opened first.
 */
export function contentSecurityPolicy(fontSources: readonly string[]): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    `font-src ${fontSources.join(" ")}`,
    "img-src 'self' data: blob: https:",
    "frame-src 'self' blob: https://www.youtube-nocookie.com",
    "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
    "frame-ancestors 'self'",
  ].join("; ");
}

/**
 * Slide previews (#249) are `<iframe sandbox="" srcdoc>` documents, which
 * inherit the page's policy, and carry their fonts as `data:` URLs from the
 * preview font route, so every page allows `data:` fonts.
 */
export const APP_FONT_SOURCES = ["'self'", "https://fonts.gstatic.com", "data:"] as const;

/**
 * The Video Studio page (#150) shows the caption and graphics overlay in an
 * `<iframe sandbox="" srcdoc>`, which inherits this page's policy; the overlay
 * carries its bundled fonts as `data:` URLs. It had its own rule when only it
 * allowed `data:` fonts; since #249 every page does, and the Studio rule sends
 * the same policy. The two rules match disjoint paths: two policies on one
 * response would both apply, so the Studio rule could not widen anything.
 */
export const STUDIO_FONT_SOURCES = APP_FONT_SOURCES;

/** Every path except `/studio` and below it. */
export const APP_PAGES_SOURCE = "/((?!studio(?:/|$)).*)";
export const STUDIO_PAGES_SOURCE = "/studio/:path*";

const nextConfig: NextConfig = {
  // The development indicator would sit over the app shell in every corner
  // (the sidebar footer, the editor rail's Settings button, the phone tab bar
  // or the headers), and people run CreatorBrio with `npm run dev`. Off, Next.js
  // still shows compile and runtime errors (#177).
  devIndicators: false,
  serverExternalPackages: ["sharp", "archiver", "puppeteer"],
  async headers() {
    return [
      { source: APP_PAGES_SOURCE, headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy(APP_FONT_SOURCES) }] },
      { source: STUDIO_PAGES_SOURCE, headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy(STUDIO_FONT_SOURCES) }] },
    ];
  },
};

export default nextConfig;
