import type { BusinessDetails } from '@mt/shared';
import { type LegalDraft, contactSentence, identitySentence, joinParagraphs } from './support';

/**
 * Draft privacy policy (task 12.3, plan section 5.2), ordered by the Australian Privacy Principles. It describes what the
 * system really holds and who really receives it (plan section 6); providers not chosen yet are markers, never names.
 */
export function privacyDraft(b: BusinessDetails, effectiveDate: string): LegalDraft {
  const n = b.tradingName;
  const body = joinParagraphs([
    `This policy takes effect on ${effectiveDate}.`,

    '1. Who we are and what this policy covers',
    identitySentence(b),
    `1.1 This policy explains how we collect, use, share and protect personal information, in line with the Australian Privacy Principles in the Privacy Act 1988 (Cth). It applies to our website and to the trips we arrange.`,
    `1.2 ${contactSentence(b)} You can ask us for this policy in another form, free of charge.`,

    '2. The personal information we collect',
    '2.1 Your account: your email address; your password, which we store only in a form that cannot be turned back into the password; and, if you turn it on, two-step verification.',
    '2.2 Your sign-in sessions: the type of browser you use and a shortened form of your IP address. The full IP address of each request is used briefly to limit repeated requests and protect the website, and is sent to the card payment provider when you pay by card (see section 5).',
    '2.3 Your customer details: your name, email address, phone number, country of residence and the language you use on our website.',
    '2.4 Your booking: the trip, the race distance, the room and options you choose, your requests, the price breakdown, the payment plan, and your acceptance of our booking terms.',
    '2.5 The travellers in your booking: each traveller’s name as on their travel document; for runners, their date of birth and the finish time they expect; and the name and phone number of an emergency contact.',
    '2.6 Payments: the amounts, dates and methods of your payments and refunds, and the references the payment provider gives us. We never receive or store card numbers. For a refund we send by bank transfer, we keep only the last digits of the account.',
    '2.7 Messages: the emails we send you and their delivery status, and what you tell us when you write to us or make a complaint.',
    '2.8 Race alerts: the email address you give us and the race or edition you ask about. Waiting lists: your email address and the country of residence you give us.',
    '2.9 Your marketing choices: whether you agreed to receive marketing emails, and when you withdrew.',
    '2.10 At the moment we do not ask any extra questions in bookings or customer records. If we add some, we will update this policy first. Notes our staff write about a booking or a request must not include health, passport or identity details.',
    '2.11 We do not ask for passport or identity document numbers, or for health or dietary information. Please do not include them in free text unless we need them for your trip and tell you so.',

    '3. How we collect it',
    '3.1 Mostly from you, when you create an account, make a booking, add traveller details, pay, or contact us.',
    '3.2 From the person who makes a booking for a group. When they accept our booking terms, that person confirms that they may give us the other travellers’ personal information and that they will show them this policy.',
    '3.3 For a traveller under 18, from their parent or legal guardian, who makes the booking.',
    '3.4 From payment providers, which tell us whether a payment succeeded.',

    '4. Why we collect and use it',
    '4.1 To arrange and manage your booking and race entry with organisers and suppliers.',
    '4.2 To take payments, send receipts, give refunds and keep our accounts.',
    '4.3 To contact you about your trip, and to reach your emergency contact if needed.',
    '4.4 To handle complaints, disputes and claims.',
    '4.5 To keep our website and your account secure and to prevent fraud.',
    '4.6 To meet our legal obligations.',
    '4.7 To send you marketing, only if you agreed to it (see section 7).',
    '4.8 If you do not give us the information a booking needs, we may not be able to arrange it.',

    '5. Who we share it with',
    '5.1 Race organisers: the details they need for your entry, such as each runner’s name, date of birth, emergency contact, expected finish time, race distance and country.',
    '5.2 The suppliers of your booking, such as hotels and transport companies: the details they need to provide their service, such as travellers’ names.',
    '5.3 Payment providers: when you pay by card, your name, email address, phone number and IP address, with the amount, so that the provider can process the payment, check it for fraud and run its security checks.',
    '5.4 Service providers that process information for us. There are many of them and they can change, so we describe them by type rather than by name: hosting and database providers that run our website and store our records; email delivery providers that send our messages; payment processing providers (see 5.3); providers of encrypted backups; and accounting and bookkeeping providers (see 5.5). They receive only what they need to do that work for us.',
    '5.5 Our accountant, for our financial records.',
    '5.6 Government agencies, courts or others, when the law requires or allows it.',
    '5.7 We do not sell your personal information. We share it only with the race organisers (5.1), the suppliers of your booking (5.2), payment providers (5.3), the types of service provider described in 5.4, our accountant (5.5), and the others in the cases described in 5.6.',

    '6. Sending information outside Australia',
    '6.1 Race organisers and suppliers are usually in the country where the race or the service takes place. When you book a trip abroad, the details listed in section 5 go to organisers and suppliers in that country, which can be any country where you book a trip.',
    '6.2 Some of our service providers, and the race organisers and suppliers who fulfil your booking, may store or process information outside Australia, in countries that can change over time. You can ask us at any time, free of charge, for the current list of our service providers and the countries where they handle information. ' + contactSentence(b),
    '6.3 Where we use service providers outside Australia, we take reasonable steps under Australian Privacy Principle 8 of the Privacy Act 1988 (Cth) so that they handle your information in a way that is consistent with the Australian Privacy Principles. Race organisers and suppliers abroad are different: we cannot control them, and they may not be bound by Australian privacy law, and the law of their country may give you different rights.',

    '7. Marketing',
    '7.1 We send marketing emails only if you agree to receive them, separately from your booking.',
    '7.2 Every marketing email has a one-click unsubscribe link, and you can change your choice in your account at any time.',
    '7.3 Race alerts are marketing emails, so withdrawing your consent also stops them. It does not stop the service messages about a booking you have made, such as payment reminders.',

    '8. Cookies',
    '8.1 Our website uses only the cookies it needs to work: to keep you signed in and to remember the language you chose. We do not use analytics or advertising cookies.',

    '9. How we protect it',
    '9.1 We use encrypted connections, store passwords only in a protected form, offer two-step verification, limit repeated requests, give staff access only to what their role needs, and record staff actions.',
    '9.2 Card details are entered on the payment provider’s page or secure fields and never reach our systems.',
    '9.3 Our backups are encrypted and kept away from our main server.',

    '10. How long we keep it',
    '10.1 We keep personal information only while we need it for the purposes in section 4 or the law requires us to keep it.',
    '10.2 We keep financial and booking records for 5 years from the date of the record or the transaction, or for longer where tax or other laws require.',
    '10.3 You can ask us to delete your personal information from your account. We then remove your name, contact details and messages, and keep only the records the law requires, such as payments and booking dates, without your name. We cannot do this while you have a trip or a payment that is not finished.',
    '10.4 The full messages that payment providers send us about payments are cleared after 180 days.',
    '10.5 Backups expire on a schedule. If we ever restore a backup, we apply your deletion again.',

    '11. Access and correction',
    '11.1 You can download a copy of your personal information from the privacy page of your account.',
    '11.2 You can correct traveller details in your booking until the date shown there. For anything else, contact us and we will correct it.',
    `11.3 You can also ask us for access to, or correction of, any personal information we hold about you. It is free. We reply within 30 days. If we refuse, we tell you why in writing and how to complain.`,

    '12. Data breaches',
    '12.1 If we suspect a data breach, we act quickly to contain it and assess it. Where the Notifiable Data Breaches scheme requires it, we notify you and the Office of the Australian Information Commissioner.',

    '13. Automated decisions',
    '13.1 We do not make decisions that significantly affect you using only automated processing of your personal information. Some steps are automatic, such as showing the payment methods available in your country.',

    '14. Questions and complaints',
    `14.1 If you have a question or a complaint about how we handle your personal information, contact us first. ${contactSentence(b)} We reply within 30 days.`,
    '14.2 If you are not satisfied with our reply, you can complain to the Office of the Australian Information Commissioner (OAIC): www.oaic.gov.au.',
    '14.3 Our complaints policy, on the complaints page of our website, explains how we handle complaints.',

    '15. Changes to this policy',
    '15.1 We may update this policy. The date it takes effect is shown at the top.',
  ]);
  return {
    slug: 'privacy',
    title: 'Privacy policy',
    intro: `How ${n} collects, uses, shares and protects your personal information, and how to access or correct it.`,
    body,
    seoTitle: `Privacy policy | ${n}`,
    seoDescription: `How ${n} handles personal information under the Australian Privacy Principles: what we collect, who we share it with, overseas disclosure, retention, and your rights.`,
  };
}
