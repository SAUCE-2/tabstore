import { Input } from '@cloudflare/kumo/components/input';

const selectBase =
  'h-9 rounded-lg bg-kumo-control px-3 text-sm text-kumo-default ring-1 ring-kumo-line transition-colors ' +
  'hover:ring-kumo-interact focus:outline-none focus:ring-2 focus:ring-kumo-focus disabled:cursor-not-allowed disabled:opacity-50';

export function NativeSelect({ className = '', ...props }) {
  return <select className={`${selectBase} ${className}`.trim()} {...props} />;
}

const checkboxBase =
  'h-4 w-4 flex-none cursor-pointer rounded border border-kumo-line bg-kumo-control accent-[var(--color-kumo-brand)] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-focus';

export function NativeCheckbox({ className = '', ...props }) {
  return <input type="checkbox" className={`${checkboxBase} ${className}`.trim()} {...props} />;
}

export function CheckboxField({ label, hidden, ...props }) {
  return (
    <label hidden={hidden} className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-kumo-default select-none">
      <NativeCheckbox {...props} />
      <span>{label}</span>
    </label>
  );
}

export const fieldLabelClass = 'flex flex-col gap-1.5 text-sm font-medium text-kumo-default';

export function TextField({ label, ...props }) {
  return (
    <label className={fieldLabelClass}>
      <span>{label}</span>
      <Input aria-label={label} className="w-full text-sm" {...props} />
    </label>
  );
}

// `message` is { text, isError }, as format.js's info and failure make.
export function StatusText({ id, message }) {
  return (
    <p id={id} role="status" className={`m-0 text-sm empty:hidden ${message.isError ? 'text-kumo-danger' : 'text-kumo-subtle'}`}>
      {message.text}
    </p>
  );
}
