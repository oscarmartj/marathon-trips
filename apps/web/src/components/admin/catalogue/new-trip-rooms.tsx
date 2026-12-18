'use client';

import { useState } from 'react';
import { ROOM_TYPES } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU, wholeNumber, withEnAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { roomDefaults } from '@/lib/new-trip-panel';
import { roomTypePoolLabel } from '@/lib/package-editor-panel';
import { Status } from '../../auth/field';
import { catalogueError, useLoad, type CustomFieldContext } from './kit';
import { hotelChoices, type HotelRow } from './hotel-choices';
import { NewHotelForm, OccupancyField, PlacesField } from './package-editor-forms';
import { CREATE_POOL, defaultPoolChoice, entryPoolLabel, findPool } from './stock-pools';
import { ErrorSummary, StepActions, WField, type Problem, type StepProps } from './new-trip';

const M = 'admin.newTrip.rooms';
type Values = Record<string, string | boolean>;
interface PoolView {
  id: string;
  kind: string;
  label: string;
  capacity?: number;
}

/** A `CustomFieldContext` over a slice of this step's state, so the 19.6 fields can be reused as they are. */
function contextOf(id: string, values: Values, update: (patch: Values) => void): CustomFieldContext {
  return { id, values, update };
}

/**
 * Step 3: race entries and rooms, each with "Places available" (one stock per distance and per room type of a hotel,
 * made with the number typed, or the existing one used and said: `PlacesField` of 19.6). The hotel is picked from those
 * in the race's city or made in place (`NewHotelForm`). A room's name and occupancy come from its type.
 */
export function RoomsStep({ trip, next, back }: StepProps) {
  const pkg = trip.pkg;
  const race = trip.race;
  const { data: pools, reload: reloadPools } = useLoad<PoolView[]>(pkg ? `/admin/catalogue/editions/${pkg.editionId}/pools` : null);
  const { data: hotels, reload: reloadHotels } = useLoad<HotelRow[]>('/admin/catalogue/hotels');
  const [values, setValues] = useState<Values>({});
  const [problems, setProblems] = useState<Problem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickHotel, setPickHotel] = useState('');
  if (!pkg || !race) return <p role="status">{t('admin.common.loading')}</p>;

  const update = (patch: Values) => setValues((prev) => ({ ...prev, ...patch }));
  const sells = (type: string) => pkg.participationOptions.some((o) => o.enabled && o.type === type);
  const missingEntries = sells('runner_with_entry') ? race.distances.filter((d) => !pkg.entryOptions.some((o) => o.raceDistance.id === d.id)) : [];
  const entryPools = (pools ?? []).filter((p) => p.kind === 'entry');
  const roomPools = (pools ?? []).filter((p) => p.kind === 'room');
  // The room form is for the first hotel with no room yet, else (folded) for another room in the first hotel.
  const target = pkg.hotels.find((h) => h.rooms.length === 0) ?? pkg.hotels[0] ?? null;
  const roomNeeded = target !== null && target.rooms.length === 0;
  const roomType = String(values.roomType ?? 'double');
  const room = roomDefaults(roomType);
  const roomValues: Values = {
    roomType, roomName: values.roomName ?? room.name, minOccupancy: values.minOccupancy ?? String(room.min), maxOccupancy: values.maxOccupancy ?? String(room.max),
    roomPoolId: values.roomPoolId ?? (target ? defaultPoolChoice(pools, 'room', roomTypePoolLabel(target.hotel.name, roomType)) : CREATE_POOL), roomPlaces: values.roomPlaces ?? '',
  };
  const choices = hotelChoices(hotels ?? [], pkg.hotels.map((h) => h.hotel.id), race, false);
  const cityHotels = choices.options.filter((h) => choices.narrowed || h.city.toLowerCase() === race.city.toLowerCase());
  const refresh = async () => {
    await trip.reload();
    void reloadPools();
    void reloadHotels();
  };

  /** The stock for an entry or a room: the chosen one, the one of that name, or a new one with the places typed. */
  async function stockFor(kind: 'room' | 'entry', choice: string, label: string, placesText: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    if (choice !== CREATE_POOL) return { ok: true, id: choice };
    const existing = findPool(pools, kind, label);
    if (existing) return { ok: true, id: existing.id };
    const capacity = wholeNumber(placesText);
    if (capacity === undefined || capacity < 0 || capacity > 100000) return { ok: false, message: t('admin.catalogue.packages.editor.placesInvalid') };
    const r = await api<{ id: string }>(`/admin/catalogue/editions/${pkg!.editionId}/pools`, { method: 'POST', body: { kind, label, capacity } });
    if (r.status !== 201) return { ok: false, message: catalogueError(r) };
    return { ok: true, id: (r.body as { id: string }).id };
  }

  const placesMissing = (choice: string, label: string, text: string, kind: 'room' | 'entry') => choice === CREATE_POOL && !findPool(pools, kind, label) && wholeNumber(text) === undefined;

  async function submit() {
    setFailure(null);
    const found: Problem[] = [];
    for (const d of missingEntries) {
      const label = entryPoolLabel(enAU(d.name));
      const choice = String(values[`entry-${d.id}`] ?? defaultPoolChoice(pools, 'entry', label));
      if (placesMissing(choice, label, String(values[`entryPlaces-${d.id}`] ?? ''), 'entry')) found.push({ field: `new-trip-entry-${d.id}-places`, text: t('admin.newTrip.errors.entryPlaces', { distance: enAU(d.name) }) });
    }
    if (pkg!.hotels.length === 0) found.push({ field: 'new-hotel-here-name', text: t('admin.newTrip.errors.hotel') });
    const typedRoom = String(roomValues.roomPlaces) !== '' || roomNeeded;
    if (target && typedRoom) {
      if (String(roomValues.roomName).trim() === '') found.push({ field: 'new-trip-room-name', text: t('admin.newTrip.errors.roomName') });
      if (placesMissing(String(roomValues.roomPoolId), roomTypePoolLabel(target.hotel.name, roomType), String(roomValues.roomPlaces), 'room')) found.push({ field: 'new-trip-room-places', text: t('admin.newTrip.errors.roomPlaces') });
    }
    setProblems(found);
    if (found.length > 0) return;
    setBusy(true);
    try {
      for (const d of missingEntries) {
        const label = entryPoolLabel(enAU(d.name));
        const stock = await stockFor('entry', String(values[`entry-${d.id}`] ?? defaultPoolChoice(pools, 'entry', label)), label, String(values[`entryPlaces-${d.id}`] ?? ''));
        if (!stock.ok) {
          setFailure(t(`${M}.failEntry`, { distance: enAU(d.name), error: stock.message }));
          return;
        }
        const r = await api(`/admin/catalogue/packages/${pkg!.id}/entry-options`, { method: 'POST', body: { raceDistanceId: d.id, entryPoolId: stock.id } });
        if (!(r.status >= 200 && r.status < 300)) {
          setFailure(t(`${M}.failEntry`, { distance: enAU(d.name), error: catalogueError(r) }));
          return;
        }
      }
      if (target && typedRoom) {
        const stock = await stockFor('room', String(roomValues.roomPoolId), roomTypePoolLabel(target.hotel.name, roomType), String(roomValues.roomPlaces));
        if (!stock.ok) {
          setFailure(t(`${M}.failRoom`, { error: stock.message }));
          return;
        }
        const r = await api(`/admin/catalogue/packages/${pkg!.id}/hotels/${target.id}/rooms`, {
          method: 'POST',
          body: { name: withEnAU(undefined, String(roomValues.roomName)), roomType, minOccupancy: wholeNumber(String(roomValues.minOccupancy)) ?? 0, maxOccupancy: wholeNumber(String(roomValues.maxOccupancy)) ?? 0, roomPoolId: stock.id },
        });
        if (!(r.status >= 200 && r.status < 300)) {
          setFailure(t(`${M}.failRoom`, { error: catalogueError(r) }));
          return;
        }
        setValues({});
      }
      await refresh();
      // A hotel added without a room stays on this step: the next one needs a room to price.
      if (!roomNeeded || typedRoom) next();
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      setBusy(false);
    }
  }

  async function addPicked() {
    setFailure(null);
    const r = await api(`/admin/catalogue/packages/${pkg!.id}/hotels`, { method: 'POST', body: { hotelId: pickHotel || cityHotels[0]?.id } });
    if (!(r.status >= 200 && r.status < 300)) setFailure(catalogueError(r));
    await refresh();
  }

  return (
    <div className="stack">
      <form id="new-trip-rooms-form" className="form stack form--wide" noValidate aria-labelledby="new-trip-step-title" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <ErrorSummary problems={problems} />
        <h3>{t(`${M}.entriesTitle`)}</h3>
        {!sells('runner_with_entry') ? <p>{t(`${M}.noEntries`)}</p> : null}
        {pkg.entryOptions.length > 0 ? (
          <ul>{pkg.entryOptions.map((o) => <li key={o.id}>{t(`${M}.entryLine`, { distance: enAU(o.raceDistance.name), stock: o.entryPool.label })}</li>)}</ul>
        ) : null}
        {missingEntries.map((d) => {
          const label = entryPoolLabel(enAU(d.name));
          const key = `entry-${d.id}`;
          const ctx = contextOf(`new-trip-entry-${d.id}`, { [key]: values[key] ?? defaultPoolChoice(pools, 'entry', label), [`entryPlaces-${d.id}`]: values[`entryPlaces-${d.id}`] ?? '' }, update);
          return (
            <fieldset key={d.id} className="field stack">
              <legend>{t(`${M}.entryFor`, { distance: enAU(d.name) })}</legend>
              <PlacesField ctx={ctx} fieldKey={key} stockLabel={t('admin.catalogue.packages.entryPool')} pools={entryPools} createLabel={label} capacityKey={`entryPlaces-${d.id}`} />
            </fieldset>
          );
        })}

        <h3>{t(`${M}.hotelsTitle`)}</h3>
        {pkg.hotels.map((h) => (
          <div key={h.id}>
            <p><strong>{h.hotel.name}</strong> ({h.hotel.city})</p>
            {h.rooms.length > 0 ? (
              <ul>{h.rooms.map((r) => <li key={r.id}>{t('admin.catalogue.packages.roomLine', { name: enAU(r.name), type: t(`admin.catalogue.roomTypes.${r.roomType}`), min: r.minOccupancy, max: r.maxOccupancy, pool: r.roomPool.label })}</li>)}</ul>
            ) : <p>{t('admin.catalogue.packages.noRooms')}</p>}
          </div>
        ))}
        {target ? (
          roomNeeded ? (
            <fieldset className="field stack">
              <legend>{t(`${M}.roomFor`, { hotel: target.hotel.name })}</legend>
              <RoomFields values={roomValues} update={update} hotel={target.hotel.name} pools={roomPools} problems={problems} />
            </fieldset>
          ) : (
            <details className="field">
              <summary>{t(`${M}.anotherRoom`, { hotel: target.hotel.name })}</summary>
              <RoomFields values={roomValues} update={update} hotel={target.hotel.name} pools={roomPools} problems={problems} />
            </details>
          )
        ) : null}
      </form>

      {pkg.hotels.length === 0 ? (
        <div className="stack">
          {cityHotels.length > 0 ? (
            <div className="inline-row">
              <WField id="new-trip-hotel-pick" label={t(`${M}.pickHotel`, { city: race.city })}>
                <select id="new-trip-hotel-pick" value={pickHotel || cityHotels[0]!.id} onChange={(e) => setPickHotel(e.target.value)}>
                  {cityHotels.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </WField>
              <div className="actions"><button type="button" className="btn" onClick={() => void addPicked()}>{t(`${M}.addPicked`)}</button></div>
            </div>
          ) : <p>{t(`${M}.noHotelInCity`, { city: race.city })}</p>}
          <NewHotelForm packageId={pkg.id} race={{ city: race.city, countryCode: race.countryCode }} hotels={hotels ?? []} onChanged={() => void refresh()} />
        </div>
      ) : null}
      <Status message={failure} />
      <div className="actions wizard__actions">
        <button className="btn" type="submit" form="new-trip-rooms-form" disabled={busy}>{t('admin.newTrip.continue')}</button>
        <button className="btn btn--plain" type="button" onClick={back}>{t('admin.newTrip.back')}</button>
      </div>
    </div>
  );
}

/** Room type (sets name and occupancy unless changed), name, occupancy folded under its default, and places. */
function RoomFields({ values, update, hotel, pools, problems }: { values: Values; update: (patch: Values) => void; hotel: string; pools: PoolView[]; problems: readonly Problem[] }) {
  function err(id: string) { return problems.find(function about(p) { return p.field === id; })?.text ?? null; }
  const type = String(values.roomType);
  const label = roomTypePoolLabel(hotel, type);
  return (
    <>
      <WField id="new-trip-room-type" label={t('admin.catalogue.packages.roomType')}>
        <select id="new-trip-room-type" value={type} onChange={(e) => {
          const d = roomDefaults(e.target.value);
          update({ roomType: e.target.value, roomName: d.name, minOccupancy: String(d.min), maxOccupancy: String(d.max), roomPoolId: CREATE_POOL });
        }}>
          {ROOM_TYPES.map((r) => <option key={r} value={r}>{t(`admin.catalogue.roomTypes.${r}`)}</option>)}
        </select>
      </WField>
      <WField id="new-trip-room-name" label={t('admin.catalogue.packages.roomName')} error={err('new-trip-room-name')}>
        <input id="new-trip-room-name" type="text" maxLength={100} value={String(values.roomName)} onChange={(e) => update({ roomName: e.target.value })} />
      </WField>
      <OccupancyField ctx={contextOf('new-trip-room', values, update)} />
      <PlacesField ctx={contextOf('new-trip-room', values, update)} fieldKey="roomPoolId" stockLabel={t('admin.catalogue.packages.roomPool')} pools={pools} createLabel={label} capacityKey="roomPlaces" />
      {err('new-trip-room-places') ? <p className="form-error">{err('new-trip-room-places')}</p> : null}
    </>
  );
}
