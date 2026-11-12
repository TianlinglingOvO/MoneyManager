import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from "react";

/** Keeps Tab and Shift+Tab inside the sheet while it is open. */
export function useFocusTrap(sheetRef: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const focusable = () =>
      Array.from(
        sheet.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]"
        )
      );
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    sheet.addEventListener("keydown", trapFocus);
    return () => sheet.removeEventListener("keydown", trapFocus);
  }, [active, sheetRef]);
}

/** Pull-down handle for the phone sheet: the sheet follows the finger and dismisses past 92px. */
export function useDragToDismiss(onDismiss: () => void) {
  const [offset, setOffset] = useState(0);
  const start = useRef<number | null>(null);
  const reset = useCallback(() => setOffset(0), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    start.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (start.current === null) return;
    const distance = Math.max(0, event.clientY - start.current);
    setOffset(Math.min(170, distance * 0.82));
  };
  const onPointerEnd = () => {
    const shouldDismiss = offset >= 92;
    start.current = null;
    setOffset(0);
    if (shouldDismiss) onDismiss();
  };

  return {
    offset,
    reset,
    handleProps: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd }
  };
}
