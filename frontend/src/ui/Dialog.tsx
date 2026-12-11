import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "./Button";
import { Icon } from "./Icon";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

export function getWrappedFocusIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean,
): number {
  if (count <= 0) return -1;
  if (shiftKey) {
    return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex < 0 || currentIndex >= count - 1 ? 0 : currentIndex + 1;
}

export interface DialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function Dialog({ open, title, subtitle, onClose, children }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const titleId = useId();
  const subtitleId = useId();

  useEffect(() => {
    const el = dialogRef.current;

    if (open) {
      if (!wasOpenRef.current) {
        previousFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      wasOpenRef.current = true;
      if (el && !el.open) {
        el.showModal();
      }
      return;
    }

    if (el && el.open) {
      el.close();
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const trigger = previousFocusRef.current;
      previousFocusRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    }
  }, [open]);

  if (!open) return null;

  const handleKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;
    const el = dialogRef.current;
    if (!el) return;
    const focusables = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => node.offsetParent !== null || node.getClientRects().length > 0,
    );
    if (focusables.length === 0) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const currentIndex = active ? focusables.indexOf(active) : -1;
    const atBoundary = e.shiftKey
      ? currentIndex <= 0
      : currentIndex === -1 || currentIndex >= focusables.length - 1;
    if (atBoundary) {
      e.preventDefault();
      const nextIndex = getWrappedFocusIndex(currentIndex, focusables.length, e.shiftKey);
      focusables[nextIndex]?.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
      onKeyDown={handleKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        <header className="dialog__header">
          <div>
            <h2 id={titleId} className="dialog__title">
              {title}
            </h2>
            {subtitle ? (
              <p id={subtitleId} className="dialog__subtitle">
                {subtitle}
              </p>
            ) : null}
          </div>
          <Button variant="ghost" size="md" className="btn--icon" onClick={onClose} aria-label="Close dialog">
            <Icon icon="close" size={22} />
          </Button>
        </header>
        <div>{children}</div>
      </div>
    </dialog>
  );
}
