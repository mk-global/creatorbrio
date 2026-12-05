/**
 * In CI, the tools the video media, render, overlay and Studio tests need are
 * present, so those tests run instead of skipping (#142).
 *
 * Each of those suites skips, saying why, when FFmpeg, a browser Puppeteer
 * can launch, or the production build is missing, which keeps a developer's
 * run usable on a computer without them. In CI a skip would hide that the
 * Linux path was never exercised, so this file fails the run there instead.
 * It checks the very conditions the suites skip on, so a pass here means they
 * ran. The VideoToolbox HDR cases are macOS-only by design and stay out.
 *
 * The workflow installs FFmpeg; `tests/global-setup.ts` names the runner's
 * Chrome for Puppeteer and builds the app.
 */
import { describe, expect, it } from "vitest";

import { chromeExecutable } from "@/lib/video/render/chrome";
import { inCi } from "./helpers/app-browser";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { chromiumPath } from "./helpers/native-pdf";
import { builtAppMissing } from "./helpers/studio-app";

describe.runIf(inCi)("CI has what the video tests need (#142)", () => {
  it("has FFmpeg and ffprobe", () => {
    expect(FFMPEG_MISSING, "install the distribution's ffmpeg package in the workflow").toBeNull();
  });

  it("has a browser the render pipeline launches", () => {
    expect(chromeExecutable(), "PUPPETEER_EXECUTABLE_PATH should name the runner's Chrome").not.toBeNull();
  });

  it("has a browser the Studio and overlay tests launch", () => {
    expect(chromiumPath(), "PUPPETEER_EXECUTABLE_PATH should name the runner's Chrome").not.toBeNull();
  });

  it("has a current production build for the built-app tests", () => {
    expect(builtAppMissing()).toBeNull();
  });
});
