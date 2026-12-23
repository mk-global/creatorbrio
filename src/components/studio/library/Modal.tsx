"use client";

/**
 * Media Library's dialog (#507), dressed as the app's confirmation: a title,
 * what is inside, and focus returned to what opened it.
 */
import * as Dialog from "@radix-ui/react-dialog";
import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Modal({ title, description, onClose, width = 640, children }: { title: string; description?: string; onClose: () => void; width?: number; children: ReactNode }) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay data-oc-overlay className="fixed inset-0 z-[60] bg-ink/35" />
        <Dialog.Content
          data-oc-dialog
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(e) => {
            const el = opener.current;
            if (el?.isConnected) {
              e.preventDefault();
              el.focus();
            }
          }}
          style={{ maxWidth: width }}
          className="fixed top-1/2 left-1/2 z-[61] max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-[14px] bg-sheet p-5 shadow-[0_24px_60px_-20px_color-mix(in_srgb,var(--color-ink)_50%,transparent)] sm:p-6"
        >
          <div className="flex items-start gap-4">
            <Dialog.Title className="type-section min-w-0 flex-1 break-words">{title}</Dialog.Title>
            <Dialog.Close className="btn btn-ghost btn-sm btn-icon -mt-1 -mr-2 shrink-0" aria-label="Close">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          {description && <Dialog.Description className="mt-2 text-[14.5px] text-graphite">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A form's outcome and buttons, kept in view while a long form scrolls behind them. */
export function ModalFooter({ error, cancelLabel = "Cancel", onCancel, children }: { error: string | null; cancelLabel?: string; onCancel: () => void; children: ReactNode }) {
  return (
    <div className="sticky -bottom-5 -mx-5 mt-6 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-rule bg-sheet px-5 py-4 sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:px-6">
      {error && (
        <p role="alert" className="min-w-0 flex-1 basis-[220px] text-[14px] text-alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-quiet" onClick={onCancel}>
        {cancelLabel}
      </button>
      {children}
    </div>
  );
}
