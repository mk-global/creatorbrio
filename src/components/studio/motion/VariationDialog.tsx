"use client";

/** Makes a variation of a graphic (#528): at once in a brand's colours and type, or with the designer when it should differ in more than that. */
import { useId, useState } from "react";
import { Loader2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import type { GraphicView, MotionJob } from "@/lib/video/motion/library-types";
import { Modal, ModalFooter } from "../library/Modal";
import { useStudioApi } from "../workspace";
import type { MotionByHandState } from "./MotionFields";
import { problemOf } from "./useMotion";
import { COMPARED_IF_THERE } from "./learn/sent";

export function VariationDialog({ graphic, byHand, beforeAsking, onClose, onMade, onAsked }: { graphic: GraphicView; byHand: MotionByHandState | null; beforeAsking: () => Promise<boolean>; onClose: () => void; onMade: (id: string) => void; onAsked: (job: MotionJob) => void }) {
  const api = useStudioApi();
  const { brands } = useApp();
  const id = useId();
  const [brandId, setBrandId] = useState("");
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asks = words.trim() !== "";

  const make = async () => {
    setSending(true);
    setError(null);
    try {
      // The designer starts from the graphic as it is stored.
      if (asks && !(await beforeAsking())) {
        setError("What you set by hand could not be saved, so nothing was asked for yet.");
        setSending(false);
        return;
      }
      if (asks) onAsked(await api.startMotionJob({ kind: "variation", instruction: words, graphicId: graphic.id, brandId: brandId || null }));
      else onMade((await api.copyMotionGraphic({ copyOf: graphic.id, brandId: brandId || null, ...(byHand ? { content: byHand } : {}) })).id);
    } catch (e) {
      setError(problemOf(e));
      setSending(false);
    }
  };

  return (
    <Modal title="Make a variation" description="A graphic of its own that starts from this one. This one does not change." onClose={onClose} width={560}>
      <form
        className="mt-5 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!sending) void make();
        }}
      >
        <div>
          <label htmlFor={`${id}-brand`} className="mb-1.5 block text-[14px] font-medium text-ink">
            For
          </label>
          <select id={`${id}-brand`} value={brandId} onChange={(e) => setBrandId(e.target.value)} className="field">
            <option value="">No brand in particular: keep its look</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}: in its colours and type
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-words`} className="mb-1.5 block text-[14px] font-medium text-ink">
            What should be different? <span className="font-normal text-graphite">(optional)</span>
          </label>
          <textarea id={`${id}-words`} rows={3} maxLength={2000} value={words} onChange={(e) => setWords(e.target.value)} placeholder="Softer shapes and a slower, calmer entrance." className="field" />
          <p className="mt-1.5 text-[13px] text-graphite">{asks ? `The designer makes it, which takes a minute or two. You can carry on meanwhile.${byHand ? " What you set by hand is saved to this graphic first." : ""}${graphic.learnedFrom && !graphic.learnedFrom.web ? ` ${COMPARED_IF_THERE}` : ""}` : "Without words it is ready at once."}</p>
        </div>
        <ModalFooter error={error} onCancel={onClose}>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Make the variation
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
