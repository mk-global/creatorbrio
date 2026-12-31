"use client";

import { useState } from "react";

import { MAKE_LIMITS } from "@/lib/video/thumbnails/make/project";
import { Modal, ModalFooter } from "../../library/Modal";
import { Choice } from "../parts";

/** Concepts for a project, its first or more of them (#614). */
export function MoreIdeas({ first, onClose, onMake, onEmpty }: { first: boolean; onClose: () => void; onMake: (count: number, words: string) => void; onEmpty: () => void }) {
  const [words, setWords] = useState("");
  const [count, setCount] = useState("3");
  return (
    <Modal title={first ? "Make concepts" : "More ideas"} description={first ? "Different reasons to click, each with titles." : "Other reasons to click than the ones you have."} onClose={onClose} width={560}>
      <label className="mt-4 block text-[14px] font-semibold text-ink">
        What should they be like?
        <span className="font-normal text-graphite"> (optional)</span>
        <textarea rows={3} maxLength={MAKE_LIMITS.ask} value={words} onChange={(e) => setWords(e.target.value)} placeholder="No faces. Something about the money." className="field mt-1.5 !font-normal" />
      </label>
      <label className="mt-3 flex items-center gap-2 text-[14px] text-graphite">
        How many
        <Choice label="How many" value={count} onChange={setCount} options={Array.from({ length: MAKE_LIMITS.most }, (_, i) => [String(i + 1), String(i + 1)])} />
      </label>
      <button type="button" className="mt-4 text-[14px] font-medium text-graphite underline underline-offset-4 hover:text-ink" onClick={onEmpty}>
        Or make one yourself, from an empty picture
      </button>
      <ModalFooter error={null} onCancel={onClose}>
        <button type="button" className="btn btn-primary" onClick={() => onMake(Number(count), words.trim())}>
          Make them
        </button>
      </ModalFooter>
    </Modal>
  );
}

export function NameDialog({ title, description, initial, confirm, onClose, onName }: { title: string; description: string; initial: string; confirm: string; onClose: () => void; onName: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} description={description} onClose={onClose} width={480}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onName(name.trim());
        }}
      >
        <label className="mt-4 block text-[14px] font-semibold text-ink">
          Name
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="field mt-1.5 !font-normal" />
        </label>
        <ModalFooter error={null} onCancel={onClose}>
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            {confirm}
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
