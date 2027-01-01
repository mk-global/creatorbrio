"use client";

/** The first words of a new conversation with Claude (#634), on Home and above the conversations. */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { workspaceApi } from "@/lib/workspace/client";
import { send } from "@/lib/workspace/projects/client";
import { Composer, type Along } from "./Composer";
import { NEW_DRAFT } from "./withClaude";

/** `item`: something of CreatorBrio's that it is to be about, and for the brand of. What the person adds besides changes no brand: that is the one chosen in the app. */
export function StartConversation({ item, disabled = false }: { item?: string | null; disabled?: boolean }) {
  const { selectedBrand } = useApp();
  const router = useRouter();
  const [along, setAlong] = useState<Along[]>([]);
  const [about, setAbout] = useState<{ id: string; brandId: string | null } | null>(null);
  useEffect(() => {
    if (!item) return;
    const ended = new AbortController();
    workspaceApi.item(item, ended.signal).then(
      (v) => {
        setAlong([{ id: v.item.id, name: v.item.name }]);
        setAbout(v.item);
      },
      () => undefined
    );
    return () => ended.abort();
  }, [item]);
  return (
    <div>
      <Composer
        draft={NEW_DRAFT}
        large
        label="Tell Claude what you want to make"
        placeholder="Tell Claude what you want to reach. Paste a link, add files, or point at something you already have."
        disabled={disabled}
        items={along}
        onItems={setAlong}
        onSend={async ({ text, files, items }) => router.push(`/claude/${encodeURIComponent(await send(null, { text, files, items: items.map((i) => i.id), brandId: (items.some((i) => i.id === about?.id) && about?.brandId) || (selectedBrand?.id ?? null) }))}`)}
      />
      <p className="mt-2 pl-1 text-[13px] text-graphite">Your words, and what Claude opens here to do the work, go to Claude on your plan. Nothing is published, bought or deleted.</p>
    </div>
  );
}
