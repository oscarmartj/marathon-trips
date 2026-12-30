'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PARTICIPATION_TYPES, ROOM_TYPES, type PackageReadinessView } from '@mt/shared';
import { api } from '@/lib/api-client';
import { PricesNotCopiedFromUrl, duplicateRedirect } from './duplicate-notice';
import { bpsToPercent, dollarsToMinor, duplicateDates, duplicateName, enAU, minorToDollars, percentToBps, wholeNumber, withEnAU, withOptionalEnAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { CREATE_POOL, defaultPoolChoice, entryPoolLabel, findPool, poolsErrorKey } from './stock-pools';
import { MISSING_PRICE_FRAGMENT, occupancyFor, roomTypePoolLabel } from '@/lib/package-editor-panel';
import { Status } from '../../auth/field';
import { problemMessage, useCustomFieldForm } from '../custom-fields/custom-field-inputs';
import { ActionButton, type ApiCall, EntityForm, type Outcome, Section, catalogueError, outcome, useLoad } from './kit';
import { InstantBookingSection } from './instant-booking-section';
import { MoveDatesPanel, type RefusedDates, alignText, outOfStepText, refusedDates, refusedText } from './move-dates';
import { GoLiveChecklist, saleStatusHelp, useGoLive } from './go-live-checklist';
import { SaleStatusStep, SetupChecklist, stepSectionId, usePackagePrices } from './package-setup';
import { PriceGrid, focusPriceCell, usePriceGrid } from './price-grid';
import { PackageActionBar } from './package-action-bar';
import { NewExtraRow, NewHotelForm, OccupancyField, PlacesField } from './package-editor-forms';
import { SectionCard } from '../kit';
import { PackageExtrasSection } from './package-extras-section';
import type { OfferedExtra } from './race-extras';
import { hotelChoices, type HotelRow } from './hotel-choices';
import type { RaceView } from './race-detail';

type Deposit = { mode: 'per_person' | 'per_booking'; amountMinor: string } | { mode: 'percent'; bps: number } | null;
interface PoolRef {
  id: string;
  label: string;
}
interface PackageView {
  customFields?: Record<string, unknown>;
  id: string;
  editionId: string;
  slug: string;
  name: unknown;
  saleStatus: string;
  checkInDate: string;
  checkOutDate: string;
  balanceDueDate: string;
  includes: unknown;
  excludes: unknown;
  autoConfirmOnDeposit: boolean;
  deposit: Deposit;
  minTravellers: number;
  maxTravellers: number;
  maxExtraNightsBefore: number;
  maxExtraNightsAfter: number;
  currency: string;
  version: number;
  edition: { id: string; year: number; raceId: string; race: { id: string; slug: string; isDemo: boolean; status: string } };
  participationOptions: Array<{ type: string; enabled: boolean }>;
  entryOptions: Array<{ id: string; raceDistance: { id: string; name: unknown }; entryPool: PoolRef }>;
  hotels: Array<{
    id: string;
    hotel: { id: string; name: string; city: string };
    rooms: Array<{ id: string; roomType: string; name: unknown; minOccupancy: number; maxOccupancy: number; roomPool: PoolRef }>;
  }>;
  extras: OfferedExtra[];
}
interface PoolView extends PoolRef {
  kind: string;
  capacity?: number;
}
const pick = (keys: readonly string[], prefix: string) => keys.map((k) => ({ value: k, label: t(`${prefix}.${k}`) }));
function poolsOfKind(pools: PoolView[] | null, kind: string): PoolView[] {
  return (pools ?? []).filter((p) => p.kind === kind);
}
const poolOptions = (pools: PoolView[] | null, kind: string, none?: string) => [
  ...(none ? [{ value: '', label: none }] : []),
  ...(pools ?? []).filter((p) => p.kind === kind).map((p) => ({ value: p.id, label: p.label })),
];

/**
 * A package, set up in steps (task 16.3) and reshaped around one main action (task 19.6, plan docs/plans/19.6.md):
 * details and who can book (booking rules folded under their values), race entries and rooms with "Places available"
 * (one stock per distance and per room type by default), hotels made in place, extras made in place with their price,
 * one grid of prices, the deposit and the sale status. A sticky bar at the bottom holds the main action ("Publish
 * changes" or "Open for booking"), "Discard" and "More" (duplicate, preview, price history). Each step is marked done or
 * to do by the API's readiness check, and nothing about a price is worked out here.
 */
export function PackageDetail({ id }: { id: string }) {
  const { data: pkg, error, reload } = useLoad<PackageView>(`/admin/catalogue/packages/${id}`);
  const { data: race, error: raceError } = useLoad<RaceView>(pkg ? `/admin/catalogue/races/${pkg.edition.raceId}` : null);
  const { data: pools, error: poolsError, reload: reloadPools } = useLoad<PoolView[]>(pkg ? `/admin/catalogue/editions/${pkg.editionId}/pools` : null);
  const { data: hotels, error: hotelsError, reload: reloadHotels } = useLoad<HotelRow[]>(pkg ? '/admin/catalogue/hotels' : null);
  // Task 19.fix-5 (review): a read has settled when it answered, either way. Forms mount once what they depend on has
  // settled, so a late answer cannot mount them again; a refused or failed read is said, and the form works without it.
  const raceSettled = race !== null || raceError !== null;
  const poolsSettled = pools !== null || poolsError !== null;
  const hotelsSettled = hotels !== null || hotelsError !== null;
  const { data: readiness, reload: reloadReadiness } = useLoad<PackageReadinessView>(`/admin/catalogue/packages/${id}/readiness`);
  // Task 22.1: bookings that are not on the package's dates (sold before a move took them along). Nothing without the bookings permission.
  const { data: bookingDates, reload: reloadBookingDates } = useLoad<{ liveBookings: number; outOfStep: number }>(`/admin/bookings/packages/${id}/dates`);
  const prices = usePackagePrices(id, pkg, reloadReadiness);
  const grid = usePriceGrid(prices, pkg);
  // Task 19.5: what is left before this package is on sale, and what the website really shows (19.6: this package always).
  const goLive = useGoLive(pkg?.editionId, id);
  // Task 19.fix-9: the go-live list and an address ending in "#grid-missing" or "#grid-<price>" put focus on a price: the
  // one named, else the first the API says is missing, else the heading of the prices step (read-only, nothing missing).
  const missingNow = grid.missing;
  const focusPrice = useCallback((cell: string | null) => {
    const target = cell ?? missingNow?.[0]?.cell ?? null;
    if (target && focusPriceCell(target)) return;
    focusHeading(`${stepSectionId('prices')}-title`);
  }, [missingNow]);
  const fragmentDone = useRef(false);
  useEffect(() => {
    if (fragmentDone.current) return;
    const fragment = window.location.hash.slice(1);
    if (!fragment.startsWith('grid-')) {
      fragmentDone.current = true;
      return;
    }
    // Once, after the package and its prices were read (the grid's inputs and the API's report of what is missing).
    // Review 19.fix-9 (code, minor 2): and after the session was read, which decides whether the grid has inputs at all.
    if (!pkg || prices.access === 'loading' || (prices.access === 'ok' && !prices.list) || !prices.sessionRead) return;
    fragmentDone.current = true;
    if (fragment === MISSING_PRICE_FRAGMENT) {
      focusPrice(null);
      return;
    }
    const el = document.getElementById(fragment);
    if (el instanceof HTMLInputElement) {
      el.scrollIntoView({ block: 'center' });
      el.focus();
    } else focusHeading(`${stepSectionId('prices')}-title`);
  }, [pkg, prices.access, prices.list, prices.sessionRead, focusPrice]);
  const [showAllHotels, setShowAllHotels] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState(false);
  // Task 22.1: dates the API refused because bookings were sold with the old ones, and the outcome of moving them together.
  const [refused, setRefused] = useState<RefusedDates | null>(null);
  const [movedMessage, setMovedMessage] = useState<string | null>(null);
  const cf = useCustomFieldForm('Package', pkg?.customFields, false, 'package-cf');
  useEffect(() => {
    if (!showDuplicate) return;
    const first = document.getElementById('duplicate-targetEditionId');
    first?.scrollIntoView({ block: 'center' });
    first?.focus();
  }, [showDuplicate]);
  if (!pkg) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;

  const hotelIds = pkg.hotels.map((x) => x.hotel.id);
  const choices = hotelChoices(hotels ?? [], hotelIds, race ?? undefined, showAllHotels);
  const city = race?.city ?? '';
  const base = `/admin/catalogue/packages/${id}`;
  const distances = race?.distances ?? [];
  const distanceName = (distanceId: string) => enAU(distances.find((d) => d.id === distanceId)?.name);
  // One refresh after any change: the package, its stock, the checklist and the prices (versions and what the draft lacks).
  const done = () => {
    void reload();
    void reloadPools();
    void reloadHotels();
    void reloadReadiness();
    void prices.reload();
    void goLive.reload();
    void reloadBookingDates();
  };
  /**
   * The stock id for a room or entry option. "Create new stock" makes the pool first (or reuses one with that name that now
   * exists, so a retry after a failed second step does not make a duplicate); the pool list reloads either way.
   */
  const stockFor = async (kind: 'room' | 'entry', choice: string, label: string, capacityText: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> => {
    if (choice !== CREATE_POOL) return { ok: true, id: choice };
    const existing = findPool(pools, kind, label);
    if (existing) return { ok: true, id: existing.id };
    const capacity = wholeNumber(capacityText);
    if (capacity === undefined || capacity < 0 || capacity > 100000) return { ok: false, message: t('admin.catalogue.packages.editor.placesInvalid') };
    const r = await api<{ id: string }>(`/admin/catalogue/editions/${pkg.editionId}/pools`, { method: 'POST', body: { kind, label, capacity } });
    void reloadPools();
    if (r.status !== 201) return { ok: false, message: catalogueError(r) };
    return { ok: true, id: (r.body as { id: string }).id };
  };
  const save = async (call: ApiCall, okText = t('admin.catalogue.common.saved')): Promise<Outcome> => {
    const o = await outcome(call, okText);
    if (o.ok) done();
    return o;
  };
  const participation = new Set(pkg.participationOptions.filter((o) => o.enabled).map((o) => o.type));
  const offersNights = pkg.maxExtraNightsBefore + pkg.maxExtraNightsAfter > 0;
  // Task 16.4: the package can be copied into its own edition too.
  const editions = race?.editions?.length ? race.editions : [{ id: pkg.editionId, year: pkg.edition.year }];
  const rules = [
    t('admin.catalogue.packages.editor.rules.travellers', { min: pkg.minTravellers, max: pkg.maxTravellers }),
    offersNights ? t('admin.catalogue.packages.editor.rules.nights', { before: pkg.maxExtraNightsBefore, after: pkg.maxExtraNightsAfter }) : t('admin.catalogue.packages.editor.rules.noNights'),
    t(pkg.autoConfirmOnDeposit ? 'admin.catalogue.packages.editor.rules.autoConfirm' : 'admin.catalogue.packages.editor.rules.manualConfirm'),
  ].join(' · ');
  const roomPools = poolsOfKind(pools, 'room');
  const entryPools = poolsOfKind(pools, 'entry');

  return (
    <div className="stack package-editor">
      <h2>{enAU(pkg.name) || pkg.slug}</h2>
      <PricesNotCopiedFromUrl />
      {pkg.edition.race.isDemo ? <p className="notice" role="note">{t('admin.catalogue.races.demoNotice')}</p> : null}

      <GoLiveChecklist goLive={goLive} packageId={id} onChanged={done} prices={{ missing: prices.access === 'ok' ? grid.missing : null, onGo: focusPrice, canFill: prices.canEdit }} />

      <SetupChecklist readiness={readiness} />

      <Section id={stepSectionId('details')} title={t('admin.catalogue.packages.setup.stepTitles.details')}>
        <h3>{t('admin.catalogue.packages.detailsTitle')}</h3>
        {bookingDates && bookingDates.outOfStep > 0 && !refused ? (
          <div className="notice stack" role="note">
            <p>{outOfStepText(bookingDates.outOfStep)}</p>
            <p><button className="btn" type="button" onClick={() => { setMovedMessage(null); setRefused({ bookings: bookingDates.outOfStep, dates: { checkInDate: pkg.checkInDate, checkOutDate: pkg.checkOutDate, balanceDueDate: pkg.balanceDueDate }, align: true }); }}>{alignText(bookingDates.outOfStep)}</button></p>
          </div>
        ) : null}
        <EntityForm
          key={pkg.version}
          id="package"
          fields={[
            { key: 'name', label: t('admin.catalogue.packages.fields.name'), type: 'text', required: true, maxLength: 150 },
            { key: 'slug', label: t('admin.catalogue.packages.fields.slug'), type: 'text', required: true, maxLength: 80 },
            { key: 'checkInDate', label: t('admin.catalogue.packages.fields.checkInDate'), type: 'date', required: true },
            { key: 'checkOutDate', label: t('admin.catalogue.packages.fields.checkOutDate'), type: 'date', required: true },
            { key: 'balanceDueDate', label: t('admin.catalogue.packages.fields.balanceDueDate'), type: 'date', required: true },
            { key: 'includes', label: t('admin.catalogue.packages.fields.includes'), type: 'textarea', maxLength: 5000 },
            { key: 'excludes', label: t('admin.catalogue.packages.fields.excludes'), type: 'textarea', maxLength: 5000 },
          ]}
          initial={{ name: enAU(pkg.name), slug: pkg.slug, checkInDate: pkg.checkInDate, checkOutDate: pkg.checkOutDate, balanceDueDate: pkg.balanceDueDate, includes: enAU(pkg.includes), excludes: enAU(pkg.excludes) }}
          submit={t('admin.catalogue.common.save')}
          extra={cf.extra}
          onSubmit={async (v) => {
            const custom = cf.body();
            if (custom.problem) return { ok: false, message: problemMessage(custom.problem) };
            const dates = { checkInDate: String(v.checkInDate), checkOutDate: String(v.checkOutDate), balanceDueDate: String(v.balanceDueDate) };
            setMovedMessage(null);
            setRefused(null);
            let answer: RefusedDates | null = null;
            const saved = await save(async () => {
              const r = await api(base, {
                method: 'PATCH',
                body: {
                  ...custom.body,
                  name: withEnAU(pkg.name, String(v.name)), slug: String(v.slug).trim(), checkInDate: v.checkInDate, checkOutDate: v.checkOutDate, balanceDueDate: v.balanceDueDate,
                  includes: withOptionalEnAU(pkg.includes, String(v.includes)), excludes: withOptionalEnAU(pkg.excludes, String(v.excludes)), version: pkg.version,
                },
              });
              answer = refusedDates(r, dates);
              return r;
            });
            if (!answer) return saved;
            setRefused(answer);
            return { ok: false, message: refusedText(answer) };
          }}
        />
        {refused ? (
          <MoveDatesPanel
            packageId={id} version={pkg.version} from={pkg} refused={refused} onClose={() => setRefused(null)}
            onMoved={(message) => {
              setRefused(null);
              setMovedMessage(message);
              done();
            }}
          />
        ) : null}
        <Status message={movedMessage} tone="info" />
        <h3 id="package-participation-title">{t('admin.catalogue.packages.participationTitle')}</h3>
        <EntityForm
          key={[...participation].sort().join(',')}
          id="participation"
          fields={PARTICIPATION_TYPES.map((p) => ({ key: p, label: t(`admin.catalogue.participation.${p}`), type: 'checkbox' as const, hint: t(`admin.catalogue.participationHelp.${p}`) }))}
          initial={Object.fromEntries(PARTICIPATION_TYPES.map((p) => [p, participation.has(p)]))}
          submit={t('admin.catalogue.common.save')}
          onSubmit={(v) => save(() => api(`${base}/participation`, { method: 'PUT', body: { types: PARTICIPATION_TYPES.filter((p) => v[p] === true) } }))}
        />
        {/* Task 19.6: the booking rules keep their defaults out of the way; every one stays editable. */}
        <details className="card stack package-rules">
          <summary><strong>{t('admin.catalogue.packages.editor.rules.title')}</strong> <span>{rules}</span></summary>
          <EntityForm
            key={`rules-${pkg.version}`}
            id="package-rules"
            fields={[
              { key: 'minTravellers', label: t('admin.catalogue.packages.fields.minTravellers'), type: 'number', required: true, min: 1, max: 50 },
              { key: 'maxTravellers', label: t('admin.catalogue.packages.fields.maxTravellers'), type: 'number', required: true, min: 1, max: 50 },
              { key: 'maxExtraNightsBefore', label: t('admin.catalogue.packages.fields.maxExtraNightsBefore'), type: 'number', required: true, min: 0, max: 30 },
              { key: 'maxExtraNightsAfter', label: t('admin.catalogue.packages.fields.maxExtraNightsAfter'), type: 'number', required: true, min: 0, max: 30 },
              { key: 'autoConfirmOnDeposit', label: t('admin.catalogue.packages.fields.autoConfirmOnDeposit'), type: 'checkbox' },
            ]}
            initial={{ minTravellers: String(pkg.minTravellers), maxTravellers: String(pkg.maxTravellers), maxExtraNightsBefore: String(pkg.maxExtraNightsBefore), maxExtraNightsAfter: String(pkg.maxExtraNightsAfter), autoConfirmOnDeposit: pkg.autoConfirmOnDeposit }}
            submit={t('admin.catalogue.common.save')}
            onSubmit={(v) => save(() => api(base, {
              method: 'PATCH',
              body: {
                minTravellers: wholeNumber(String(v.minTravellers)) ?? 0, maxTravellers: wholeNumber(String(v.maxTravellers)) ?? 0,
                maxExtraNightsBefore: wholeNumber(String(v.maxExtraNightsBefore)) ?? -1, maxExtraNightsAfter: wholeNumber(String(v.maxExtraNightsAfter)) ?? -1,
                autoConfirmOnDeposit: v.autoConfirmOnDeposit === true, version: pkg.version,
              },
            }))}
          />
          <InstantBookingSection packageId={id} onChanged={done} />
        </details>
      </Section>

      <Section id={stepSectionId('entries')} title={t('admin.catalogue.packages.setup.stepTitles.entries')}>
        <p>{t('admin.catalogue.packages.editor.entriesHelp')}</p>
        {!participation.has('runner_with_entry') ? <p className="field__hint">{t('admin.catalogue.packages.setup.entriesNotOffered')}</p> : null}
        <ul>
          {pkg.entryOptions.map((o) => (
            <li key={o.id}>
              {t('admin.catalogue.packages.entryLine', { distance: enAU(o.raceDistance.name), pool: o.entryPool.label })}{' '}
              <ActionButton danger text={t('admin.catalogue.common.remove')} run={() => api(`${base}/entry-options/${o.id}`, { method: 'DELETE' })} onDone={done} />
            </li>
          ))}
        </ul>
        {/* Task 19.fix-5: the form is mounted once the race (its distances) and the stock have answered, and its key holds no data
            that arrives later: a late answer used to mount it again with its defaults, dropping the stock chosen and the click.
            Without the stock list, "Create new stock" is still there; without the race, the distances are missing and it says why. */}
        {raceError ? <Status message={t('admin.catalogue.packages.editor.raceUnavailable', { reason: raceError })} /> : null}
        {poolsError ? <Status message={t(poolsErrorKey(pools !== null, poolsError) ?? '', { reason: poolsError })} /> : null}
        {raceSettled && poolsSettled ? (
        <EntityForm
          id="entry"
          fields={[
            {
              key: 'raceDistanceId', label: t('admin.catalogue.packages.entryDistance'), type: 'select', options: distances.map((d) => ({ value: d.id, label: enAU(d.name) })), required: true,
              onChange: (distanceId) => ({ entryPoolId: defaultPoolChoice(pools, 'entry', entryPoolLabel(distanceName(String(distanceId)))) }),
            },
            {
              key: 'entryPoolId', label: t('admin.catalogue.packages.entryPool'), type: 'custom',
              render: (ctx) => <PlacesField ctx={ctx} fieldKey="entryPoolId" stockLabel={t('admin.catalogue.packages.entryPool')} pools={entryPools} createLabel={entryPoolLabel(distanceName(String(ctx.values.raceDistanceId)))} />,
            },
          ]}
          initial={{ raceDistanceId: distances[0]?.id ?? '', entryPoolId: defaultPoolChoice(pools, 'entry', entryPoolLabel(distanceName(distances[0]?.id ?? ''))), newPoolCapacity: '' }}
          key="entry"
          submit={t('admin.catalogue.packages.entryAdd')}
          onSubmit={async (v) => {
            const stock = await stockFor('entry', String(v.entryPoolId), entryPoolLabel(distanceName(String(v.raceDistanceId))), String(v.newPoolCapacity));
            if (!stock.ok) return { ok: false, message: stock.message };
            return save(() => api(`${base}/entry-options`, { method: 'POST', body: { raceDistanceId: v.raceDistanceId, entryPoolId: stock.id } }));
          }}
        />
        ) : <p role="status">{t('admin.common.loading')}</p>}
      </Section>

      <Section id={stepSectionId('hotels')} title={t('admin.catalogue.packages.setup.stepTitles.hotels')}>
        {pkg.hotels.map((h) => (
          <div key={h.id} className="stack">
            <h3>
              {h.hotel.name} <span>({h.hotel.city})</span>
            </h3>
            {h.rooms.length > 0 ? (
              <ul>
                {h.rooms.map((r) => (
                  <li key={r.id}>
                    {t('admin.catalogue.packages.roomLine', { name: enAU(r.name), type: t(`admin.catalogue.roomTypes.${r.roomType}`), min: r.minOccupancy, max: r.maxOccupancy, pool: r.roomPool.label })}{' '}
                    <ActionButton danger text={t('admin.catalogue.common.remove')} run={() => api(`${base}/rooms/${r.id}`, { method: 'DELETE' })} onDone={done} />
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t('admin.catalogue.packages.noRooms')}</p>
            )}
            <details>
              <summary>{t('admin.catalogue.packages.addRoom', { hotel: h.hotel.name })}</summary>
              {/* Task 19.fix-5: mounted once the stock has answered (without it, "Create new stock" is still there); the key holds
                  no data that arrives later. */}
              {poolsSettled ? (
              <EntityForm
                key={`room-${h.id}`}
                id={`room-${h.id}`}
                fields={[
                  { key: 'name', label: t('admin.catalogue.packages.roomName'), type: 'text', required: true, maxLength: 100 },
                  {
                    key: 'roomType', label: t('admin.catalogue.packages.roomType'), type: 'select', options: pick(ROOM_TYPES, 'admin.catalogue.roomTypes'),
                    // Task 19.6: the room type sets how many people it sleeps and which stock it uses; both stay editable.
                    onChange: (type) => {
                      const o = occupancyFor(String(type));
                      return { minOccupancy: String(o.min), maxOccupancy: String(o.max), roomPoolId: defaultPoolChoice(pools, 'room', roomTypePoolLabel(h.hotel.name, String(type))) };
                    },
                  },
                  { key: 'occupancy', label: t('admin.catalogue.packages.editor.occupancy'), type: 'custom', render: (ctx) => <OccupancyField ctx={ctx} /> },
                  {
                    key: 'roomPoolId', label: t('admin.catalogue.packages.roomPool'), type: 'custom',
                    render: (ctx) => <PlacesField ctx={ctx} fieldKey="roomPoolId" stockLabel={t('admin.catalogue.packages.roomPool')} pools={roomPools} createLabel={roomTypePoolLabel(h.hotel.name, String(ctx.values.roomType))} />,
                  },
                ]}
                initial={{ name: '', roomType: 'double', minOccupancy: String(occupancyFor('double').min), maxOccupancy: String(occupancyFor('double').max), roomPoolId: defaultPoolChoice(pools, 'room', roomTypePoolLabel(h.hotel.name, 'double')), newPoolCapacity: '' }}
                submit={t('admin.catalogue.packages.addRoomButton')}
                resetOnSuccess
                onSubmit={async (v) => {
                  const stock = await stockFor('room', String(v.roomPoolId), roomTypePoolLabel(h.hotel.name, String(v.roomType)), String(v.newPoolCapacity));
                  if (!stock.ok) return { ok: false, message: stock.message };
                  return save(() => api(`${base}/hotels/${h.id}/rooms`, { method: 'POST', body: { name: withEnAU(undefined, String(v.name)), roomType: v.roomType, minOccupancy: wholeNumber(String(v.minOccupancy)) ?? 0, maxOccupancy: wholeNumber(String(v.maxOccupancy)) ?? 0, roomPoolId: stock.id } }));
                }}
              />
              ) : <p role="status">{t('admin.common.loading')}</p>}
            </details>
            {h.rooms.length === 0 ? <ActionButton danger text={t('admin.catalogue.packages.unlinkHotel')} run={() => api(`${base}/hotels/${h.id}`, { method: 'DELETE' })} onDone={done} /> : null}
          </div>
        ))}
        <h3>{t('admin.catalogue.packages.linkHotel')}</h3>
        <p>
          {t('admin.catalogue.packages.editor.linkHotelHelp')} <Link href="/admin/hotels">{t('admin.catalogue.packages.manageHotels')}</Link>
        </p>
        {race ? (
          <>
            <div className="field field--check">
              <label htmlFor="show-all-hotels">
                <input id="show-all-hotels" type="checkbox" checked={showAllHotels} onChange={(e) => setShowAllHotels(e.target.checked)} /> {t('admin.catalogue.packages.showAllHotels')}
              </label>
            </div>
            <p className="field__hint" role="status">
              {choices.inCity === 0 ? t('admin.catalogue.packages.hotelsNoneInRaceCity', { city }) : choices.local === 0 ? t('admin.catalogue.packages.hotelsAllLinkedInRaceCity', { city }) : choices.narrowed ? t('admin.catalogue.packages.hotelsOnlyRaceCity', { city }) : t('admin.catalogue.packages.hotelsInRaceCity', { city })}
            </p>
          </>
        ) : null}
        {/* Task 19.fix-5: the choices depend on the race's city and the hotel list: mounted once both have arrived, and keyed only
            on what the person does here (a hotel linked, "show all hotels"), never on an answer that comes later. Without the race,
            every free hotel is offered, as before. */}
        {hotelsError ? <Status message={t('admin.catalogue.packages.editor.hotelsUnavailable', { reason: hotelsError })} /> : null}
        {raceSettled && hotelsSettled && choices.options.length > 0 ? (
          <EntityForm
            key={`hotel-${pkg.hotels.length}-${showAllHotels}`}
            id="link-hotel"
            fields={[{ key: 'hotelId', label: t('admin.catalogue.packages.hotel'), type: 'select', required: true, options: choices.options.map((h) => ({ value: h.id, label: `${h.name} (${h.city})` })) }]}
            initial={{ hotelId: choices.options[0]?.id ?? '' }}
            submit={t('admin.catalogue.packages.linkHotelButton')}
            onSubmit={(v) => save(() => api(`${base}/hotels`, { method: 'POST', body: { hotelId: v.hotelId } }))}
          />
        ) : null}
        {race ? <NewHotelForm packageId={id} race={{ city: race.city, countryCode: race.countryCode }} hotels={hotels ?? []} onChanged={done} /> : null}
      </Section>

      <PackageExtrasSection packageId={id} raceId={pkg.edition.raceId} offered={pkg.extras} pools={poolOptions(pools, 'extra')} onChanged={done} title={t('admin.catalogue.packages.setup.stepTitles.extras')}>
        <NewExtraRow raceId={pkg.edition.raceId} packageId={id} currency={pkg.currency} prices={prices} onChanged={done} />
      </PackageExtrasSection>

      <Section id={stepSectionId('prices')} title={t('admin.catalogue.packages.setup.stepTitles.prices')}>
        <p>{t('admin.catalogue.packages.editor.grid.help')}</p>
        <PriceGrid grid={grid} prices={prices} currency={pkg.currency} packageId={id} />
      </Section>

      <DepositSection pkg={pkg} onSave={(deposit) => save(() => api(base, { method: 'PATCH', body: { deposit, version: pkg.version } }))} />

      <SaleStatusStep saleStatus={pkg.saleStatus} version={pkg.version} base={base} readiness={readiness} onDone={done} help={saleStatusHelp(goLive, id, pkg.saleStatus, done)} openInBar />

      <SectionCard id="package-advanced" title={t('admin.catalogue.packages.editor.advanced.title')} collapsible defaultOpen={false}>
        <p>{t('admin.catalogue.packages.editor.advanced.help')}</p>
        <ul>
          {prices.access === 'ok' ? <li><Link className="link-block" href={`/admin/packages/${id}/prices`}>{t('admin.catalogue.packages.editor.bar.history')}</Link></li> : null}
          <li><Link className="link-block" href={`/admin/pricing?packageId=${id}`}>{t('admin.pricing.versions.rulesLink')}</Link></li>
          <li><Link className="link-block" href={`/admin/editions/${pkg.editionId}#edition-pools-title`}>{t('admin.catalogue.packages.editor.advanced.stock')}</Link></li>
        </ul>
      </SectionCard>

      {showDuplicate ? (
        <Section id="package-duplicate" title={t('admin.catalogue.packages.duplicateTitle')}>
          <p>{t('admin.catalogue.packages.duplicateHelp')}</p>
          {/* Without the race, the package's own edition is the only target, as before. */}
          {raceSettled ? (
          <EntityForm
            key="dup"
            id="duplicate"
            fields={[
              { key: 'targetEditionId', label: t('admin.catalogue.packages.duplicateTarget'), type: 'select', required: true, onChange: (v) => duplicateDates(v === pkg.editionId, pkg), options: editions.map((e) => ({ value: e.id, label: e.id === pkg.editionId ? t('admin.catalogue.packages.duplicateThisEdition', { year: e.year }) : String(e.year) })) },
              { key: 'name', label: t('admin.catalogue.packages.fields.name'), type: 'text', required: true, maxLength: 150 },
              { key: 'slug', label: t('admin.catalogue.packages.fields.slug'), type: 'text', maxLength: 80, hint: t('admin.catalogue.packages.duplicateSlugHint') },
              { key: 'checkInDate', label: t('admin.catalogue.packages.fields.checkInDate'), type: 'date', required: true },
              { key: 'checkOutDate', label: t('admin.catalogue.packages.fields.checkOutDate'), type: 'date', required: true },
              { key: 'balanceDueDate', label: t('admin.catalogue.packages.fields.balanceDueDate'), type: 'date', required: true },
            ]}
            initial={{ targetEditionId: pkg.editionId, name: duplicateName(enAU(pkg.name) || pkg.slug), slug: '', ...duplicateDates(true, pkg) }}
            submit={t('admin.catalogue.packages.duplicateButton')}
            onSubmit={async (v) => {
              const name = String(v.name).trim();
              const slug = String(v.slug).trim();
              const r = await api<{ id: string; pricesCopied?: boolean }>(`${base}/duplicate`, {
                method: 'POST',
                body: { targetEditionId: v.targetEditionId, name: withEnAU(pkg.name, name), ...(slug ? { slug } : {}), checkInDate: v.checkInDate, checkOutDate: v.checkOutDate, balanceDueDate: v.balanceDueDate },
              });
              if (r.status === 201) {
                window.location.assign(duplicateRedirect(r.body.id, r.body.pricesCopied));
                return { ok: true, message: t(r.body.pricesCopied === false ? 'admin.catalogue.packages.duplicatedNoPrices' : 'admin.catalogue.packages.duplicated') };
              }
              return { ok: false, message: catalogueError(r) };
            }}
          />
          ) : <p role="status">{t('admin.common.loading')}</p>}
        </Section>
      ) : null}

      {pkg.saleStatus === 'draft' ? (
        <Section id="package-delete" title={t('admin.catalogue.packages.deleteTitle')}>
          <p>{t('admin.catalogue.packages.deleteHelp')}</p>
          <ActionButton danger text={t('admin.catalogue.packages.deleteButton')} run={() => api(base, { method: 'DELETE' })} onDone={() => window.location.assign(`/admin/editions/${pkg.editionId}`)} />
        </Section>
      ) : null}

      <PackageActionBar
        base={base} packageId={id} saleStatus={pkg.saleStatus} version={pkg.version} readiness={readiness} prices={prices} grid={grid}
        offersExtraNights={offersNights} onDone={done} onDuplicate={() => setShowDuplicate(true)}
      />
    </div>
  );
}

/** The deposit as configured in 1.1: staff type dollars or a percentage; the amount is turned into integer cents with string operations. */
interface SaveDeposit {
  (deposit: Deposit): Promise<Outcome>;
}

function DepositSection({ pkg, onSave }: { pkg: PackageView; onSave: SaveDeposit }) {
  const d = pkg.deposit;
  const mode = d?.mode ?? '';
  const amount = d && d.mode !== 'percent' ? minorToDollars(d.amountMinor) : '';
  const percent = d && d.mode === 'percent' ? bpsToPercent(d.bps) : '';
  return (
    <Section id={stepSectionId('deposit')} title={t('admin.catalogue.packages.setup.stepTitles.deposit')}>
      <p>{d ? t(d.mode === 'percent' ? 'admin.catalogue.packages.depositPercent' : d.mode === 'per_person' ? 'admin.catalogue.packages.depositPerPerson' : 'admin.catalogue.packages.depositPerBooking', { amount: d.mode === 'percent' ? bpsToPercent(d.bps) : `${pkg.currency} ${minorToDollars(d.amountMinor)}` }) : t('admin.catalogue.packages.depositNone')}</p>
      <p>{t('admin.catalogue.packages.depositHelp')}</p>
      <EntityForm
        key={`${pkg.version}`}
        id="deposit"
        fields={[
          {
            key: 'mode', label: t('admin.catalogue.packages.depositMode'), type: 'select',
            options: [{ value: '', label: t('admin.catalogue.packages.depositModes.none') }, { value: 'per_person', label: t('admin.catalogue.packages.depositModes.per_person') }, { value: 'per_booking', label: t('admin.catalogue.packages.depositModes.per_booking') }, { value: 'percent', label: t('admin.catalogue.packages.depositModes.percent') }],
          },
          { key: 'amount', label: t('admin.catalogue.packages.depositAmount', { currency: pkg.currency }), type: 'text', hint: t('admin.catalogue.packages.depositAmountHint') },
          { key: 'percent', label: t('admin.catalogue.packages.depositPercentField'), type: 'text', hint: t('admin.catalogue.packages.depositPercentHint') },
        ]}
        initial={{ mode, amount, percent }}
        submit={t('admin.catalogue.common.save')}
        onSubmit={(v) => {
          if (v.mode === '') return onSave(null);
          if (v.mode === 'percent') {
            const bps = percentToBps(String(v.percent));
            return bps === null ? Promise.resolve({ ok: false, message: t('admin.catalogue.errors.bad_percent') } as Outcome) : onSave({ mode: 'percent', bps });
          }
          const minor = dollarsToMinor(String(v.amount));
          return minor === null || minor === '0' ? Promise.resolve({ ok: false, message: t('admin.catalogue.errors.bad_amount') } as Outcome) : onSave({ mode: v.mode as 'per_person' | 'per_booking', amountMinor: minor });
        }}
      />
    </Section>
  );
}

/** Moves focus to a heading (made focusable for this, without entering the tab order), scrolled into view. */
function focusHeading(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.scrollIntoView({ block: 'start' });
  el.focus();
}
