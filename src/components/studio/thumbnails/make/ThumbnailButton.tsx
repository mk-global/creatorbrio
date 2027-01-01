"use client";

/** From a finished video to its thumbnails (#614): the ones it has, or new ones made of what is known of it already. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Image as ImageIcon, Loader2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { makingCalls } from "@/lib/video/studio/making";
import { problemOf } from "../../motion/useMotion";
import { useStudioApi } from "../../workspace";

export function ThumbnailButton({ productionId, className = "btn btn-quiet btn-sm" }: { productionId: string; className?: string }) {
  const api = useStudioApi();
  const { push } = useRouter();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    const calls = makingCalls(api);
    try {
      const there = (await calls.list()).projects.find((p) => p.productionId === productionId);
      const id = there?.id ?? (await calls.work((await calls.begin({ productionId })).id, { action: "make" })).id;
      push(`/studio?section=thumbnails&project=${encodeURIComponent(id)}`);
    } catch (e) {
      toast(problemOf(e));
      setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={busy} onClick={() => void open()}>
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ImageIcon className="size-4" aria-hidden />}
      Thumbnail and title
    </button>
  );
}
