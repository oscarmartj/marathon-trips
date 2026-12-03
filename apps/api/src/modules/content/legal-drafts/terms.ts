import type { BusinessDetails } from '@mt/shared';
import { type LegalDraft, MARKERS, contactSentence, identitySentence, joinParagraphs, toConfirm } from './support';

/**
 * Draft booking terms (task 12.3, plan section 5.1). Pending legal review: Oscar's policy as he stated it (agent, optional
 * insurance, refunds only with insurance and an injury within cover), bounded by the law and by clause 15. No amounts,
 * percentages or due dates: those come from the payment plan the API shows in each booking.
 */
export function termsDraft(b: BusinessDetails, effectiveDate: string): LegalDraft {
  const n = b.tradingName;
  const body = joinParagraphs([
    `These terms take effect on ${effectiveDate}. ${toConfirm(MARKERS.draftNotice)}`,

    '1. Who we are',
    identitySentence(b),
    `${contactSentence(b)} These terms apply to every booking you make with us, on our website or otherwise.`,

    '2. We act as your agent',
    `2.1 ${n} acts as your agent. We arrange race entries, accommodation, transport and other travel services for you, on your behalf, with race organisers and with the suppliers of those services, such as hotels and transport companies.`,
    '2.2 The contract for each travel service we arrange, such as a hotel, transport, a tour or a race entry, is between you and the supplier or race organiser of that service. Our own service to you is arranging and managing your booking.',
    '2.3 The supplier’s or organiser’s own terms apply to you and bind you once your booking is confirmed. We show you those terms, or link to them, when you book, where we have them.',

    '3. Organisers’ and suppliers’ terms',
    '3.1 Each race organiser and each supplier has its own rules, for example entry conditions, cut-off times, medical requirements, rules on transferring an entry, and hotel or transport policies. You agree to follow them.',
    '3.2 If their terms and ours differ about their own service, their terms govern that service. This does not reduce your rights under clause 15.',

    '4. Race entry',
    '4.1 The race organiser decides whether to accept an entry and may set its own conditions, including a minimum age. We arrange your entry, but the decision is the organiser’s and we cannot promise that an entry will be accepted.',
    '4.2 Nothing in these terms means that a race organiser has endorsed us. Any arrangement we have with an organiser is stated on that race’s page on our website, and only when it is shown there.',
    '4.3 If an organiser refuses or withdraws your entry, we tell you promptly and clauses 10 and 15 apply.',
    '4.4 Your race entry is governed by the organiser’s entry terms. Many organisers refund an entry only in limited cases, or not at all, and many do not allow an entry to be transferred to another person. Organisers may also change an event, for example its date, course or format, or cancel it.',
    '4.5 What happens to your entry fee if an event changes, is cancelled, or you cannot take part follows the organiser’s entry terms. Where we hold the money paid for your entry, we pass on to you whatever the organiser returns to us for it.',
    '4.6 Nothing in this clause limits your rights under clause 15.',

    '5. How a booking is made',
    '5.1 You send us a booking request. We review it and, if we can arrange it, approve it. Some packages say that they can be booked instantly; for those, your booking is made when you pay.',
    '5.2 Before your first payment you must read and accept these terms and the cancellation policy shown with your booking. We keep a copy of the exact text you accepted and the date and time you accepted it.',
    '5.3 If an approved booking is not paid by the time shown in it, the approval lapses and the booking ends, at no cost to you.',
    '5.4 The person who makes the booking must be 18 or over. They accept these terms for every traveller in it, and confirm that they have authority to do so, that they may give us the other travellers’ personal information, and that they will show them our privacy policy.',
    '5.5 Before the trip, the person who makes the booking must tell each other traveller about these terms, the terms of the organisers and suppliers, and the information they need for the trip, such as dates, times, meeting points and any requirements we send.',

    '6. Prices and payments',
    '6.1 The price of your booking is the one shown in your booking and confirmed by us. Prices are per person and depend on the options you choose, such as the room and how many people share it.',
    '6.2 The amount and due date of each payment, including any deposit and the balance, are set out in the payment plan shown in your booking before you pay, and in your booking in your account afterwards. You must pay each amount by its due date.',
    '6.3 If we do not receive a payment by the due date shown in your payment plan, we will remind you and give you a further period of 5 days from the reminder, which the reminder states. If the payment is still not received when that period ends, we may treat your booking as cancelled by you, and the cancellation policy shown with your booking and clause 12 then apply, subject to clause 15.',
    '6.4 We do not charge a surcharge for any payment method: you pay the same price whichever method you use.',
    '6.5 Card details are entered on the payment provider’s own page or secure fields. They never reach our systems.',

    '7. Your details and travel documents',
    '7.1 You must give us accurate details for each traveller by the date shown in your booking, and tell us promptly if they change. Organisers and suppliers rely on them.',
    '7.2 You are responsible for having a valid passport, any visas, and meeting the entry, transit and health requirements of every country on your trip. Any general information we give you about these does not replace checking with the relevant authorities.',

    '8. Age and travellers under 18',
    '8.1 The minimum age to take part in each race is set by its organiser.',
    '8.2 The person who makes a booking must be 18 or over, and confirms under clause 5.4 that they have authority to accept these terms for every traveller on the booking.',
    '8.3 If a traveller in the booking is under 18, the person who makes the booking confirms, by accepting these terms, that they are 18 or over and are that traveller’s parent or legal guardian, and that they authorise that traveller to travel and to take part in the race and the other services booked. An organiser may also ask for its own consent form, signed by a parent or guardian.',

    '9. Changes you ask for',
    '9.1 If you want to change your booking, ask us. Whether a change is possible depends on the organiser and the suppliers.',
    '9.2 A change can change the price. Any new price, and any difference to pay, is shown in your booking before you confirm the change.',
    '9.3 If we charge a fee for a change, we show you that fee before you confirm the change. Any charges made by organisers or suppliers for the change are added, and are shown to you in the same way.',

    '10. Changes and cancellations by us, organisers or suppliers',
    `10.1 If we cancel your booking, other than because you did not pay or did not meet these terms, we refund everything you have paid ${n}.`,
    '10.2 If a race organiser or a supplier changes, cancels or does not provide a service you booked, we will tell you promptly, help you to claim what their terms and the law give you, and pass on to you any refund or credit we receive for that service. Clause 15 also applies.',

    '11. Travel insurance',
    '11.1 Travel insurance is optional: it is your choice whether to buy it.',
    '11.2 We strongly recommend that you buy travel insurance before you pay your deposit, covering cancellation, injury, illness, medical costs and being refused boarding or entry.',
    '11.3 We do not sell travel insurance and we do not advise on which policy to buy. Read the policy to check what it covers.',

    '12. Cancellation by you and refunds',
    '12.1 Until you have paid your deposit, you can withdraw your booking request at no cost.',
    '12.2 After you have paid your deposit, if you cancel because of an injury, we refund the money you have paid us if both of these apply: you had bought travel insurance for the trip, and the injury happened within that insurance’s period of cover. You need to give us reasonable evidence of both.',
    '12.3 To the extent permitted by law, if you cancel and you did not buy travel insurance, we do not refund the money you have paid. This is subject to clause 15.',
    '12.4 If the cancellation policy shown with your booking gives you a refund, or a better outcome than this clause, you receive that refund or outcome.',
    '12.5 In any other case, for example if you cancel for a reason other than an injury, or the injury happened outside the period of cover of your travel insurance, we do not refund the money you have paid, except as clause 12.4 provides. This applies to the extent permitted by law and is subject to clause 15.',
    '12.6 Nothing in this clause limits your rights under clause 15.',

    '13. Injury and illness',
    '13.1 To the extent permitted by law, if you choose not to buy travel insurance, we do not bear the costs of your injury or illness, including not being able to start or finish a race. This does not apply where the injury, illness or cost is caused by our negligence or by our failure to meet a consumer guarantee, and it is subject to clause 15.',

    '14. Borders and travel documents',
    '14.1 To the extent permitted by law, if you choose not to buy travel insurance, we do not bear the costs of your being refused boarding or entry to a country, or of missing or invalid travel documents. This does not apply where the cost is caused by our negligence or by our failure to meet a consumer guarantee, and it is subject to clause 15.',

    '15. Your rights under the Australian Consumer Law',
    '15.1 Nothing in these terms excludes, restricts or modifies any right or remedy you have, or any guarantee, warranty or other term or condition implied or imposed, under the Australian Consumer Law or any other law, that cannot lawfully be excluded, restricted or modified.',
    '15.2 Our services come with guarantees that cannot be excluded under the Australian Consumer Law. They must be provided with due care and skill, be fit for any purpose you made known to us, and be supplied within a reasonable time.',
    '15.3 If our service has a major failure, you can cancel the service with us and get a refund for the unused portion, or ask for compensation for its reduced value. If the failure is not major, we will fix it within a reasonable time; if we do not, you can have it fixed elsewhere and recover the reasonable cost from us, or cancel the service and get a refund.',
    '15.4 You may also be entitled to compensation for any other loss or damage that was reasonably foreseeable as a result of the failure.',
    '15.5 These rights also apply where a service we arranged is not provided, and where information we gave you was misleading.',

    '16. Limits of our responsibility',
    '16.1 Subject to clause 15 and to the extent permitted by law, we are not responsible for the acts or omissions of race organisers or suppliers that we could not reasonably control, or for events outside our reasonable control, such as severe weather, natural disasters, epidemics, strikes, or decisions of governments.',
    '16.2 Where the law allows our liability to be limited, it is limited only as far as the law permits.',

    '17. Your conduct',
    '17.1 You must follow the rules of the organisers and suppliers and the reasonable directions of their staff. They may refuse or remove anyone whose conduct is unsafe or unlawful.',

    '18. Personal information',
    '18.1 We handle your personal information as set out in our privacy policy, on the privacy page of our website. To arrange your booking we give race organisers and suppliers the details they need.',

    '19. Complaints',
    '19.1 If you are not happy with our service, please tell us. Our complaints policy, on the complaints page of our website, explains how. Making a complaint does not limit your rights under clause 15.',

    '20. Governing law',
    '20.1 These terms are governed by the law of Queensland, Australia, and the courts of Queensland can hear any dispute about them. This does not take away any right you have to rely on the consumer protection laws of the place where you live.',

    '21. Changes to these terms',
    '21.1 We may update these terms. The date they take effect is shown at the top.',
    '21.2 Each payment you make, and each change you make online to a booking, asks you to accept the terms in force at that moment. So, after we update these terms, you are asked to read and accept the new version before your next online payment or change. We keep a copy of each version you accept.',

    '22. General',
    '22.1 The headings in these terms are for convenience only. If any part of these terms is found to be invalid or unenforceable, the rest continues to apply.',
  ]);
  return {
    slug: 'terms',
    title: 'Terms of booking',
    intro: `The terms that apply when you book a trip with ${n}. Please read them before you pay. ${toConfirm(MARKERS.draftNotice)}`,
    body,
    seoTitle: `Terms of booking | ${n}`,
    seoDescription: `The terms that apply to bookings with ${n}: how we act as your agent, payments, cancellations, travel insurance and your rights under the Australian Consumer Law.`,
  };
}
