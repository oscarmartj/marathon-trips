// Task 20.2 (code review, point 1): the gateways page's sections tell each other when payment set-up changed, so
// "Can customers pay?" never keeps promising what an account or rule change just took away (criterion 2).

/** Sent after the accounts were (re)loaded (gateways-panel.tsx). */
export const ACCOUNTS_CHANGED = 'mt:payment-accounts-changed';
/** Sent after a payment rule was created, changed or removed (routing-panel.tsx). */
export const RULES_CHANGED = 'mt:payment-rules-changed';

/** Calls `reload` whenever accounts or rules change; returns the unsubscribe. */
export function onPaymentSetupChanged(target: EventTarget, reload: () => void): () => void {
  const handler = () => reload();
  target.addEventListener(ACCOUNTS_CHANGED, handler);
  target.addEventListener(RULES_CHANGED, handler);
  return () => {
    target.removeEventListener(ACCOUNTS_CHANGED, handler);
    target.removeEventListener(RULES_CHANGED, handler);
  };
}

/** Tells the page a payment rule changed. */
export const notifyRulesChanged = (target: EventTarget): void => void target.dispatchEvent(new Event(RULES_CHANGED));
