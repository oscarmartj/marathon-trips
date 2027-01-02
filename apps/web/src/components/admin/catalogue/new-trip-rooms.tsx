'use client';

import { useRef, useState } from 'react';
import { ROOM_TYPES } from '@mt/shared';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { forgetStock, orphanStock, roomWanted, unusedStock, placesOf, roomDefaults, roomProblems, saveEntriesAndRoom, type EntryWant, type RoomWant, type StockProgress } from '@/lib/new-trip-panel';
import { roomTypePoolLabel } from '@/lib/package-editor-panel';
import { Status } from '../../auth/field';
import { catalogueError, useLoad, type CustomFieldContext } from './kit';
import { hotelChoices, type HotelRow } from './hotel-choices';
import { NewHotelForm, OccupancyField, PlacesField } from './package-editor-forms';
import { UnusedStockNotice } from './new-trip-stock';
import { CREATE_POOL, defaultPoolChoice, entryPoolLabel, findPool } from './stock-pools';
import { ErrorSummary, WField, type Problem, type StepProps } from './new-trip';

const M = 'admin.newTrip.rooms';
type Values = Record<string, string | boolean>;
interface PoolView {
  id: string;
  kind: string;
  label: string;
  capacity?: number;
  usage?: { canDelete: boolean };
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
  const [progress, setProgress] = useState<StockProgress>({ made: {} });
  const [done, setDone] = useState<string | null>(null);
  const moveOn = useRef(false);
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
    await Promise.all([trip.reload(), reloadPools(), reloadHotels()]);
  };

  const placesMissing = (choice: string, label: string, text: string, kind: 'room' | 'entry') => choice === CREATE_POOL && !findPool(pools, kind, label) && placesOf(text) === null;
  const entryWants = (): EntryWant[] => missingEntries.map((d) => {
    const label = entryPoolLabel(enAU(d.name));
    return { distanceId: d.id, distanceName: enAU(d.name), choice: String(values[`entry-${d.id}`] ?? defaultPoolChoice(pools, 'entry', label)), label, places: String(values[`entryPlaces-${d.id}`] ?? '') };
  });

  // A room is being added only when the person filled it in (roomWanted): a list of places picked alone adds nothing.
  const typedRoom = roomWanted({ roomNeeded, places: String(roomValues.roomPlaces), poolChosen: values.roomPoolId !== undefined && values.roomPoolId !== CREATE_POOL, typeSet: values.roomType !== undefined });
  const roomWant = (): RoomWant | null => (target && typedRoom ? {
    packageHotelId: target.id, name: String(roomValues.roomName), roomType, min: String(roomValues.minOccupancy), max: String(roomValues.maxOccupancy),
    choice: String(roomValues.roomPoolId), label: roomTypePoolLabel(target.hotel.name, roomType), places: String(roomValues.roomPlaces),
  } : null);
  // Stock made by a failed attempt that what is asked now no longer uses (review 19.9): offered, never left silently.
  const wanted = [
    ...entryWants().map((e) => ({ kind: 'entry', label: e.label, choice: e.choice })),
    ...(target && typedRoom ? [{ kind: 'room', label: roomTypePoolLabel(target.hotel.name, roomType), choice: String(roomValues.roomPoolId) }] : []),
  ];
  const orphans = orphanStock(progress, pools ?? [], wanted);
  // The safety net: any stock of the edition that nothing uses, however it was left (Back, a reload, another tab).
  const unused = unusedStock(pools ?? [], wanted);

  async function removeStock(id: string): Promise<string | void> {
    setFailure(null);
    setDone(null);
    let answer: Awaited<ReturnType<typeof api>> | null = null;
    try {
      // The API removes stock only while nothing uses it (16.2); it says so when it cannot.
      answer = await api(`/admin/catalogue/pools/${id}`, { method: 'DELETE' });
    } catch {
      answer = null;
    }
    if (answer && ((answer.status >= 200 && answer.status < 300) || answer.status === 404)) setProgress((prev) => forgetStock(prev, id));
    if (answer && answer.status >= 200 && answer.status < 300) setDone(t(`${M}.stockRemoved`));
    try {
      await refresh();
    } catch {
      /* the lists keep what they showed; the message below says what happened */
    }
    if (!answer) return t('admin.kit.actionFailed');
    if (!(answer.status >= 200 && answer.status < 300) && answer.status !== 404) return catalogueError(answer);
  }

  async function submit() {
    if (busy) return;
    setFailure(null);
    setDone(null);
    const found: Problem[] = [];
    for (const o of orphans) found.push({ field: `new-trip-stock-${o.id}`, text: t('admin.newTrip.errors.stockLeft', { label: o.label }) });
    for (const e of entryWants()) {
      if (placesMissing(e.choice, e.label, e.places, 'entry')) found.push({ field: `new-trip-entry-${e.distanceId}-places`, text: t('admin.newTrip.errors.entryPlaces', { distance: e.distanceName }) });
    }
    if (pkg!.hotels.length === 0) found.push({ field: 'new-hotel-here-name', text: t('admin.newTrip.errors.hotel') });
    const room = roomWant();
    if (room) {
      const fields: Record<string, string> = { name: 'new-trip-room-name', occupancy: 'new-trip-room-minOccupancy', places: 'new-trip-room-places' };
      for (const p of roomProblems(room, !!findPool(pools, 'room', room.label))) found.push({ field: fields[p.field]!, text: t(`admin.newTrip.errors.${p.key}`) });
    }
    setProblems(found);
    if (found.length > 0) return;
    setBusy(true);
    try {
      const out = await saveEntriesAndRoom(api, { editionId: pkg!.editionId, packageId: pkg!.id, entries: entryWants(), room, progress });
      setProgress(out.progress);
      if (!out.ok) {
        const error = out.result ? (out.result.body?.code === 'places_invalid' ? t('admin.catalogue.packages.editor.placesInvalid') : catalogueError(out.result)) : t('admin.pricing.errors.network');
        const base = out.what === 'entry' ? t(`${M}.failEntry`, { distance: out.name ?? '', error }) : out.what === 'room' ? t(`${M}.failRoom`, { error }) : error;
        setFailure(out.stockKept ? `${base} ${t(`${M}.stockKept`, { label: out.stockKept })}` : base);
        return;
      }
      if (out.roomMade) setValues((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([k]) => k.startsWith('entry'))) }));
      // A hotel added without a room stays on this step: the next one needs a room to price.
      if (!roomNeeded || out.roomMade) moveOn.current = true;
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      // Whatever happened, read again what is saved: a retry starts from the server, never from this page's old lists.
      await refresh();
      setBusy(false);
      if (moveOn.current) {
        moveOn.current = false;
        next();
      }
    }
  }

  async function addPicked() {
    if (busy) return;
    setFailure(null);
    setBusy(true);
    try {
      const r = await api(`/admin/catalogue/packages/${pkg!.id}/hotels`, { method: 'POST', body: { hotelId: pickHotel || cityHotels[0]?.id } });
      // A second press after the first went through: the hotel is in the package, which is what was asked.
      if (!(r.status >= 200 && r.status < 300) && !(r.status === 409 && r.body?.code === 'hotel_already_linked')) setFailure(catalogueError(r));
    } catch {
      setFailure(t('admin.pricing.errors.network'));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <form method="post" id="new-trip-rooms-form" className="form stack form--wide" noValidate aria-labelledby="new-trip-step-title" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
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

        <UnusedStockNotice pools={unused} editionId={pkg.editionId} busy={busy} onUse={target ? (id) => update({ roomPoolId: id }) : undefined} onRemove={removeStock} />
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
              <div className="actions"><button type="button" className="btn" disabled={busy} onClick={() => void addPicked()}>{t(`${M}.addPicked`)}</button></div>
            </div>
          ) : <p>{t(`${M}.noHotelInCity`, { city: race.city })}</p>}
          <NewHotelForm packageId={pkg.id} race={{ city: race.city, countryCode: race.countryCode }} hotels={hotels ?? []} onChanged={() => void refresh()} />
        </div>
      ) : null}
      <Status message={failure} />
      <Status message={done} tone="info" />
      <div className="actions wizard__actions">
        <button className="btn" type="submit" form="new-trip-rooms-form" disabled={busy} data-testid="new-trip-continue">{t('admin.newTrip.continue')}</button>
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
      <OccupancyField ctx={contextOf('new-trip-room', values, update)} open={!!err('new-trip-room-minOccupancy')} />
      {err('new-trip-room-minOccupancy') ? <p className="form-error">{err('new-trip-room-minOccupancy')}</p> : null}
      <PlacesField ctx={contextOf('new-trip-room', values, update)} fieldKey="roomPoolId" stockLabel={t('admin.catalogue.packages.roomPool')} pools={pools} createLabel={label} capacityKey="roomPlaces" />
      {err('new-trip-room-places') ? <p className="form-error">{err('new-trip-room-places')}</p> : null}
    </>
  );
}
