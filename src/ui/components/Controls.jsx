import { forwardRef } from 'react';

const selectBase =
  'h-9 rounded-lg bg-kumo-control px-3 text-sm text-kumo-default ring-1 ring-kumo-line transition-colors ' +
  'hover:ring-kumo-interact focus:outline-none focus:ring-2 focus:ring-kumo-focus disabled:cursor-not-allowed disabled:opacity-50';

export const NativeSelect = forwardRef(function NativeSelect({ className = '', children, ...props }, ref) {
  return (
    <select ref={ref} className={`${selectBase} ${className}`.trim()} {...props}>
      {children}
    </select>
  );
});

const checkboxBase =
  'h-4 w-4 flex-none cursor-pointer rounded border border-kumo-line bg-kumo-control accent-[var(--color-kumo-brand)] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-focus';

export const NativeCheckbox = forwardRef(function NativeCheckbox({ className = '', ...props }, ref) {
  return <input ref={ref} type="checkbox" className={`${checkboxBase} ${className}`.trim()} {...props} />;
});
