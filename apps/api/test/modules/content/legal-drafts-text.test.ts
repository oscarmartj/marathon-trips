import { describe, expect, it } from 'vitest';
import { brand, business, createPageSchema, isValidAbn } from '@mt/shared';
import { COMPLAINT_SETTINGS } from '../../../src/modules/complaints/settings';
import { COMPLAINT_TEXT_DAYS } from '../../../src/modules/content/legal-drafts/complaints';
import { paragraphs } from '../../../src/modules/content/support';
import { MARKERS, complaintsDraft, legalDrafts, pendingMarkers, privacyDraft, termsDraft } from '../../../src/modules/content/legal-drafts';

// Task 12.3, criterion (f): the drafts' own rules (plan docs/plans/12.3-legal-pages.md, section 7). No database.

const drafts = legalDrafts();
const terms = termsDraft(business);
const privacy = privacyDraft(business);
const complaints = complaintsDraft(business);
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
    const text = all(terms);
    expect(text).not.toMatch(/\$|\bA\$|\bAUD\b|%|per ?cent/i);
    expect(text).not.toMatch(/\b\d+\s*(calendar\s+|business\s+)?(days?|weeks?|months?)\b/i);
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

  it('is titled as the web names it', () => expect(terms.title).toBe('Terms of booking'));
});

describe('privacy', () => {
  it('names race organisers, hotels and transport, and payment and other service providers', () => {
    for (const s of ['Race organisers', 'hotels', 'transport', 'Payment providers', 'Service providers that process information for us']) expect(privacy.body).toContain(s);
  });

  it('says that information goes outside Australia', () => expect(privacy.body).toMatch(/outside Australia/));

  it('follows the APPs: access, correction, marketing, security, retention, the OAIC and data breaches', () => {
    for (const s of ['Australian Privacy Principles', 'Access and correction', 'one-click unsubscribe', 'How we protect it', 'How long we keep it', 'Office of the Australian Information Commissioner', 'Notifiable Data Breaches']) {
      expect(privacy.body).toContain(s);
    }
  });

  it('never claims the information goes to no one else', () => {
    for (const re of [/(do not|never) (share|disclose)[^.]*(anyone|anybody|any other|no one|third part)/i, /only (share|disclose)/i, /(share|disclose)[^.]* only with/i]) {
      expect(privacy.body).not.toMatch(re);
    }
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
  it('each draft leaves exactly the expected gaps, never an invented value', () => {
    const contact = business.contactEmail ? [] : [MARKERS.contact];
    expect(pendingMarkers(terms.body)).toEqual([MARKERS.effectiveDate, MARKERS.draftNotice, ...contact]);
    expect(pendingMarkers(privacy.body)).toEqual([MARKERS.effectiveDate, MARKERS.draftNotice, ...contact, MARKERS.customFields, MARKERS.processors, MARKERS.retention, MARKERS.responseTimes]);
    expect(pendingMarkers(complaints.body)).toEqual([MARKERS.effectiveDate, MARKERS.draftNotice, ...contact, MARKERS.responseTimes]);
  });

  it('says it is a draft only inside a marker, so the command reports it and it cannot be missed', () => {
    for (const d of drafts) {
      expect(pendingMarkers(d.intro), d.slug).toEqual([MARKERS.draftNotice]);
      const withoutMarkers = all(d).replace(/\[TO CONFIRM: [^\]]+\]/g, '');
      expect(withoutMarkers, d.slug).not.toMatch(/draft|pending legal review/i);
    }
  });

  it('every response time is marked to be confirmed', () => {
    for (const d of [privacy, complaints]) {
      for (const p of paragraphs(d.body).filter((x) => /\bwithin \d+ (calendar )?days\b/.test(x))) expect(p).toContain(`[TO CONFIRM: ${MARKERS.responseTimes}]`);
    }
  });

  it('an email given in the business details replaces the contact marker', () => {
    const withEmail = { ...business, contactEmail: 'hello@example.com' };
    for (const d of [termsDraft(withEmail), privacyDraft(withEmail), complaintsDraft(withEmail)]) {
      expect(pendingMarkers(d.body)).not.toContain(MARKERS.contact);
      expect(d.body).toContain('by email at hello@example.com');
    }
  });
});
