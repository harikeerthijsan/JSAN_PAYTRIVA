"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { TriangleAlert, X } from "lucide-react";

export type ConfirmOptions = {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive actions (deactivate, remove, cancel) use a red confirm button. */
  danger?: boolean;
};

type Pending = ConfirmOptions & { resolve: (confirmed: boolean) => void };

/**
 * An "Are you sure?" dialog for actions that are hard to undo.
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (!await confirm({ title: "Deactivate account?", message: "...", danger: true })) return;
 *   ...
 *   return <>{confirmDialog}...</>;
 */
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [pending, setPending] = useState<Pending | null>(null);

  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => {
    setPending({ ...options, resolve });
  }), []);

  const close = useCallback((confirmed: boolean) => {
    setPending((current) => {
      current?.resolve(confirmed);
      return null;
    });
  }, []);

  const dialog = pending ? <ConfirmDialog options={pending} onClose={close} /> : null;
  return [confirm, dialog];
}

function ConfirmDialog({ options, onClose }: { options: ConfirmOptions; onClose: (confirmed: boolean) => void }) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    // Focus Cancel so pressing Enter by habit never confirms a destructive action.
    cancelRef.current?.focus();
    // preventDefault tells any panel underneath that this Escape was already handled.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(false); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(false); }}>
      <section aria-labelledby="confirm-title" aria-describedby="confirm-message" aria-modal="true" className="modal-panel confirm-panel" role="alertdialog">
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{options.danger ? <><TriangleAlert size={12} /> PLEASE CONFIRM</> : "PLEASE CONFIRM"}</span>
            <h2 id="confirm-title">{options.title}</h2>
            <div id="confirm-message" className="confirm-message">{options.message}</div>
          </div>
          <button className="icon-button" type="button" aria-label="Close" onClick={() => onClose(false)}><X size={19} /></button>
        </div>
        <div className="modal-actions">
          <button ref={cancelRef} className="button button-secondary" type="button" onClick={() => onClose(false)}>{options.cancelLabel ?? "Cancel"}</button>
          <button className={`button ${options.danger ? "button-danger" : "button-primary"}`} type="button" onClick={() => onClose(true)}>{options.confirmLabel ?? "Confirm"}</button>
        </div>
      </section>
    </div>
  );
}
