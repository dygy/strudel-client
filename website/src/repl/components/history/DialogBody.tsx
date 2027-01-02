import { useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';
import cx from '@src/cx';

export const actionButton = (compact: boolean) =>
  cx(
    'px-3 py-1 rounded-md text-sm border border-foreground text-foreground hover:bg-lineHighlight',
    'disabled:opacity-50 whitespace-nowrap',
    compact && 'min-h-11',
  );

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * Takes the focus from the editor, so typing doesn't go on behind the dialog. And keeps its presses to
 * itself: React events pass through a portal, and a sideways scroll of code would close the compact
 * library drawer this dialog belongs to.
 */
export function DialogBody({ testId, children }: { testId: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      data-testid={testId}
      className="outline-none max-h-[75vh] overflow-y-auto"
      onPointerDown={stop}
      onPointerUp={stop}
      onContextMenu={stop}
    >
      {children}
    </div>
  );
}
