"use client";

/** One document or picture on a page of its own (#630), which the person can also delete. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, MessagesSquare, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { withClaude } from "@/components/claude/withClaude";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { workspaceApi, type ItemView } from "@/lib/workspace/client";
import { writeDraft } from "./drafts";
import { ItemPane } from "./ItemPane";
import { useFresh } from "./useFresh";

export function KeptItem({ id }: { id: string }) {
  const { toast } = useApp();
  const router = useRouter();
  const fresh = useFresh();
  const [deleting, setDeleting] = useState<ItemView["item"] | null>(null);
  const remove = async () => {
    try {
      await workspaceApi.remove(id);
      writeDraft(id, "");
      toast("Deleted");
      router.replace("/projects/documents");
    } catch (error) {
      toast(error instanceof Error ? error.message : "That didn't work. Try again.", { tone: "alert" });
    }
  };
  return (
    <div className="flex min-h-[calc(100dvh-160px)] flex-col">
      <Link href="/projects/documents" className="btn btn-ghost btn-sm -ml-2 self-start">
        <ArrowLeft className="size-4" aria-hidden="true" /> Documents and pictures
      </Link>
      <div className="mt-4 flex flex-1 flex-col rounded-[14px] bg-sheet p-4 shadow-[inset_0_0_0_1px_var(--color-rule)] sm:p-6">
        <ItemPane
          key={id}
          id={id}
          version={fresh}
          heading="h1"
          actions={(item) => (
            <>
              <Link href={withClaude(item.id)} className="btn btn-ghost btn-sm">
                <MessagesSquare className="size-4" aria-hidden="true" /> Work on it with Claude
              </Link>
              {item.deletable && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleting(item)}>
                  <Trash2 className="size-4" aria-hidden="true" /> Delete
                </button>
              )}
            </>
          )}
        />
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete “${deleting?.name ?? ""}”?`}
        description={deleting?.kind === "picture" ? "It is taken out of your pictures. Slides and thumbnails that use it keep it. This can't be undone." : "It is deleted with all its versions. This can't be undone."}
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={() => void remove()}
      />
    </div>
  );
}
