/**
 * The Export dialog's "What this video is made of" (#514), rendered as the
 * server renders it: every part named with its seconds, share and aim, the
 * places to go to, rights apart from the numbers, and its loading and error
 * states, none of which mention stopping an export.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { UsageSection } from "@/components/studio/UsagePanel";
import { UsageReportView } from "@/components/studio/UsageReportView";
import { percentOf, secondsOf } from "@/components/studio/UsageShares";
import type { UsageView } from "@/lib/video/studio/types";
import type { UsageReport } from "@/lib/video/usage/types";

const FPS = 30;
const m = (seconds: number, basis: "measured" | "estimated" = "measured") => ({ frames: seconds * FPS, basis });
const REPORT: UsageReport = {
  fps: FPS,
  durationFrames: 300 * FPS,
  sound: { narrator: m(255), dialogue: m(30), otherSource: m(0), otherSound: m(5), none: m(10) },
  withoutSpeech: m(15),
  overlapFrames: 3 * FPS,
  picture: { dialogue: m(30), moving: m(120, "estimated"), stills: m(90), graphics: m(60), other: m(0), unknown: m(0), black: m(0) },
  sourcePicture: m(240),
  excerpts: { count: 12, distinctUs: 125_000_000, longest: { startFrame: 65 * FPS, endFrame: 105 * FPS, mediaId: "film", clipId: "c4" } },
  quotes: { count: 1, distinctUs: 30_000_000, longest: { startFrame: 200 * FPS, endFrame: 230 * FPS, mediaId: "film", clipId: "q1" } },
  targets: { sound: { narrator: 80, dialogue: 13, withoutSpeech: 7 }, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 } },
  suggestions: [{ kind: "long_quote", text: "The quotation at 3:20 runs 30 s.", action: "Stop at a sentence end.", frame: 212 * FPS, clipId: "q1" }],
  notes: [{ kind: "no_transcript", labels: ["Film one", "Film two", "Film three", "Film four"] }],
};
const RIGHTS = { ok: true as const, internalOnly: true, collections: [{ id: "a", title: "Example Films", basis: "open-licence" as const, licence: "CC BY 4.0", use: "internal-only" as const, credits: ["Example Films, CC BY 4.0"] }] };
const view = (over: Partial<UsageReport> = {}, rights: Extract<UsageView["usage"], { ok: true }>["rights"] = RIGHTS) => ({ productionId: "p", revision: 7, generation: 9, usage: { ok: true as const, report: { ...REPORT, ...over }, rights } });
const nothing = () => undefined;
const show = (v: ReturnType<typeof view>) => renderToStaticMarkup(createElement(UsageReportView, { view: v, onGo: nothing }));
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const section = (over: Partial<Parameters<typeof UsageSection>[0]>) => words(renderToStaticMarkup(createElement(UsageSection, { view: null, error: null, measuring: false, onRetry: nothing, onGo: nothing, ...over })));

describe("what a video is made of", () => {
  it("lists each part with its seconds, its share and the aim beside it", () => {
    const text = words(show(view()));
    expect(text).toContain("5:00 long, measured on revision 7.");
    expect(text).toMatch(/Narrator 255 s 85% 80%/);
    expect(text).toMatch(/The film&#x27;s own words 30 s 10% 13%/);
    expect(text).toMatch(/Without speech, in all 15 s 5% 7%/);
    expect(text).toMatch(/The film, moving without its words about 120 s 40% 25%/);
    expect(text).toMatch(/From the film, in all 240 s 80%/);
    expect(text).toContain("counted as the narrator");
    // Nothing unknown or black in this video, so neither is mentioned.
    expect(text).not.toMatch(/unknown origin|Black/);
    expect(words(show(view({ picture: { ...REPORT.picture, unknown: m(4) } })))).toMatch(/Pictures of unknown origin 4 s 1%/);
  });

  it("shows no aim when the video has none, and hides the bars from a screen reader, which has the tables", () => {
    const markup = show(view({ targets: null }));
    expect(markup).not.toContain("Aim");
    expect(markup.match(/<div aria-hidden="true" class="flex h-3/g)).toHaveLength(2);
    expect(markup.match(/<th scope="row"/g)).toHaveLength(6 + 6);
  });

  it("names the passages, the estimates and what was not known", () => {
    const text = words(show(view()));
    expect(text).toMatch(/12 passages of film on screen, from 125 s of different footage\. The longest runs 40 s, from 1:05 to 1:45\. Go to 1:05/);
    expect(text).toMatch(/1 quotation from the film, from 30 s of different footage\. It runs 30 s/);
    expect(text).toContain("There is no transcript of Film one, Film two and 2 more");
    expect(text).toContain("is an estimate");
  });

  it("keeps rights apart from the numbers and never calls a video safe", () => {
    const text = words(show(view()));
    expect(text).toMatch(/Rights recorded Internal only: not for publishing\. Example Films : open licence, CC BY 4\.0, internal only Example Films, CC BY 4\.0/);
    expect(text).toContain("not a legal check, and they never stop an export");
    expect(text).not.toMatch(/fair use|safe|score|cleared/i);
    expect(words(show(view({}, { ok: false, message: "x" })))).toContain("could not be read");
    expect(words(show(view({}, { ok: true, internalOnly: false, collections: [] })))).toContain("no collection rights apply");
  });

  it("goes to the frame and the clip of a suggestion", () => {
    const onGo = vi.fn();
    for (const button of buttons(UsageReportView({ view: view(), onGo }))) button.props.onClick();
    expect(onGo.mock.calls).toEqual([[65 * FPS, "c4"], [200 * FPS, "q1"], [212 * FPS, "q1"]]);
  });

  it("writes shares and times so that little is never nothing", () => {
    expect([percentOf(0, 900), percentOf(1, 900), percentOf(450, 900), percentOf(0, 0)]).toEqual(["0%", "<1%", "50%", "0%"]);
    expect([secondsOf({ frames: 45, basis: "measured" }, 30), secondsOf({ frames: 1000, basis: "estimated" }, 30)]).toEqual(["1.5 s", "about 33 s"]);
  });
});

describe("the section's states", () => {
  it("says it is measuring, keeps the last numbers meanwhile, and offers to try again after an error", () => {
    expect(section({ measuring: true })).toContain("Measuring this revision");
    expect(section({ measuring: true, view: view() })).toMatch(/Measuring this revision.*Narrator 255 s/);
    const failed = section({ error: "The app did not answer." });
    expect(failed).toContain("The app did not answer. You can still export.");
    expect(failed).toContain("Try again");
  });

  it("says why a revision that cannot be exported is not measured", () => {
    expect(section({ view: { productionId: "p", revision: 7, generation: 9, usage: { ok: false, issues: [] } } })).toContain("cannot be exported yet");
  });
});

/** Every element with a click handler under a rendered element, calling the plain function components on the way. */
function buttons(node: ReactNode): ReactElement<{ onClick(): void }>[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<{ onClick?: () => void; children?: ReactNode }>;
  if (element.props.onClick) return [element as ReactElement<{ onClick(): void }>];
  if (typeof element.type === "function") return buttons((element.type as (props: unknown) => ReactNode)(element.props));
  return buttons(element.props.children);
}
