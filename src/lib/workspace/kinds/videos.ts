/** Videos being made or finished. Their store is the production store (`src/lib/video/production/store/`); they are only read here. */
import type { Production } from "@/types/production";
import { item, type KindOf } from "../types";

const seconds = (frames: number, doc: Production): string => `${(frames / doc.format.fps).toFixed(1)} s`;

export const videos: KindOf = {
  kind: "video",
  what: "Videos being made or finished here: what each is about, its script and its scenes.",
  async stamp(ctx) {
    const listed = await ctx.store.list();
    return listed.status === "ok" ? listed.productions.map((p) => `${p.productionId} ${p.status === "ok" ? p.generation : p.status}`).join("\n") : "unreadable";
  },
  async items(ctx) {
    const listed = await ctx.store.list();
    if (listed.status !== "ok") throw new Error("productions_unreadable");
    const loaded = await Promise.all(listed.productions.filter((p) => p.status === "ok").map((p) => ctx.store.load(p.productionId)));
    return loaded.flatMap((l) => {
      if (l.status !== "ok") return [];
      const doc = l.state.history.current;
      const lines = doc.script?.sections.flatMap((s) => s.lines.map((line) => line.text)) ?? [];
      return [item("video", doc.id, { name: doc.name, note: `${doc.stage}. ${doc.brief.objective?.value ?? ""}`, text: lines.join(" "), brandId: doc.brandId, at: doc.updatedAt })];
    });
  },
  async open({ ctx }, id) {
    const loaded = await ctx.store.load(id);
    if (loaded.status !== "ok") return null;
    const doc = loaded.state.history.current;
    const lines = new Map(doc.script?.sections.flatMap((s) => s.lines.map((l) => [l.id, l] as const)) ?? []);
    const renders = await ctx.renders.list(id).catch(() => []);
    return {
      name: doc.name,
      text: [
        `stage: ${doc.stage}, revision ${doc.revision}, ${doc.format.width} by ${doc.format.height}, brand:${doc.brandId}`,
        `asked for: ${doc.brief.objective?.value ?? "nothing written"}`,
        `length wanted: ${doc.brief.targetDurationMs.min / 1000} to ${doc.brief.targetDurationMs.max / 1000} s; now ${seconds(Math.max(0, ...doc.timeline.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration))), doc)}`,
        `made into a file ${renders.length} ${renders.length === 1 ? "time" : "times"}`,
        "",
        ...(doc.storyboard?.scenes.map((s) => `--- ${s.id} "${s.title}"\n${s.scriptLineIds.map((l) => lines.get(l)).filter((l) => l !== undefined).map((l) => `${l.speaker}: ${l.text}`).join("\n")}`) ?? [...lines.values()].map((l) => `${l.speaker}: ${l.text}`)),
      ].join("\n"),
    };
  },
};
