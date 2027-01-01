import type { Metadata } from "next";

import { ConversationScreen } from "@/components/claude/ConversationScreen";

export const metadata: Metadata = { title: "Claude - CreatorBrio" };

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ConversationScreen key={id} id={id} />;
}
