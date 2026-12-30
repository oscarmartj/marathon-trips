/**
 * What the API's answer to an alert unsubscribe means (task 22.6). 400 is a wrong signature and 422 a link of the wrong
 * shape, such as one cut short by a mail client: trying again cannot help either. Anything else may pass.
 */
export function unsubscribeOutcome(status: number): 'done' | 'invalid' | 'failed' {
  if (status === 200) return 'done';
  return status === 400 || status === 422 ? 'invalid' : 'failed';
}
