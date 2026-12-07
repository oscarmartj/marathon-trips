import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PACKAGE_SETUP_STEPS, READINESS_CODES, SALE_STATUSES, type PackageReadinessView } from '@mt/shared';
import { t } from '@/lib/i18n-admin';
import { initPriceForm, reconcilePriceForm, typeInto } from '@/lib/package-setup';
import { participationCell, roomCell, type VersionDetail, type VersionRow } from '@/lib/pricing-panel';
import { InlinePrices, InlinePricesForm, MissingList, PricesStep, SaleStatusStep, SetupChecklist, type PackagePrices } from './package-setup';

// Task 16.3: the pieces of the package page in steps. The whole flow runs in e2e/package-setup.spec.ts.

const readiness = (over: Partial<PackageReadinessView> = {}): PackageReadinessView => ({
  packageId: 'p', saleStatus: 'draft', ready: false, canOpenNow: false,
  missing: [{ code: 'deposit_not_configured', step: 'deposit', message: 'Set the deposit before opening the package' }, { code: 'no_room', step: 'hotels', message: 'x' }],
  steps: { details: 'done', entries: 'not_needed', hotels: 'todo', extras: 'optional', prices: 'todo', deposit: 'todo', publish: 'todo' },
  ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const row = (over: Partial<VersionRow> = {}): VersionRow => ({ id: 'd', packageId: 'p', currency: 'AUD', status: 'draft', version: 2, label: 'Spring prices', validFrom: null, validTo: null, publishedAt: null, createdAt: '2027-01-01T00:00:00Z', ...over });
const draft = (missing: VersionDetail['missing'] = []): VersionDetail => ({ ...row(), rates: { roomRates: [], participationRates: [], extraRates: [] }, missing });
const prices = (over: Partial<PackagePrices> = {}): PackagePrices => ({
  list: { currentId: null, lastId: null, items: [row()] }, access: 'ok', draft: draft(), current: null, choice: { kind: 'draft', draft: row() },
  saved: {}, inForce: null, dropped: 0, canEdit: true, busy: false, unsaved: new Set(), markDirty: () => undefined, save: async () => ({ ok: true, message: '' }), reload: async () => undefined,
  ...over,
} as PackagePrices);

describe('SetupChecklist', () => {
  it('lists the seven steps in order, each linked, with the state the API gives', () => {
    const html = renderToStaticMarkup(<SetupChecklist readiness={readiness()} />);
    for (const step of PACKAGE_SETUP_STEPS) expect(html).toContain(`href="#${step === 'extras' ? 'package-extras-title' : `package-step-${step}-title`}"`);
    const words = text(html);
    expect(words).toMatch(/Step 1:\s+Details\s*:\s*Done/);
    expect(words).toMatch(/Step 2:\s+Race entries\s*:\s*Not needed/);
    expect(words).toMatch(/Step 3:\s+Hotels and rooms\s*:\s*To do/);
    expect(words).toMatch(/Step 4:\s+Extras\s*:\s*Optional/);
  });
});

describe('MissingList and the open button', () => {
  it('has a sentence for every readiness code', () => {
    for (const code of READINESS_CODES) expect(() => t(`admin.catalogue.packages.setup.missing.${code}`)).not.toThrow();
  });
  it('lists what is missing, in the API order', () => {
    const words = text(renderToStaticMarkup(<MissingList readiness={readiness()} id="m" />));
    expect(words.indexOf('Set the deposit')).toBeLessThan(words.indexOf('Add a hotel'));
  });
  it('Open for booking is focusable but inactive while something is missing, the list before it', () => {
    const html = renderToStaticMarkup(<SaleStatusStep saleStatus="draft" version={1} base="/x" readiness={readiness()} onDone={() => undefined} />);
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*aria-describedby="open-missing"[^>]*>Open for booking<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Open for booking/);
    expect(html.indexOf('id="open-missing"')).toBeLessThan(html.indexOf('Open for booking</button>'));
  });
  it('Open for booking is active when the API says the package can open now', () => {
    const html = renderToStaticMarkup(<SaleStatusStep saleStatus="draft" version={1} base="/x" readiness={readiness({ ready: true, canOpenNow: true, missing: [] })} onDone={() => undefined} />);
    expect(html).toMatch(/<button type="button" class="btn" aria-describedby="open-missing">Open for booking<\/button>/);
    expect(text(html)).toContain(t('admin.catalogue.packages.setup.readyToOpen'));
  });
});

describe('sale status text', () => {
  it.each(SALE_STATUSES.map((s) => [s]))('%s has its own sentence', (status) => {
    const words = text(renderToStaticMarkup(<SaleStatusStep saleStatus={status} version={1} base="/x" readiness={readiness({ saleStatus: status })} onDone={() => undefined} />));
    expect(words).toContain(t(`admin.catalogue.packages.saleHelp.${status}`));
    if (status !== 'draft') expect(words).not.toMatch(/draft package is hidden/i);
  });
});

describe('InlinePrices', () => {
  const fields = [{ cell: participationCell('supporter', null), label: 'Price per person (AUD)' }];
  it('the supporter price is suggested at 0, marked as suggested, and needs a confirm', () => {
    const html = renderToStaticMarkup(<InlinePrices id="price-supporter" legend="Supporter (not racing)" fields={fields} prices={prices()} suggestion={{ [fields[0]!.cell]: '0.00' }} />);
    expect(html).toContain('value="0.00"');
    expect(html).toMatch(/aria-describedby="[^"]*-suggested[^"]*"/);
    expect(text(html)).toContain(t('admin.catalogue.packages.setup.prices.suggested'));
    expect(text(html)).toContain('Confirm price for Supporter (not racing)');
  });
  it('a saved supporter price is shown as saved, not suggested', () => {
    const html = renderToStaticMarkup(<InlinePrices id="price-supporter" legend="Supporter" fields={fields} prices={prices({ saved: { [fields[0]!.cell]: '25.00' } })} suggestion={{ [fields[0]!.cell]: '0.00' }} />);
    expect(html).toContain('value="25.00"');
    expect(html).not.toContain('-suggested');
  });
  it('without permission to manage price versions the amounts are text, not inputs', () => {
    const html = renderToStaticMarkup(<InlinePrices id="p1" legend="Room" fields={fields} prices={prices({ canEdit: false, saved: { [fields[0]!.cell]: '10.00' } })} />);
    expect(html).not.toContain('<input');
    expect(text(html)).toContain('A$10.00');
  });
  it('warns before saving when the draft prices things the package no longer has', () => {
    const html = renderToStaticMarkup(<InlinePrices id="p1" legend="Room" fields={fields} prices={prices({ dropped: 2 })} />);
    expect(text(html)).toContain('The draft has 2 saved prices for rooms, distances or extras this package no longer has. Saving removes them.');
  });
  it('shows the amount in force beside the input', () => {
    const html = renderToStaticMarkup(<InlinePrices id="p1" legend="Room" fields={fields} prices={prices({ inForce: { [fields[0]!.cell]: '12.50' } })} />);
    expect(text(html)).toContain('In force: A$12.50');
  });
});

describe('InlinePricesForm after a reload (code review round 3)', () => {
  const R2 = roomCell('r1', 2, 'price');
  const fields = [{ cell: R2, label: 'Price per person, 2 in the room (AUD)' }];
  const render = (form: ReturnType<typeof initPriceForm>, p = prices({ inForce: { [R2]: '380.00' } })) => renderToStaticMarkup(
    <InlinePricesForm id="price-room" legend="Room" fields={fields} prices={p} form={form} suggested={new Set()} errors={new Map()} message={null} onSubmit={() => undefined} onType={() => undefined} />,
  );
  const saw400 = initPriceForm({ [R2]: '400.00' }, { [R2]: '400.00' });

  it('a typed cell whose saved price changed shows the new price, says was/now (described by the input, announced), and cannot be saved as is', () => {
    const after = reconcilePriceForm(typeInto(saw400, R2, '450'), [R2], { [R2]: '500.00' }, { [R2]: '500.00' });
    const html = render(after);
    expect(html).toContain('value="500.00"');
    expect(html).not.toContain('value="450"');
    expect(html).toMatch(/aria-describedby="[^"]*price-room-room_r1_2_price-changed[^"]*"/);
    const words = text(html);
    expect(words).toContain('Changed elsewhere while you were typing: was A$400.00, now A$500.00.');
    expect(html).toMatch(/<p role="status"[^>]*>Prices changed elsewhere in Room: 1\./);
    expect(html).toMatch(/<button class="btn" type="submit" disabled=""/);
    expect(words).not.toContain(t('admin.catalogue.packages.setup.prices.unsaved'));
  });
  it('a typed cell whose saved price did not change keeps the typed text, shows the draft price beside it, and can be saved', () => {
    const after = reconcilePriceForm(typeInto(saw400, R2, '450'), [R2], { [R2]: '400.00' }, { [R2]: '400.00' });
    const html = render(after);
    expect(html).toContain('value="450"');
    expect(text(html)).toContain('In the draft: A$400.00');
    expect(text(html)).toContain('In force: A$380.00');
    expect(html).toMatch(/aria-describedby="[^"]*-draft[^"]*"/);
    expect(html).not.toContain('-changed');
    expect(html).toMatch(/<button class="btn" type="submit">/);
  });
  it('an untouched cell shows no draft line (the input already shows the draft price)', () => {
    expect(render(saw400)).not.toContain('In the draft');
  });
});

describe('PricesStep', () => {
  const render = (p: PackagePrices, kinds: string[] = ['runner_own_entry', 'supporter']) => renderToStaticMarkup(<PricesStep packageId="p" currency="AUD" prices={p} kinds={new Set(kinds)} onPublished={() => undefined} />);
  it('offers the supporter price only when supporters can book', () => {
    expect(render(prices())).toContain('id="price-supporter-part_supporter_-"');
    expect(render(prices(), ['runner_own_entry'])).not.toContain('price-supporter');
  });
  it('publishing is blocked while a price on the page is unsaved', () => {
    expect(text(render(prices({ unsaved: new Set(['price-room-r1']) })))).toContain(t('admin.pricing.publish.blocked.unsaved'));
  });
  it('publishing is blocked while the draft lacks prices', () => {
    expect(text(render(prices({ draft: draft([{ kind: 'extra', extraId: 'x' }]) })))).toContain(t('admin.pricing.publish.blocked.incomplete'));
  });
  it('a saved, complete draft can be published, under its own heading and ids', () => {
    const html = render(prices());
    expect(text(html)).not.toContain(t('admin.pricing.publish.blocked.unsaved'));
    expect(html).toContain('id="package-publish-prices-title"');
    expect(html).not.toContain('id="publish-title"');
    expect(text(html)).toContain('Publish these prices');
  });
  it('says when an old draft is left alone', () => {
    expect(text(render(prices({ draft: null, choice: { kind: 'stale', draft: row() } })))).toContain('older than the prices in force');
  });
  it('no permission to see prices: says so, no inputs', () => {
    const html = render(prices({ access: 'forbidden' }));
    expect(text(html)).toContain(t('admin.catalogue.packages.setup.prices.noAccess'));
    expect(html).not.toContain('<input');
  });
});
