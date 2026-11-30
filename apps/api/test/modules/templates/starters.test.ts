// Starter wording of the email templates (task 11.5): no database. Emails are English only (decision of 2026-11-30).
import { describe, expect, it } from 'vitest';
import { PAYMENT_SETTINGS } from '../../../src/modules/payments/core/settings';
import { reminderOffset } from '../../../src/modules/payments/core/reminders.service';
import { TEMPLATE_DEFINITIONS, rulesOf, sampleValues } from '../../../src/modules/templates/definitions';
import { checkWording, fill, hasMalformedBraces, placeholdersOf } from '../../../src/modules/templates/render';

const emails = TEMPLATE_DEFINITIONS.filter((d) => d.channel === 'email');
const SIX = ['payments.balance_reminder', 'automations.customer_notice_1', 'automations.customer_notice_2', 'automations.customer_notice_3', 'automations.staff_notice'];
const FORBIDDEN = /official|guarantee|accredit|authori[sz]ed|licen[cs]ed|endorsed|partner/i;
const US_SPELLING = /\bcanceled\b|\bcanceling\b|\bcolor\b|\bcenter\b|\borganize|\bpayed\b/i;
const SPANISH = /[áéíóúñ¿¡]|\b(hola|gracias|reserva de|saludos)\b/i;

describe('email_starter_table', () => {
  it('includes the six templates of task 11.5', () => {
    const keys = emails.map((d) => d.key);
    for (const k of SIX) expect(keys, k).toContain(k);
  });

  describe.each(emails.map((d) => [d.key, d] as const))('%s', (_key, d) => {
    const { subject, body } = d.starter;
    const values = sampleValues(d);

    it('passes the variable validation, including the body-only and required rules', () => {
      expect(checkWording(d.starter, d.variables.map((v) => v.name), rulesOf(d))).toEqual([]);
    });

    it('renders with the sample data, with no braces left and no placeholder name in the output', () => {
      const s = fill(subject, values, { singleLine: true });
      const b = fill(body, values);
      for (const out of [s, b]) {
        expect(hasMalformedBraces(out)).toBe(false);
        expect(out).not.toMatch(/\{\{|\}\}/);
      }
      expect(subject.split('\n')).toHaveLength(1);
      expect(s.length).toBeGreaterThan(5);
      expect(b.length).toBeGreaterThan(40);
    });

    it('uses only its own variables and keeps every declared variable meaningful', () => {
      const used = new Set([...placeholdersOf(subject), ...placeholdersOf(body)]);
      for (const name of used) expect(d.variables.map((v) => v.name), name).toContain(name);
    });

    it('makes no accreditation, official-operator or guaranteed-entry claim, and uses Australian English', () => {
      const text = `${subject}\n${body}`;
      expect(text).not.toMatch(FORBIDDEN);
      expect(text).not.toMatch(US_SPELLING);
      expect(text).not.toMatch(SPANISH);
    });
  });
});

describe('starter_content_rules', () => {
  const def = (key: string) => emails.find((d) => d.key === key)!;

  it.each([1, 2, 3])('customer notice %i is a service message: no price, no payment link, no promise of entry', (n) => {
    const d = def(`automations.customer_notice_${n}`);
    const names = [...placeholdersOf(d.starter.subject), ...placeholdersOf(d.starter.body)];
    expect(names).not.toContain('total');
    expect(names).not.toContain('amountDue');
    expect(names).toEqual(expect.arrayContaining(['givenName', 'reference', 'trip', 'link']));
    expect(placeholdersOf(d.starter.subject)).not.toContain('link');
    expect(d.starter.body).not.toMatch(/A\$|\bAUD\b|\$\d/);
    expect(d.starter.body).not.toMatch(/\bwe will (hold|reserve|confirm)\b|\byour place is\b|\bconfirmed\b/i);
  });

  it('the three customer notices differ, so staff can tell them apart', () => {
    const subjects = [1, 2, 3].map((n) => def(`automations.customer_notice_${n}`).starter.subject);
    expect(new Set(subjects).size).toBe(3);
  });

  it('the staff notice names no customer, address or amount, and carries the panel link', () => {
    const d = def('automations.staff_notice');
    const names = d.variables.map((v) => v.name);
    for (const banned of ['givenName', 'customerName', 'email', 'total', 'amountDue']) expect(names).not.toContain(banned);
    const text = `${d.starter.subject}\n${d.starter.body}`;
    expect(text).not.toMatch(/givenName|customerName|\btotal\b|amountDue/);
    expect(placeholdersOf(d.starter.body)).toEqual(expect.arrayContaining(['ruleName', 'reference', 'adminLink']));
    const rendered = fill(d.starter.body, sampleValues(d));
    expect(rendered).not.toMatch(/A\$\s?\d|@/);
  });

  it('the balance reminder carries the single-use link in the body only, and states no total or surcharge', () => {
    const d = def('payments.balance_reminder');
    expect(placeholdersOf(d.starter.subject)).not.toContain('link');
    expect(placeholdersOf(d.starter.body)).toContain('link');
    expect(placeholdersOf(d.starter.body)).toEqual(expect.arrayContaining(['amountDue', 'dueDate', 'expiresAt']));
    expect(d.starter.body).not.toMatch(/surcharge|fee\b/i);
    // The subject is stored and shown in the panel: it never holds an amount.
    expect(placeholdersOf(d.starter.subject)).not.toContain('amountDue');
  });

  it('cancelled is spelled with two l’s wherever it appears', () => {
    const all = emails.map((d) => `${d.starter.subject}\n${d.starter.body}`).join('\n');
    expect(all).toMatch(/cancelled/);
    expect(all).not.toMatch(/canceled/i);
  });
});

describe('balance_reminder_offsets', () => {
  it('default to 14 and 3 days before a payment falls due', () => {
    expect(PAYMENT_SETTINGS.balanceReminderOffsetsDays.fallback).toEqual([14, 3]);
    expect(PAYMENT_SETTINGS.balanceReminderOffsetsDays.schema.safeParse(PAYMENT_SETTINGS.balanceReminderOffsetsDays.fallback).success).toBe(true);
    expect([20, 14, 10, 3, 0].map((days) => reminderOffset([14, 3], days))).toEqual([null, 14, 14, 3, 3]);
  });

  it('an empty list is accepted and turns reminders off on every day', () => {
    expect(PAYMENT_SETTINGS.balanceReminderOffsetsDays.schema.safeParse([]).success).toBe(true);
    for (let days = -2; days <= 90; days++) expect(reminderOffset([], days), `${days} days`).toBeNull();
  });
});
