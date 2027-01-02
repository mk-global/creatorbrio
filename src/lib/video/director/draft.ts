/**
 * A change of the video while it is put together (#622): each operation is
 * made on a copy, so the next one is worked out from what the ones before it
 * left. Only the result is judged, all of it together: clips may lie over each
 * other on the way, and never at the end.
 */
import { applyOp, OpFailure } from "@/lib/video/production/changes/apply";
import type { ProductionOp } from "@/lib/video/production/changes";
import type { Clip, Production } from "@/types/production";
import { ToolRefusal } from "@/lib/claude-session/read";
import { clipsOf, lengthOf } from "./describe";
import type { LaidLine } from "./parts";
import { slotsOf, type KnownPart } from "./remember";

const MAX_TOLD = 8;
/** So many operations on one clip are fewer as a clip laid anew. */
const WORTH_LAYING = 3;

/** Where a part is, in frames. */
export interface Slot {
  start: number;
  end: number;
}

/** Something of the person's that is no clip or line: what it is called, and how to find it in the video. */
export interface Guarded {
  what: string;
  of: (doc: Production) => unknown;
}

export class Draft {
  readonly doc: Production;
  readonly ops: ProductionOp[] = [];
  /** Those that only keep a clip where it belongs while something else changes: whose the clip is does not matter to them, and does not change. */
  readonly along = new Set<ProductionOp>();
  /** What else of the person's this changes. */
  readonly guarded: Guarded[] = [];
  /** Where each part is while its clips are changed: a part begins where it began, until all of it is moved. */
  readonly slots: Map<string, Slot>;
  /** Parts laid anew, with what they were written as. */
  readonly laid = new Map<string, { input: unknown; title: string }>();
  /** The narrator's lines of the parts in which one was laid. */
  readonly lines = new Map<string, Record<string, LaidLine>>();
  /** Whether it changes clips one by one, which laying their part again would lose. */
  adjusts = false;

  constructor(
    readonly from: Production,
    readonly known: ReadonlyMap<string, KnownPart> = new Map()
  ) {
    this.doc = structuredClone(from);
    this.slots = slotsOf(from, known);
  }

  do(...ops: ProductionOp[]): void {
    for (const op of ops) {
      this.apply(op);
      this.ops.push(op);
    }
  }

  /** Changes of one clip that only goes along with something else. */
  follow(...ops: ProductionOp[]): void {
    for (const op of ops) this.apply(op);
    const first = ops[0];
    if (ops.length >= WORTH_LAYING && "clipId" in first) {
      const { track, clip } = clipsOf(this.doc).find((c) => c.clip.id === first.clipId)!;
      const { provenance: _by, ...bare } = clip;
      void _by;
      ops = [{ op: "removeClip", clipId: clip.id, ripple: false }, { op: "insertClip", trackId: track.id, clip: structuredClone(bare) }];
    }
    for (const op of ops) this.along.add(op);
    this.ops.push(...ops);
  }

  private apply(op: ProductionOp): void {
    try {
      applyOp({ draft: this.doc, changeSet: { id: "draft", baseRevision: this.from.revision, at: this.from.updatedAt, by: "agent", summary: "", ops: [] }, revision: this.from.revision + 1 }, op, op.op);
    } catch (error) {
      if (!(error instanceof OpFailure)) throw error;
      const what = "clipId" in op ? ` of "${op.clipId}"` : "lineId" in op ? ` of "${op.lineId}"` : "";
      throw new ToolRefusal(`Nothing was changed. ${op.op}${what}: ${error.message}.`);
    }
  }

  /** `wanted`, or the next name like it that no clip or line has. */
  freeId(wanted: string): string {
    const taken = new Set([...clipsOf(this.doc).map(({ clip }) => clip.id), ...(this.doc.script?.sections ?? []).flatMap((s) => s.lines.map((l) => l.id))]);
    let id = wanted;
    for (let n = 2; taken.has(id); n++) id = `${wanted}-n${n}`;
    return id;
  }
}

const seconds = (frame: number, doc: Pick<Production, "format">) => (frame / doc.format.fps).toFixed(2);
export const endOf = (clip: { start: number; duration: number }) => clip.start + clip.duration;

/** Clips that lie over each other on a track or begin before the video does, in words. */
export function conflictsIn(doc: Production): string[] {
  const out: string[] = [];
  for (const track of doc.timeline.tracks) {
    let last: Clip | null = null;
    for (const clip of [...(track.clips as Clip[])].sort((a, b) => a.start - b.start)) {
      if (clip.start < 0) out.push(`"${clip.id}" would begin ${seconds(-clip.start, doc)} s before the video does`);
      if (last && endOf(last) > clip.start) {
        const to = Math.min(endOf(last), endOf(clip));
        out.push(`"${last.id}" and "${clip.id}" would lie over each other on ${track.id} at ${seconds(clip.start, doc)}-${seconds(to, doc)} s (frames ${clip.start}-${to})`);
      }
      if (!last || endOf(clip) > endOf(last)) last = clip;
    }
  }
  return out;
}

/** Refuses a result that cannot be, and names what is in the way. */
export function refuseConflicts(doc: Production): void {
  const found = conflictsIn(doc);
  if (found.length === 0) return;
  throw new ToolRefusal(`Nothing was changed. ${found.slice(0, MAX_TOLD).join("; ")}${found.length > MAX_TOLD ? `; and ${found.length - MAX_TOLD} more like these` : ""}. Make room with edit_timeline, or choose another place.`);
}

/** Where no picture is, in frames. */
function darkIn(doc: Production): Array<[number, number]> {
  const seen = doc.timeline.tracks
    .flatMap((t) => (t.kind === "audio" || t.hidden ? [] : (t.clips as Clip[]).filter((c) => c.kind !== "graphics" || c.capability.id === "title.card")))
    .sort((a, b) => a.start - b.start);
  const out: Array<[number, number]> = [];
  let at = 0;
  for (const clip of seen) {
    if (clip.start > at) out.push([at, clip.start]);
    at = Math.max(at, endOf(clip));
  }
  return lengthOf(doc) > at ? [...out, [at, lengthOf(doc)]] : out;
}

/** Stretches without a picture that were not there before, in words: they may be meant. */
export function newlyDark(before: Production, after: Production): string[] {
  const had = darkIn(before).map(([from, to]) => to - from);
  return darkIn(after).flatMap(([from, to]) => {
    const was = had.indexOf(to - from);
    if (was >= 0) return void had.splice(was, 1), [];
    return [`nothing is seen at ${seconds(from, after)}-${seconds(to, after)} s (frames ${from}-${to})`];
  });
}
