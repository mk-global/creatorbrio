"use client";

/**
 * The thumbnail where people will meet it (#614): among real ones of the
 * library, at the sizes YouTube shows on a phone, a computer and beside a
 * video. It is there to look at: nothing is scored.
 */
import { useMemo, useState } from "react";
import { Shuffle } from "lucide-react";

import { cn } from "@/lib/utils";
import type { Design } from "@/lib/video/thumbnails/make/design";
import type { ThumbnailReference } from "@/lib/video/thumbnails/types";
import { nameOf, pictureOf } from "@/lib/video/studio/thumbnails";
import { Modal } from "../../library/Modal";
import { Segments } from "./controls";
import { DesignView } from "./DesignView";

type Where = "phone" | "computer" | "beside";
const LENGTHS = ["12:34", "8:07", "21:50", "15:19", "9:42", "31:06"];

export interface Mine {
  id: string;
  design: Design;
  title: string;
}

export function FeedPreview({ mine, chosen, channel, references, onClose }: { mine: readonly Mine[]; chosen: string; channel: string; references: readonly ThumbnailReference[]; onClose: () => void }) {
  const [beside, setBeside] = useState<"others" | "mine">("others");
  const [where, setWhere] = useState<Where>("phone");
  const [dark, setDark] = useState(false);
  const [turn, setTurn] = useState(0);
  const others = useMemo(() => {
    const usable = references.filter((r) => r.kind === "published" && r.videoId && r.title && r.verdict !== "discarded");
    // Another handful for each turn, the same one while it is looked at.
    const step = 7;
    return Array.from({ length: Math.min(5, usable.length) }, (_, i) => usable[(turn * 5 + i * step + i) % usable.length]).filter((r, i, all) => all.indexOf(r) === i);
  }, [references, turn]);
  const [large, columns] = where === "phone" ? [true, "grid-cols-1 max-w-[390px]"] : where === "computer" ? [true, "grid-cols-2 sm:grid-cols-3"] : [false, "grid-cols-1 max-w-[402px]"];
  const own = (m: Mine) => (
    <Card key={m.id} beside={!large} length={LENGTHS[0]} title={m.title || "Your title"} channel={channel} dark={dark}>
      <DesignView design={m.design} label="Your thumbnail" />
    </Card>
  );
  const shown = mine.find((m) => m.id === chosen) ?? mine[0];
  const cards = others.map((r, i) => (
    <Card key={r.id} beside={!large} length={LENGTHS[i + 1]} title={nameOf(r)} channel={r.channel ?? ""} dark={dark}>
      {/* eslint-disable-next-line @next/next/no-img-element -- YouTube's own picture at its own address */}
      <img src={pictureOf(r)} alt="" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" />
    </Card>
  ));
  // Not the first one: it has to be found among the others.
  cards.splice(Math.min(1, cards.length), 0, own(shown));
  return (
    <Modal title="As viewers see it" description="Look away, look back: is yours the one you see, and do you know what it is about?" onClose={onClose} width={1080}>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Segments label="Where" value={where} onChange={setWhere} options={[["phone", "On a phone"], ["computer", "On a computer"], ["beside", "Beside a video"]]} />
        <Segments label="Light or dark" value={dark ? "dark" : "light"} onChange={(v) => setDark(v === "dark")} options={[["light", "Light"], ["dark", "Dark"]]} />
        {mine.length > 1 && <Segments label="Beside" value={beside} onChange={setBeside} options={[["others", "Among others"], ["mine", "All of mine"]]} />}
        {beside === "others" && references.length > 5 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTurn(turn + 1)}>
            <Shuffle className="size-4" aria-hidden />
            Other neighbours
          </button>
        )}
      </div>
      <div className={cn("mt-4 rounded-[14px] p-4 sm:p-6", dark ? "bg-[#0f0f0f]" : "bg-[#ffffff] shadow-[inset_0_0_0_1px_var(--color-rule)]")}>
        <div className={cn("mx-auto grid gap-x-4", large ? "gap-y-7" : "gap-y-2", columns)}>{beside === "mine" ? mine.map(own) : cards}</div>
      </div>
      {beside === "others" && others.length === 0 && <p className="mt-3 text-[14px] text-graphite">Thumbnails your library learned from are shown around it. It has none yet.</p>}
    </Modal>
  );
}

/** As YouTube lays a video out, so its own colours are used here and not the app's. */
function Card({ beside, length, title, channel, dark, children }: { beside: boolean; length: string; title: string; channel: string; dark: boolean; children: React.ReactNode }) {
  const [strong, quiet] = dark ? ["text-[#f1f1f1]", "text-[#aaaaaa]"] : ["text-[#0f0f0f]", "text-[#606060]"];
  return (
    <div className={beside ? "flex gap-2" : undefined}>
      <div className={cn("relative overflow-hidden", beside ? "w-[168px] shrink-0 self-start rounded-[8px]" : "rounded-[12px]")}>
        {children}
        <span className="absolute right-1.5 bottom-1.5 rounded-[4px] bg-black/80 px-1 py-0.5 text-[12px] leading-none font-medium text-white">{length}</span>
      </div>
      <div className={beside ? "min-w-0" : "mt-3 flex gap-3"}>
        {!beside && <span className={cn("size-9 shrink-0 rounded-full", dark ? "bg-[#303030]" : "bg-[#e5e5e5]")} aria-hidden />}
        <div className="min-w-0">
          <p className={cn("line-clamp-2 font-medium", beside ? "text-[14px] leading-[20px]" : "text-[16px] leading-[22px]", strong)}>{title}</p>
          <p className={cn("mt-1 truncate text-[12px]", quiet)}>{channel}</p>
        </div>
      </div>
    </div>
  );
}
