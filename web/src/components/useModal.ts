import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';

// Of a radio group only the checked button takes part in the Tab order.
const FOCUSABLE =
  'input:not([disabled]):not([type="radio"]), input[type="radio"]:checked:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

/**
 * Makes the element in `ref` behave as a modal dialog: on open the focus moves to its first control and on close
 * back to where it was, Escape closes it, and the keyboard focus stays inside. Returns the dialog's keydown handler.
 */
export function useModal(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  // Parents pass a new onClose on every render (live updates re-render them often): keep the latest in a ref,
  // so the effect below runs once and never moves the focus while someone is typing.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    if (dialog) focusable(dialog)[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    // A modal keeps the keyboard focus inside: focus that lands outside goes back to the dialog.
    const onFocusIn = (e: FocusEvent) => {
      if (dialog && e.target instanceof Node && !dialog.contains(e.target)) focusable(dialog)[0]?.focus();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
      previous?.focus?.();
    };
  }, [ref]);

  /** Tab and Shift+Tab wrap around inside the dialog. */
  return (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const items = focusable(ref.current);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
}
