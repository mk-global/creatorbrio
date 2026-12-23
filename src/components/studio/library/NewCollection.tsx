"use client";

/** Create an empty collection (#507); footage is added to it next. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { collectionProblem, collectionRequest, EMPTY_COLLECTION } from "@/lib/video/studio/collection-form";
import { collectionErrorMessage } from "@/lib/video/studio/studio-messages";
import type { SourceCollectionView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";
import { CollectionFields } from "./CollectionFields";
import { Modal, ModalFooter } from "./Modal";

export function NewCollection({ collections, onClose, onCreated, onAddedAway }: { collections: readonly SourceCollectionView[]; onClose: () => void; onCreated: (id: string) => void; onAddedAway: () => void }) {
  const api = useStudioApi();
  const [form, setForm] = useState(EMPTY_COLLECTION);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const problem = collectionProblem(form, collections.map((c) => c.title));
    setError(problem);
    if (problem) return;
    setSending(true);
    try {
      const { id } = await api.createCollection(collectionRequest(form, new Set(collections.map((c) => c.id))));
      if (open.current) onCreated(id);
      // Closed while it was sent, it was created all the same, so the list has to show it.
      else onAddedAway();
    } catch (e) {
      setError(collectionErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
      setSending(false);
    }
  }

  return (
    <Modal title="New collection" description="A series, a film, or any footage used under the same rights." onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-6">
        <CollectionFields value={form} onChange={setForm} />
        <ModalFooter error={error} onCancel={onClose}>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Create collection
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
