import { describe, expect, it } from 'vitest';
import { brand, business, createPageSchema, isValidAbn, isValidContactEmail, isValidPhone } from '@mt/shared';
import { COMPLAINT_SETTINGS } from '../../../src/modules/complaints/settings';
import { COMPLAINT_TEXT_DAYS } from '../../../src/modules/content/legal-drafts/complaints';
import { paragraphs } from '../../../src/modules/content/support';
import { MARKERS, complaintsDraft, formatEffectiveDate, legalDrafts, pendingMarkers, privacyDraft, termsDraft } from '../../../src/modules/content/legal-drafts';

// Task 12.3, criterion (f): the drafts' own rules (plan docs/plans/12.3-legal-pages.md, section 7). No database.

// Task 12.5: the effective date is a parameter (the texts never read the clock), so these tests use a fixed one.
const EFFECTIVE = '3 December 2026';
const drafts = legalDrafts(EFFECTIVE);
const terms = termsDraft(business, EFFECTIVE);
const privacy = privacyDraft(business, EFFECTIVE);
const complaints = complaintsDraft(business, EFFECTIVE);
const all = (d: { title: string; intro: string; body: string; seoTitle: string; seoDescription: string }) => [d.title, d.intro, d.body, d.seoTitle, d.seoDescription].join('\n\n');

describe('content manager rules', () => {
  it('each draft is a valid legal page in en-AU, within the field limits', () => {
    expect(drafts.map((d) => d.slug)).toEqual(['terms', 'privacy', 'complaints']);
    for (const d of drafts) {
      const parsed = createPageSchema.parse({ locale: 'en-AU', kind: 'legal', ...d });
      expect(parsed.body).toBe(d.body);
      expect(d.body.length).toBeLessThanOrEqual(50_000);
      expect(d.intro.length).toBeLessThanOrEqual(500);
      expect(d.seoDescription.length).toBeLessThanOrEqual(300);
      expect(d.seoTitle.length).toBeLessThanOrEqual(120);
    }
  });

  it('plain text only: no HTML, no Markdown, no empty or untrimmed paragraph', () => {
    for (const d of drafts) {
      const text = all(d);
      expect(text, d.slug).not.toMatch(/<\/?[a-z][^>]*>/i);
      expect(text, d.slug).not.toMatch(/\*\*|__|`|\[[^\]]*\]\([^)]*\)|^#|\n#/);
      for (const p of d.body.split('\n\n')) {
        expect(p.trim(), d.slug).toBe(p);
        expect(p.length, d.slug).toBeGreaterThan(0);
        expect(p, d.slug).not.toMatch(/^[-*+] /);
        expect(p, d.slug).not.toContain('\n');
      }
      expect(paragraphs(d.body)).toEqual(d.body.split('\n\n'));
    }
  });
});

describe('forbidden phrases', () => {
  // The American spellings banned by apps/web/src/lib/copy.test.ts, plus the claims the web must never make.
  const FORBIDDEN: Array<[string, RegExp]> = [
    ['accreditation', /accredit/i],
    ['official operator, partner or agent', /official\s+(operator|partner|agent)/i],
    ['guaranteed entry or place', /guarantee(d|s)?\s+(an?\s+)?(entry|entries|place|start)/i],
    ['American "canceled"/"canceling"', /\bcancel(ed|ing)\b/i],
    ['other American spellings', /\b(color|colors|center|centers|favorite|organize|organization|license|program|traveler|traveling|catalog)\b/i],
  ];
  for (const d of drafts) {
    for (const [name, re] of FORBIDDEN) {
      it(`${d.slug}: no ${name}`, () => expect(all(d)).not.toMatch(re));
    }
  }

  it('uses the Australian "cancelled"', () => expect(terms.body).toMatch(/\bcancelled\b/));
});

describe('terms', () => {
  it('fixes no amount, percentage or date: it refers to the payment plan shown in the booking', () => {
    // The only date in the text is the one the document takes effect, which is not a payment date.
    const text = all(terms).replace(`These terms take effect on ${EFFECTIVE}.`, '');
    expect(text).not.toContain(EFFECTIVE);
    expect(text).not.toMatch(/\$|\bA\$|\bAUD\b|%|per ?cent/i);
    // The one period the text states is the 5-day further period in clause 6.3 (Oscar, 2026-12-04); no other period is allowed.
    const withoutFurtherPeriod = text.replace('a further period of 5 days from the reminder', '');
    expect(withoutFurtherPeriod).not.toMatch(/\b\d+\s*(calendar\s+|business\s+)?(days?|weeks?|months?)\b/i);
    expect(text).not.toMatch(/\b(19|20)\d\d\b/);
    expect(text).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/);
    expect(terms.body).toContain('payment plan shown in your booking before you pay');
  });

  it('makes no GST statement', () => {
    for (const d of drafts) expect(all(d)).not.toMatch(/\bGST\b|goods and services tax/i);
  });

  it('contains the Australian Consumer Law clause and "to the extent permitted by law"', () => {
    expect(terms.body).toContain('Nothing in these terms excludes, restricts or modifies any right or remedy');
    expect(terms.body).toContain('Australian Consumer Law');
    expect(terms.body).toContain('To the extent permitted by law');
  });

  it('every exclusion or "no refund" paragraph is bounded by the law and the ACL clause', () => {
    const exclusion = /(do not|does not|not)\s+(refund|bear|responsible|liable)|no refund/i;
    const hits = paragraphs(terms.body).filter((p) => exclusion.test(p));
    expect(hits.length).toBeGreaterThanOrEqual(4);
    for (const p of hits) {
      expect(p, p).toMatch(/to the extent permitted by law/i);
      expect(p, p).toMatch(/subject to clause 15/i);
    }
  });

  it('has no absolute exclusion phrasing', () => {
    for (const re of [/in no circumstances/i, /under no circumstances/i, /exclud\w* all liability/i, /no liability whatsoever/i, /^no refunds?\b/im, /non-refundable/i]) {
      expect(terms.body).not.toMatch(re);
    }
  });

  it('says we sell as an agent and that insurance is optional', () => {
    expect(terms.body).toContain(`${brand.name} acts as your agent`);
    expect(terms.body).toContain('Travel insurance is optional');
  });

  it('closes the refund rule: any other case gets no refund except under the booking policy, bounded by law and clause 15', () => {
    expect(terms.body).toContain('12.5 In any other case, for example if you cancel for a reason other than an injury, or the injury happened outside the period of cover of your travel insurance, we do not refund the money you have paid, except as clause 12.4 provides. This applies to the extent permitted by law and is subject to clause 15.');
  });

  it("states Oscar's refund rule literally: insurance and an injury within the period of cover; none without insurance", () => {
    expect(terms.body).toContain('we refund the money you have paid us if both of these apply: you had bought travel insurance for the trip, and the injury happened within that insurance’s period of cover');
    expect(terms.body).toContain('if you cancel and you did not buy travel insurance, we do not refund the money you have paid');
  });

  it('contains the adult authorisation for travellers under 18', () => {
    expect(terms.body).toMatch(/under 18.*parent or legal guardian.*authorise/s);
    expect(terms.body).toContain('The minimum age to take part in each race is set by its organiser.');
  });

  it('says new terms must be accepted before the next payment or change, as assertAccepted does', () => {
    expect(terms.body).toContain('each change you make online to a booking, asks you to accept the terms in force at that moment');
    expect(terms.body).toContain('you are asked to read and accept the new version before your next online payment or change');
  });

  describe('operator comparison (12.7)', () => {
    it('clause 2: each service contract is with its supplier or organiser, whose terms bind the customer once confirmed', () => {
      expect(terms.body).toContain('2.2 The contract for each travel service we arrange, such as a hotel, transport, a tour or a race entry, is between you and the supplier or race organiser of that service.');
      expect(terms.body).toContain('apply to you and bind you once your booking is confirmed. We show you those terms, or link to them, when you book, where we have them.');
      expect(terms.body).toContain(`${brand.name} acts as your agent`);
    });

    it('clauses 5 and 8: the booker is 18 or over, has authority for every traveller and tells them before the trip', () => {
      expect(terms.body).toContain('5.4 The person who makes the booking must be 18 or over. They accept these terms for every traveller in it, and confirm that they have authority to do so');
      expect(terms.body).toMatch(/5\.5 Before the trip, the person who makes the booking must tell each other traveller about these terms/);
      expect(terms.body).toContain('8.2 The person who makes a booking must be 18 or over, and confirms under clause 5.4 that they have authority to accept these terms for every traveller on the booking.');
      expect(terms.body).toMatch(/under 18.*parent or legal guardian.*authorise/s);
    });

    it('clause 6.3: a reminder and a reasonable further period, no number of days, no automatic refund', () => {
      const p = paragraphs(terms.body).find((x) => x.startsWith('6.3 '));
      expect(p).toBeDefined();
      expect(p).toContain('we will remind you and give you a further period of 5 days from the reminder, which the reminder states');
      expect(p).toContain('we may treat your booking as cancelled by you');
      expect(p).toContain('clause 12 then apply, subject to clause 15');
      // Oscar's decision (2026-12-04): 5 days is the only number in the clause; no automatic refund of a late payment.
      expect((p ?? '').replace(/^6\.3 /, '').replace('5 days', '').replace(/clause 1[25]/g, '').match(/\d/)).toBeNull();
      expect(p).not.toMatch(/refund/i);
    });

    it('clause 9.3: a change fee is shown before the customer confirms, supplier charges are added, no fixed amount', () => {
      const p = paragraphs(terms.body).find((x) => x.startsWith('9.3 '));
      expect(p).toBeDefined();
      expect(p).toContain('we show you that fee before you confirm the change');
      expect(p).toContain('Any charges made by organisers or suppliers for the change are added');
      expect((p ?? '').replace(/^9\.3 /, '')).not.toMatch(/\d|\$|%/);
    });

    it('clause 4: race entries follow the organiser’s terms, we pass on what the organiser returns, clause 15 is kept', () => {
      const entry = paragraphs(terms.body).filter((x) => /^4\.[456] /.test(x));
      expect(entry).toHaveLength(3);
      expect(entry[0]).toContain('governed by the organiser’s entry terms');
      expect(entry[0]).toContain('do not allow an entry to be transferred');
      expect(entry[0]).toContain('may also change an event');
      expect(entry[1]).toContain('Where we hold the money paid for your entry, we pass on to you whatever the organiser returns to us for it.');
      expect(entry[2]).toBe('4.6 Nothing in this clause limits your rights under clause 15.');
    });

    it('keeps the refund clause 12 and the re-acceptance clause 21.2 literal', () => {
      expect(terms.body).toContain('12. Cancellation by you and refunds');
      expect(terms.body).toContain('12.3 To the extent permitted by law, if you cancel and you did not buy travel insurance, we do not refund the money you have paid. This is subject to clause 15.');
      expect(terms.body).toContain('21.2 Each payment you make, and each change you make online to a booking, asks you to accept the terms in force at that moment.');
      expect(terms.body).toContain('15. Your rights under the Australian Consumer Law');
    });
  });

  it('is titled as the web names it', () => expect(terms.title).toBe('Terms of booking'));
});

describe('privacy', () => {
  it('names race organisers, hotels and transport, and payment and other service providers', () => {
    for (const s of ['Race organisers', 'hotels', 'transport', 'Payment providers', 'Service providers that process information for us']) expect(privacy.body).toContain(s);
  });

  it('says that information goes outside Australia', () => expect(privacy.body).toMatch(/outside Australia/));

  // Task 12.6 (Oscar, 2026-12-04): providers are many, so they are described by category, never by name or country.
  it('describes service providers by category, with no marker for them', () => {
    const [p54] = paragraphs(privacy.body).filter((x) => x.startsWith('5.4 '));
    for (const s of ['hosting and database', 'email delivery', 'payment processing', 'encrypted backups', 'accounting and bookkeeping']) expect(p54, s).toContain(s);
    expect(privacy.body).not.toMatch(/\[TO CONFIRM: [^\]]*(service providers|processors|hosts|locations)/i);
    expect(pendingMarkers(privacy.body).some((m) => /service providers/i.test(m))).toBe(false);
  });

  it('does not invent an analytics category: the site uses no analytics cookies', () => {
    const [p54] = paragraphs(privacy.body).filter((x) => x.startsWith('5.4 '));
    expect(p54).not.toMatch(/analytics/i);
    expect(privacy.body).toContain('We do not use analytics or advertising cookies.');
  });

  it('states the APP 8 steps, the possible overseas storage and the right to ask for the current list', () => {
    const [p62] = paragraphs(privacy.body).filter((x) => x.startsWith('6.2 '));
    const [p63] = paragraphs(privacy.body).filter((x) => x.startsWith('6.3 '));
    expect(p62).toContain('may store or process information outside Australia');
    expect(p62).toContain('ask us at any time, free of charge, for the current list of our service providers and the countries');
    expect(p62).toContain(business.contactEmail!);
    expect(p63).toContain('Australian Privacy Principle 8 of the Privacy Act 1988 (Cth)');
    expect(p63).toContain('consistent with the Australian Privacy Principles');
    expect(p63).not.toMatch(/they they/);
  });

  it('says we do not sell data, without an absolute "shared with no one else" claim', () => {
    expect(privacy.body).toContain('5.7 We do not sell your personal information.');
  });

  it('follows the APPs: access, correction, marketing, security, retention, the OAIC and data breaches', () => {
    for (const s of ['Australian Privacy Principles', 'Access and correction', 'unsubscribe link', 'How we protect it', 'How long we keep it', 'Office of the Australian Information Commissioner', 'Notifiable Data Breaches']) {
      expect(privacy.body).toContain(s);
    }
    // Task 22.7: the link opens a page with a button, so the text does not promise one click.
    expect(privacy.body).not.toMatch(/one[- ]click/i);
  });

  // Task 12.7 (Oscar, 2026-12-04): the guard now accepts ONE bounded sentence in 5.7 that lists every recipient. That exact sentence
  // is removed before the original three patterns run, so they still reject any other "only share"/"never share" wording, and
  // new patterns reject absolute claims such as "no one else", "nobody" and "never shared".
  const BOUNDED_SHARING = 'We share it only with the race organisers (5.1), the suppliers of your booking (5.2), payment providers (5.3), the types of service provider described in 5.4, our accountant (5.5), and the others in the cases described in 5.6.';
  const ABSOLUTE_CLAIMS = [/(do not|never) (share|disclose)[^.]*(anyone|anybody|any other|no one|third part)/i, /only (share|disclose)/i, /(share|disclose)[^.]* only with/i, /\bno one else\b|\bnobody\b|\bnever (shared|disclosed)\b/i];

  it('never claims the information goes to no one else', () => {
    const rest = privacy.body.replace(BOUNDED_SHARING, '');
    expect(rest).not.toBe(privacy.body);
    for (const re of ABSOLUTE_CLAIMS) expect(rest).not.toMatch(re);
  });

  it('allows only the bounded sharing sentence, which names every recipient group in 5.1 to 5.6', () => {
    const [p57] = paragraphs(privacy.body).filter((x) => x.startsWith('5.7 '));
    expect(p57).toContain(BOUNDED_SHARING);
    for (const s of ['race organisers (5.1)', 'suppliers of your booking (5.2)', 'payment providers (5.3)', 'described in 5.4', 'accountant (5.5)', 'described in 5.6']) expect(p57, s).toContain(s);
  });

  it('the guard still rejects absolute claims', () => {
    for (const bad of ['We share your information with no one else.', 'Nobody else sees it.', 'Your details are never shared.', 'We never disclose it to anyone.', 'We only share it with our staff.', 'We disclose it only with you.']) {
      expect(ABSOLUTE_CLAIMS.some((re) => re.test(bad)), bad).toBe(true);
    }
    expect(ABSOLUTE_CLAIMS.some((re) => re.test(BOUNDED_SHARING))).toBe(true); // proves the sentence had to be exempted, not missed
  });

  it('claims only the group consent the terms make the booker give', () => {
    expect(terms.body).toContain('that they may give us the other travellers’ personal information, and that they will show them our privacy policy');
    expect(privacy.body).toContain('When they accept our booking terms, that person confirms that they may give us the other travellers’ personal information and that they will show them this policy.');
  });

  it('says what we do not ask for, without claiming we never hold it', () => {
    expect(privacy.body).toContain('We do not ask for passport or identity document numbers, or for health or dietary information.');
    expect(privacy.body).not.toMatch(/we (never|do not) (collect|hold|store) (passport|health)/i);
  });

  it('mentions the full IP address used for request limits and sent to the card provider', () => {
    expect(privacy.body).toMatch(/full IP address/);
    expect(privacy.body).toContain('your name, email address, phone number and IP address');
  });
});

describe('complaints', () => {
  it('names the outside bodies', () => {
    expect(privacy.body).toContain('Race alerts: the email address you give us and the race or edition you ask about.');
    for (const s of ['Office of Fair Trading Queensland', 'Queensland Civil and Administrative Tribunal', 'Office of the Australian Information Commissioner']) expect(complaints.body).toContain(s);
  });

  it('states the register’s default deadlines and its four outcomes', () => {
    expect(COMPLAINT_TEXT_DAYS).toEqual({ acknowledge: COMPLAINT_SETTINGS.acknowledgeDays.fallback, resolve: COMPLAINT_SETTINGS.resolveDays.fallback });
    expect(complaints.body).toContain(`within ${COMPLAINT_SETTINGS.acknowledgeDays.fallback} calendar days`);
    expect(complaints.body).toContain(`within ${COMPLAINT_SETTINGS.resolveDays.fallback} calendar days`);
    expect(complaints.body).toMatch(/upheld, partly upheld or not upheld, or we may be unable to reach a finding/);
  });
});

describe('business details', () => {
  it('live in one place and are valid', () => {
    expect(business.tradingName).toBe(brand.name);
    expect(isValidAbn(business.abn)).toBe(true);
    expect(isValidAbn('12 614 022 637')).toBe(false);
    expect(isValidAbn('1261402263')).toBe(false);
  });

  it('appear in every draft', () => {
    for (const d of drafts) {
      for (const s of [business.legalName, business.abn, business.address.street, 'South Brisbane QLD 4101', 'Tabiso Run', 'sole trader']) expect(d.body, d.slug).toContain(s);
    }
  });
});

describe('markers for what is still to confirm', () => {
  // Task 12.8: Oscar confirmed the texts on 2026-12-04 and answered the last open points, so no marker is left.
  it('each draft has no pending marker left, never an invented value', () => {
    for (const d of drafts) expect(pendingMarkers(`${d.intro}\n\n${d.body}`), d.slug).toEqual([]);
  });

  it('keeps financial and booking records for 5 years, with no marker (privacy 10.2)', () => {
    expect(paragraphs(privacy.body)).toContain('10.2 We keep financial and booking records for 5 years from the date of the record or the transaction, or for longer where tax or other laws require.');
    expect(privacy.body).not.toMatch(/ask the accountant/i);
  });

  it('says no extra questions are asked and what staff notes must not contain (privacy 2.10), consistent with 2.11', () => {
    const p210 = paragraphs(privacy.body).find((x) => x.startsWith('2.10 '))!;
    expect(p210).toBe('2.10 At the moment we do not ask any extra questions in bookings or customer records. If we add some, we will update this policy first. Notes our staff write about a booking or a request must not include health, passport or identity details.');
    expect(paragraphs(privacy.body).find((x) => x.startsWith('2.11 '))).toMatch(/We do not ask for passport or identity document numbers, or for health or dietary information/);
  });

  it('no settled marker remains: contact and effective date are filled in', () => {
    for (const d of drafts) {
      const text = all(d);
      expect(text, d.slug).not.toContain(MARKERS.contact);
      expect(text, d.slug).not.toMatch(/\[TO CONFIRM: [^\]]*(contact|date this document)/i);
      expect(text, d.slug).not.toContain('(set it when you publish)');
    }
  });

  it('no longer says it is a draft or pending legal review anywhere in the text', () => {
    for (const d of drafts) {
      expect(all(d), d.slug).not.toMatch(/draft|pending legal review/i);
      expect(all(d), d.slug).not.toContain('[TO CONFIRM');
    }
  });

  it('response times carry no marker: privacy keeps "within 30 days" and complaints state our own commitments', () => {
    for (const d of drafts) expect(all(d), d.slug).not.toMatch(/response times/i);
    expect(privacy.body).toContain('We reply within 30 days.');
    expect(paragraphs(privacy.body).filter((x) => /within 30 days/.test(x))).toHaveLength(2);
    expect(complaints.body).toContain('3.2 We aim to acknowledge your complaint within 2 calendar days of receiving it.');
    expect(complaints.body).toMatch(/3\.4 We aim to give you our written answer within 30 calendar days/);
  });
});

describe('contact details', () => {
  it('are the confirmed email and phone number, in a valid form', () => {
    expect(business.contactEmail).toBe('hello@tabisorun.com');
    expect(business.contactPhone).toBe('+61 451 186 841');
    expect(isValidContactEmail(business.contactEmail!)).toBe(true);
    expect(isValidPhone(business.contactPhone!)).toBe(true);
  });

  it('every document says how to reach us by email, phone and post', () => {
    const sentence = 'by email at hello@tabisorun.com, by phone on +61 451 186 841, or by post at 403/7 Hope St, South Brisbane QLD 4101, Australia';
    for (const d of drafts) expect(d.body, d.slug).toContain(`You can contact us ${sentence}.`);
  });

  it('a missing email or phone brings the contact marker back instead of an invented value', () => {
    for (const b of [{ ...business, contactEmail: null }, { ...business, contactPhone: null }]) {
      for (const d of [termsDraft(b, EFFECTIVE), privacyDraft(b, EFFECTIVE), complaintsDraft(b, EFFECTIVE)]) expect(pendingMarkers(d.body)).toContain(MARKERS.contact);
    }
  });
});

describe('effective date', () => {
  it('is the injected date, written in each document, and the texts do not read the clock', () => {
    expect(terms.body).toContain(`These terms take effect on ${EFFECTIVE}.`);
    expect(privacy.body).toContain(`This policy takes effect on ${EFFECTIVE}.`);
    expect(complaints.body).toContain(`This policy takes effect on ${EFFECTIVE}.`);
    const other = termsDraft(business, '10 January 2027');
    expect(other.body).toContain('These terms take effect on 10 January 2027.');
    expect(other.body).not.toContain(EFFECTIVE);
  });

  it('is formatted as a long Australian date in Brisbane time (UTC+10, no daylight saving)', () => {
    expect(formatEffectiveDate(new Date('2026-12-03T00:00:00+10:00'))).toBe('3 December 2026');
    expect(formatEffectiveDate(new Date('2026-12-02T14:30:00Z'))).toBe('3 December 2026'); // 00:30 on the 3rd in Brisbane
    expect(formatEffectiveDate(new Date('2026-12-03T13:59:00Z'))).toBe('3 December 2026'); // 23:59 in Brisbane
    expect(formatEffectiveDate(new Date('2027-01-01T14:00:00Z'))).toBe('2 January 2027');
  });
});

describe('refund by us', () => {
  it('clause 12 says that we refund, not the insurer', () => {
    expect(terms.body).toContain('12.2 After you have paid your deposit, if you cancel because of an injury, we refund the money you have paid us if both of these apply');
    expect(terms.body).not.toMatch(/insurer (will )?(refund|pay|reimburse)|(refund|pay|reimburse)[^.]*\bby (the|your) insur/i);
  });
});
