'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { bpsToPercent, dollarsToMinor, enAU, minorToDollars, percentToBps } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import type { WizardStep } from '@/lib/new-trip-panel';
import { extraCell, formatMinor, parseMoney } from '@/lib/pricing-panel';
import { Status } from '../../auth/field';
import { PreviewPanel } from '../pricing/preview-panel';
import type { PricedPackage } from '../pricing/pricing-types';
import { catalogueError } from './kit';
import { NewExtraRow } from './package-editor-forms';
import { usePackagePrices } from './package-setup';
import { PriceGrid, usePriceGrid } from './price-grid';
import { GoLiveStep } from './new-trip-go-live';
import { ErrorSummary, StepActions, WField, describedBy, type Problem, type StepProps } from './new-trip';

const P = 'admin.newTrip.prices';

/**
 * Steps 4 to 6 share the package's prices (`usePackagePrices`) and the one price grid (`usePriceGrid`) of 19.6, so what
 * is typed on step 5 and not saved is known on step 6.
 */
export function PackageSteps(props: StepProps & { step: WizardStep }) {
  const { trip, step } = props;
  const pkg = trip.pkg!;
  const prices = usePackagePrices(pkg.id, pkg, trip.reload);
  const grid = usePriceGrid(prices, pkg);
  if (step === 'extras') return <ExtrasStep {...props} prices={prices} />;
  if (step === 'prices') return <PricesStep {...props} prices={prices} grid={grid} />;
  return <GoLiveStep {...props} prices={prices} grid={grid} />;
}
type Prices = ReturnType<typeof usePackagePrices>;
type Grid = ReturnType<typeof usePriceGrid>;

const money = (text: string | undefined) => {
  const r = parseMoney(text ?? '');
  return r.ok ? formatMinor(r.minor) : '';
};

/** Step 4 (optional): the extras this package offers, and "New extra" (name, kind and price in one row, 19.6). */
function ExtrasStep({ trip, next, back, prices }: StepProps & { prices: Prices }) {
  const pkg = trip.pkg!;
  return (
    <div className="stack">
      {pkg.extras.length > 0 ? (
        <ul>
          {pkg.extras.map((x) => {
            const price = money(prices.saved[extraCell(x.id)]);
            return <li key={x.id}>{price ? t(`${P}.extraLine`, { name: enAU(x.name), price }) : t(`${P}.extraLineNoPrice`, { name: enAU(x.name) })}</li>;
          })}
        </ul>
      ) : <p>{t(`${P}.noExtras`)}</p>}
      <NewExtraRow raceId={pkg.edition.raceId} packageId={pkg.id} currency={pkg.currency} prices={prices} onChanged={() => { void trip.reload(); void prices.reload(); }} />
      <form method="post" className="form" aria-label={t('admin.newTrip.steps.extras')} onSubmit={(e) => { e.preventDefault(); next(); }}>
        <StepActions busy={false} onBack={back} label={pkg.extras.length > 0 ? t('admin.newTrip.continue') : t(`${P}.skipExtras`)} />
      </form>
    </div>
  );
}

type DepositMode = 'per_person' | 'per_booking' | 'percent';

/**
 * Step 5: the one price grid (saved into the draft, nothing published yet), the deposit, and a quote from the pricing
 * engine for a sample booking. Amounts typed in dollars become cents by cutting text, as the package page does.
 */
function PricesStep({ trip, next, back, prices, grid }: StepProps & { prices: Prices; grid: Grid }) {
  const pkg = trip.pkg!;
  const d = pkg.deposit;
  const [mode, setMode] = useState<DepositMode>(d?.mode ?? 'per_person');
  const [amount, setAmount] = useState(d && d.mode !== 'percent' ? minorToDollars(d.amountMinor) : '');
  const [percent, setPercent] = useState(d && d.mode === 'percent' ? bpsToPercent(d.bps) : '');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  function err(id: string) { return problems.find(function about(p) { return p.field === id; })?.text ?? null; }
  const versions = prices.list?.items ?? [];
  const previewVersion = prices.draft?.id ?? prices.current?.id ?? null;

  async function submit() {
    if (busy) return;
    setFailure(null);
    // The API's own limits, checked before anything is sent: a percentage from 0.01 to 100, an amount above 0 and at most
    // A$1,000,000 (cents compared as text of digits, no arithmetic).
    const deposit = mode === 'percent' ? (() => { const bps = percentToBps(percent); return bps === null ? null : { mode, bps }; })() : (() => { const minor = dollarsToMinor(amount); return minor === null || minor === '0' || minor.length > 9 || (minor.length === 9 && minor > '100000000') ? null : { mode, amountMinor: minor }; })();
    const found: Problem[] = deposit ? [] : [{ field: mode === 'percent' ? 'new-trip-deposit-percent' : 'new-trip-deposit-amount', text: t(mode === 'percent' ? 'admin.newTrip.errors.depositPercent' : 'admin.newTrip.errors.depositAmount') }];
    setProblems(found);
    if (found.length > 0) return;
    setBusy(true);
    let moveOn = false;
    try {
      if (grid.dirty && !(await grid.save())) {
        setFailure(t(`${P}.failGrid`));
        return;
      }
      const same = d !== null && JSON.stringify(d) === JSON.stringify(deposit);
      if (!same) {
        const r = await api(`/admin/catalogue/packages/${pkg.id}`, { method: 'PATCH', body: { deposit, version: pkg.version } });
        if (!(r.status >= 200 && r.status < 300)) {
          setFailure(t(`${P}.failDeposit`, { error: catalogueError(r) }));
          return;
        }
      }
      moveOn = true;
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      await trip.reload();
      setBusy(false);
      if (moveOn) next();
    }
  }

  return (
    <div className="stack">
      <p>{t('admin.catalogue.packages.editor.grid.help')}</p>
      <PriceGrid grid={grid} prices={prices} currency={pkg.currency} packageId={pkg.id} />
      {previewVersion && versions.length > 0 ? (
        <details className="card">
          <summary>{t(`${P}.preview`)}</summary>
          <PreviewPanel pkg={pkg as unknown as PricedPackage} versions={versions} defaultVersionId={previewVersion} rules={[]} packageId={pkg.id} />
        </details>
      ) : null}
      <form method="post" className="form stack" noValidate aria-labelledby="new-trip-deposit-title" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h3 id="new-trip-deposit-title">{t(`${P}.depositTitle`)}</h3>
        <ErrorSummary problems={problems} />
        <p>{t('admin.catalogue.packages.depositHelp')}</p>
        <WField id="new-trip-deposit-mode" label={t('admin.catalogue.packages.depositMode')}>
          <select id="new-trip-deposit-mode" value={mode} onChange={(e) => setMode(e.target.value as DepositMode)}>
            {(['per_person', 'per_booking', 'percent'] as const).map((m) => <option key={m} value={m}>{t(`admin.catalogue.packages.depositModes.${m}`)}</option>)}
          </select>
        </WField>
        {mode === 'percent' ? (
          <WField id="new-trip-deposit-percent" label={t('admin.catalogue.packages.depositPercentField')} hint={t('admin.catalogue.packages.depositPercentHint')} error={err('new-trip-deposit-percent')}>
            <input id="new-trip-deposit-percent" type="text" inputMode="decimal" value={percent} aria-describedby={describedBy('new-trip-deposit-percent', true, !!err('new-trip-deposit-percent'))} onChange={(e) => setPercent(e.target.value)} />
          </WField>
        ) : (
          <WField id="new-trip-deposit-amount" label={t('admin.catalogue.packages.depositAmount', { currency: pkg.currency })} hint={t('admin.catalogue.packages.depositAmountHint')} error={err('new-trip-deposit-amount')}>
            <input id="new-trip-deposit-amount" type="text" inputMode="decimal" value={amount} aria-describedby={describedBy('new-trip-deposit-amount', true, !!err('new-trip-deposit-amount'))} onChange={(e) => setAmount(e.target.value)} />
          </WField>
        )}
        <p className="field__hint">{t(`${P}.notPublished`)}</p>
        <Status message={failure} />
        <StepActions busy={busy || prices.busy} onBack={back} />
      </form>
    </div>
  );
}
