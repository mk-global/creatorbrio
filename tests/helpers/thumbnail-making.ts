/** Stand-ins for making thumbnails (#614): Claude's four answers and a video, with no model, browser or film. */
import { ThumbnailFailure, type ThumbnailCall, type ThumbnailCaller } from "@/lib/video/thumbnails/claude";
import type { Sources } from "@/lib/video/thumbnails/make/sources";

export type MakingCall = "think" | "compose" | "review" | "change";
const kindOf = (call: ThumbnailCall): MakingCall => (call.system.includes('"concepts":[{"name"') || call.system.includes('"story":{') ? "think" : call.system.includes('"looked":[') ? "review" : call.system.includes('"variations"') ? "change" : "compose");
export const saidTo = (call: ThumbnailCall): string => call.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");

export interface Director {
  call: ThumbnailCaller;
  calls: { kind: MakingCall; call: ThumbnailCall }[];
  kinds(): MakingCall[];
  /** What is answered instead of the usual; undefined for the usual answer. */
  instead: (kind: MakingCall, call: ThumbnailCall, nth: number) => unknown;
}

const usual = (kind: MakingCall, call: ThumbnailCall): unknown => {
  const words = saidTo(call);
  if (kind === "think") {
    const count = Number(/CONCEPTS ASKED FOR: (\d+)/.exec(words)?.[1]);
    const before = [...words.matchAll(/^- Concept \d+:/gm)].length;
    return { story: { about: "Steel balls and a gap.", interest: "They cannot fit.", audience: "Curious people", feeling: "Wonder" }, concepts: Array.from({ length: count }, (_, i) => ({ name: `Concept ${before + i + 1}`, idea: `Idea ${before + i + 1}`, why: "It is odd", titles: [`Title ${before + i + 1}`, "Another title"], techniques: ["P1"], plan: "Draw a ball.", wishes: [] })), note: "" };
  }
  if (kind === "compose") return { said: "One ball, alone", design: { ground: "#102030", layers: [{ id: "ball", kind: "shape", name: "The ball", shape: "ellipse", fill: "#cccccc", x: 20, y: 20, w: 34, h: 60 }, { id: "words", kind: "text", name: "The words", text: "TOO BIG", font: "Inter", x: 56, y: 10, w: 40, h: 25 }] } };
  if (kind === "review") return { looked: [] };
  return { said: "The ball is larger.", change: [{ id: "ball", set: { w: 51, h: 90 } }], remove: [], add: [], titles: [], variations: [], wishes: [], concepts: null, keep: "" };
};

export function director(): Director {
  const stand: Director = {
    calls: [],
    kinds: () => stand.calls.map((c) => c.kind),
    instead: () => undefined,
    call: async (call, signal, spent) => {
      if (signal.aborted) throw new ThumbnailFailure("stopped", "It was stopped.");
      const kind = kindOf(call);
      stand.calls.push({ kind, call });
      const answer = (await stand.instead(kind, call, stand.calls.filter((c) => c.kind === kind).length)) ?? usual(kind, call);
      if (signal.aborted) throw new ThumbnailFailure("stopped", "It was stopped.");
      spent(0.01);
      if (answer instanceof Error) throw answer;
      return { text: JSON.stringify(answer), costUsd: 0.01 };
    },
  };
  return stand;
}

export const noVideo = (over: Partial<Sources> = {}): Sources => ({ film: null, words: async () => "", finds: null, find: async () => undefined, lessons: async () => [], notes: [], ...over });
