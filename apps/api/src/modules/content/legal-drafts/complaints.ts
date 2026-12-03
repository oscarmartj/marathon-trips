import type { BusinessDetails } from '@mt/shared';
import { type LegalDraft, MARKERS, contactSentence, identitySentence, joinParagraphs, toConfirm } from './support';

/**
 * Draft complaints policy (task 12.3, plan section 5.3), consistent with the complaints register (task 7.6). The two
 * deadlines are Oscar's own commitments (no fixed legal deadline applies to consumer complaints) and the register's default settings (complaints/settings.ts, not part of that module's public index); a test
 * keeps them equal. If the settings are changed in the panel, this text must be changed too.
 */
export const COMPLAINT_TEXT_DAYS = { acknowledge: 2, resolve: 30 } as const;

export function complaintsDraft(b: BusinessDetails, effectiveDate: string): LegalDraft {
  const n = b.tradingName;
  const ack = COMPLAINT_TEXT_DAYS.acknowledge;
  const resolve = COMPLAINT_TEXT_DAYS.resolve;
  const body = joinParagraphs([
    `This policy takes effect on ${effectiveDate}. ${toConfirm(MARKERS.draftNotice)}`,

    '1. Our commitment',
    identitySentence(b),
    '1.1 If you are not happy with our service, we want to hear about it. Making a complaint is free. We handle every complaint fairly, confidentially and as quickly as we can.',
    '1.2 This policy does not limit your rights under the Australian Consumer Law, or your right to go to any of the bodies in section 7 at any time.',

    '2. How to make a complaint',
    `2.1 ${contactSentence(b)} You can also tell us in person, by arrangement.`,
    '2.2 Please tell us your booking reference if you have one, what happened, and what you would like us to do. Send any documents that help.',
    '2.3 Someone else can complain for you, such as a family member or an advocate, if you tell us that they may.',

    '3. What happens next',
    '3.1 We record your complaint and give it a reference.',
    `3.2 We aim to acknowledge your complaint within ${ack} calendar days of receiving it.`,
    '3.3 We look into it, and we may ask you, the race organiser or a supplier for more information.',
    `3.4 We aim to give you our written answer within ${resolve} calendar days of receiving your complaint. If we need longer, we tell you why and when you can expect it.`,

    '4. Our answer',
    '4.1 We tell you in writing what we found and what we will do. A complaint can be upheld, partly upheld or not upheld, or we may be unable to reach a finding when the facts cannot be established. We explain our reasons in each case.',
    '4.2 If we agree to a refund or another payment, it is made through our normal payment process and we tell you when to expect it.',
    '4.3 You can withdraw your complaint at any time.',

    '5. Complaints about a race organiser or a supplier',
    '5.1 If your complaint is about a service provided by a race organiser or a supplier, such as a hotel or transport company, we pass it on, help you with it, and tell you about their own complaints process.',

    '6. Complaints about privacy',
    '6.1 Complaints about how we handle personal information follow this policy and our privacy policy, on the privacy page of our website.',

    '7. If you are not satisfied',
    '7.1 If you are not satisfied with our answer, or we do not answer in time, you can contact:',
    '7.2 the Office of Fair Trading Queensland, or the consumer protection agency of the state or territory where you live, about consumer matters;',
    '7.3 the Queensland Civil and Administrative Tribunal (QCAT), which can decide consumer claims;',
    '7.4 the Office of the Australian Information Commissioner (OAIC), www.oaic.gov.au, about privacy;',
    '7.5 for a payment by card, the bank or card issuer that issued your card, which may have a dispute process.',
  ]);
  return {
    slug: 'complaints',
    title: 'Complaints policy',
    intro: `How to make a complaint to ${n}, what happens next, and where you can go if you are not satisfied. ${toConfirm(MARKERS.draftNotice)}`,
    body,
    seoTitle: `Complaints policy | ${n}`,
    seoDescription: `How ${n} handles complaints: how to complain, our timeframes, our answer, and the bodies you can contact if you are not satisfied.`,
  };
}
