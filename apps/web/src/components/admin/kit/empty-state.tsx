import type { ReactNode } from 'react';

/** What an empty list is for, and the one thing to do first. Plain sentence, one action. */
export function EmptyState({ message, action }: { message: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <p>{message}</p>
      {action ?? null}
    </div>
  );
}
