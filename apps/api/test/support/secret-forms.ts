/**
 * Task 20.4: a gateway's browser secret can leak as it came, decoded or encoded once more (an address or a log line does
 * either), whole or without the session's id in front, which is public. `secretLeaks` names each form found in `text`.
 */
export function secretForms(secret: string): Record<string, string> {
  const tail = secret.slice(secret.indexOf('_secret_') + '_secret_'.length);
  if (tail.length < 100 || tail.length === secret.length) throw new Error('not a secret with a real shape');
  const out: Record<string, string> = {};
  for (const [part, v] of [['whole', secret], ['tail', tail]] as const) {
    out[`${part} as it came`] = v;
    out[`${part} decoded`] = decodeURIComponent(v);
    out[`${part} encoded again`] = encodeURIComponent(v);
    out[`${part} in base64`] = Buffer.from(v).toString('base64').replace(/=+$/, '');
  }
  return out;
}

export const secretLeaks = (text: string, secret: string): string[] => Object.entries(secretForms(secret)).filter(([, v]) => text.includes(v)).map(([k]) => k);
