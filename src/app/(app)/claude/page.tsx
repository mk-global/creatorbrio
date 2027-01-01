import type { Metadata } from "next";

import { ConversationList } from "@/components/claude/ConversationList";
import { StartConversation } from "@/components/claude/StartConversation";

export const metadata: Metadata = { title: "Claude - CreatorBrio" };

/** Every conversation with Claude, and a new one (#634). `?item=` begins it about something CreatorBrio has. */
export default async function ClaudePage({ searchParams }: { searchParams: Promise<{ item?: string | string[] }> }) {
  const { item } = await searchParams;
  return (
    <div>
      <h1 className="type-title">Work with Claude</h1>
      <p className="mt-2 max-w-[64ch] text-graphite">Claude knows everything CreatorBrio keeps, looks things up, makes and changes work, and saves it where you can see and edit it.</p>
      <div className="mt-6 max-w-[860px]">
        <StartConversation item={typeof item === "string" ? item : null} />
      </div>
      <section aria-labelledby="conversations" className="mt-12 max-w-[860px]">
        <h2 id="conversations" className="type-section mb-4">Conversations</h2>
        <ConversationList />
      </section>
    </div>
  );
}
