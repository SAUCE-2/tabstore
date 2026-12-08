import { Button } from '@cloudflare/kumo/components/button';
import { Text } from '@cloudflare/kumo/components/text';
import { NativeSelect } from './Controls.jsx';

export function MoveDialog({ dialogRef, selectRef, state, onClose }) {
  return (
    <dialog
      id="move-dialog"
      ref={dialogRef}
      className="kumo-dialog min-w-[min(22rem,calc(100vw-32px))] max-w-[calc(100vw-32px)]"
      aria-labelledby="move-title"
      onClose={onClose}
    >
      <form method="dialog" className="flex flex-col gap-4">
        <Text
          id="move-title"
          variant="heading"
          as="h2"
          truncate
          DANGEROUS_className="m-0 text-kumo-default"
        >
          {state ? `Move “${state.title}”` : ''}
        </Text>
        <label className="grid gap-1.5 text-sm font-medium text-kumo-subtle">
          Move to
          <NativeSelect id="move-target" ref={selectRef} key={state ? `${state.id}:${state.current}:${state.openId ?? 0}` : 'empty'} defaultValue={state?.current ?? ''} className="w-full">
            {(state?.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.text}
              </option>
            ))}
          </NativeSelect>
        </label>
        <div className="row mt-1 flex items-center justify-end gap-2">
          <Button type="submit" value="cancel" variant="secondary">
            Cancel
          </Button>
          <Button type="submit" value="move" variant="primary">
            Move
          </Button>
        </div>
      </form>
    </dialog>
  );
}
