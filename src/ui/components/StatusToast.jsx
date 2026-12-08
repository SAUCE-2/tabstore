import { useRef } from 'react';

export function StatusToast({ status, onUndoClick, onPause, onResume, onDismiss }) {
  const statusRef = useRef(null);

  const handlePointerEnter = () => {
    if (status?.onUndo) onPause();
  };

  const handlePointerLeave = () => {
    const el = statusRef.current;
    if (status?.onUndo && el && !el.contains(document.activeElement)) {
      onResume();
    }
  };

  const handleFocus = () => {
    if (status?.onUndo) onPause();
  };

  const handleBlur = (event) => {
    const el = statusRef.current;
    if (status?.onUndo && el && !el.contains(event.relatedTarget) && !el.matches(':hover')) {
      onResume();
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && status?.onUndo) {
      event.stopPropagation();
      onDismiss();
    }
  };

  return (
    <div
      id="status"
      ref={statusRef}
      role="status"
      className="fixed bottom-4 left-1/2 z-20 flex w-max max-w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-kumo-contrast px-3.5 py-2 text-sm text-kumo-inverse shadow-lg"
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {status ? (
        <>
          <span className="status-text min-w-0 flex-1 [overflow-wrap:anywhere]">{status.text}</span>
          {status.onUndo ? (
            <button
              type="button"
              className="status-undo ml-auto flex-none cursor-pointer rounded-md border border-current/35 bg-transparent px-2.5 py-0.5 font-semibold text-kumo-inverse transition-colors hover:border-current/60 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
              onClick={onUndoClick}
            >
              Undo
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
