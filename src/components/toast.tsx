"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";

// App-wide popup messages ("toasts") plus form helpers that apply to every form:
//  - a field that is required but empty, or has an error under it, is outlined in red (CSS);
//  - when a form is submitted with missing fields, the page scrolls to the first one and a popup says so;
//  - an error that appears off-screen (for example at the top of a long form) is scrolled into view.
// Call toast.success / toast.error from any client component; <Toaster /> is mounted once in the root layout.

export type ToastKind = "success" | "error" | "info";
type ToastItem = { id: number; kind: ToastKind; message: string };

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const EMPTY: ToastItem[] = [];

function emit() {
  for (const listener of listeners) listener();
}

function dismiss(id: number) {
  items = items.filter((item) => item.id !== id);
  emit();
}

function show(kind: ToastKind, message: string) {
  const text = message.trim();
  if (!text) return;
  // The same message twice in a row (for example a double click) shows once.
  const last = items[items.length - 1];
  if (last && last.kind === kind && last.message === text) return;
  const id = nextId++;
  items = [...items.slice(-3), { id, kind, message: text }];
  emit();
  setTimeout(() => dismiss(id), kind === "error" ? 7000 : 4000);
}

export const toast = {
  success: (message: string) => show("success", message),
  error: (message: string) => show("error", message),
  info: (message: string) => show("info", message),
};

/**
 * Like useState(""), for a form's error or success message: setting a non-empty message also shows
 * it as a popup, so every form reports its outcome the same way.
 */
export function useToastState(kind: ToastKind): [string, (value: string) => void] {
  const [value, setValue] = useState("");
  const set = useCallback((next: string) => {
    setValue(next);
    if (next) show(kind, next);
  }, [kind]);
  return [value, set];
}

/** The message of a failed request or thrown error, with a fallback. */
export function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function isOffScreen(element: Element) {
  const box = element.getBoundingClientRect();
  return box.bottom < 0 || box.top > window.innerHeight;
}

function useFormHelpers() {
  useEffect(() => {
    let reported = false;
    function onSubmit(event: Event) {
      if (event.target instanceof HTMLFormElement) event.target.dataset.submitted = "true";
    }
    // The browser blocks a submit with empty required fields and fires "invalid" on each of them.
    function onInvalid(event: Event) {
      const field = event.target;
      if (!(field instanceof HTMLElement)) return;
      field.closest("form")?.setAttribute("data-submitted", "true");
      if (reported) return;
      reported = true;
      setTimeout(() => { reported = false; }, 0);
      field.scrollIntoView({ block: "center", behavior: "smooth" });
      show("error", "Please fill in the fields highlighted in red.");
    }
    // Errors rendered after a failed save: bring the first one into view if the person cannot see it.
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          const target = node.matches(".field-error, .payment-alert, [role='alert']") ? node : node.querySelector(".field-error, .payment-alert");
          if (target && !target.closest(".toast-stack") && isOffScreen(target)) {
            (target.closest(".payment-field") ?? target).scrollIntoView({ block: "center", behavior: "smooth" });
            return;
          }
        }
      }
    });
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("invalid", onInvalid, true);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("invalid", onInvalid, true);
      observer.disconnect();
    };
  }, []);
}

const ICONS = { success: CheckCircle2, error: XCircle, info: Info };

export function Toaster() {
  const current = useSyncExternalStore(subscribe, () => items, () => EMPTY);
  useFormHelpers();
  return (
    <div className="toast-stack" aria-live="polite">
      {current.map((item) => {
        const Icon = ICONS[item.kind];
        return (
          <div key={item.id} className={`toast toast-${item.kind}`} role={item.kind === "error" ? "alert" : "status"}>
            <Icon size={18} aria-hidden="true" />
            <span>{item.message}</span>
            <button type="button" aria-label="Close message" onClick={() => dismiss(item.id)}><X size={15} /></button>
          </div>
        );
      })}
    </div>
  );
}

/** A spinner with a label, for a page or panel that is loading. `inline` fits inside a line of text. */
export function LoadingState({ label = "Loading…", inline = false }: { label?: string; inline?: boolean }) {
  return (
    <span className={inline ? "loading-inline" : "loading-state"} role="status" aria-live="polite">
      <span className="route-spinner" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
