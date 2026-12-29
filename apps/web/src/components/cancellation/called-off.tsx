import { contactLine } from '@/lib/contact';
import { t } from '@/lib/i18n';

/**
 * Task 21.4: what a customer reads about a booking whose race was called off, as the API says it was. It promises no
 * amount: staff resolve each booking.
 */
export function RaceCalledOffNotice({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <section className="notice stack" role="status" aria-labelledby="race-called-off">
      <Heading id="race-called-off">{t('cancellation.calledOff.title')}</Heading>
      <p>{t('cancellation.calledOff.body')}</p>
      <p>{t('cancellation.calledOff.contact', { contact: contactLine() })}</p>
    </section>
  );
}
