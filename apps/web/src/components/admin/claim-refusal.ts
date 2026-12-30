// Task 22.5: the words for a refused claim word, the same on every admin screen that can receive the refusal.
import { t } from '@/lib/i18n-admin';

const CODES: readonly string[] = ['claim_text', 'story_claim_text', 'media_claim_text', 'collection_claim_text'];
const GUARANTEE_WORDS: readonly string[] = ['guaranteed', 'garantizado', 'assured', 'secured', 'confirmed', 'asegurado', 'confirmado'];

/** The message naming the field and the word, or null when the answer is not such a refusal. */
export function claimRefusal(body: unknown): string | null {
  const { code, field, word, claim } = (body ?? {}) as Record<string, unknown>;
  if (typeof code !== 'string' || !CODES.includes(code) || typeof field !== 'string' || typeof word !== 'string') return null;
  const params = { field, word };
  // `claim` is sent only when switching it on would allow the word here.
  if (claim === 'guaranteed_entry') return t('admin.claims.needsGuaranteed', params);
  if (claim === 'official_partner' || claim === 'accredited_agent') return t('admin.claims.needsClaim', { ...params, claim: t(`admin.claims.names.${claim}`) });
  return t(GUARANTEE_WORDS.includes(word) ? 'admin.claims.neverGuaranteed' : 'admin.claims.never', params);
}
