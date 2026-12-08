import { useCallback, useEffect, useRef, useState } from 'react';

const STATUS_MS = 4000;
const UNDO_STATUS_MS = 9000;

// The status toast's message, which clears itself after a while. A message with Undo waits while
// the pointer or focus is on it, then gets its full time again.
export function useStatus() {
  const [status, setStatus] = useState(null);
  const timer = useRef(0);
  const pending = useRef(null);

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    pending.current = null;
    setStatus(null);
  }, []);

  const show = useCallback(
    (text, ms = STATUS_MS, onUndo = null) => {
      clearTimeout(timer.current);
      pending.current = onUndo && { onUndo, ms };
      setStatus({ text, undoable: Boolean(onUndo) });
      timer.current = setTimeout(clear, ms);
    },
    [clear],
  );

  const showUndo = useCallback((text, onUndo) => show(text, UNDO_STATUS_MS, onUndo), [show]);

  const pause = useCallback(() => {
    if (pending.current) clearTimeout(timer.current);
  }, []);

  const resume = useCallback(() => {
    if (!pending.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(clear, pending.current.ms);
  }, [clear]);

  const undo = useCallback(async () => {
    const onUndo = pending.current?.onUndo;
    clear();
    await onUndo?.();
  }, [clear]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { status, show, showUndo, clear, pause, resume, undo };
}
