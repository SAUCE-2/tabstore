import { Button } from '@cloudflare/kumo/components/button';
import { Text } from '@cloudflare/kumo/components/text';
import { WarningCircle } from '@phosphor-icons/react';

// Says that reading storage failed, on a page that is blank or out of date until `onRetry` works.
export function ReadFailure({ id, message, onRetry }) {
  return (
    <div
      id={id}
      role="alert"
      className="read-failure flex flex-wrap items-center gap-3 border-b border-kumo-line bg-kumo-danger-tint px-4 py-2 text-sm"
    >
      <WarningCircle size={16} weight="fill" className="shrink-0 text-kumo-danger" aria-hidden="true" />
      <Text as="span" variant="error" size="sm" DANGEROUS_className="flex-1">
        {message}
      </Text>
      <Button type="button" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
