import { localisedText, type PackageDetail } from './catalogue';
import { t } from './i18n';

/**
 * A room's name with its hotel, "Old Camp - Ulo Wing: Double or twin room", so rooms of the same type in
 * different hotels can be told apart. A label only: nothing here touches a price.
 */
export function roomLabel(pkg: PackageDetail, roomId: string): string {
  const hotel = pkg.hotels.find((h) => h.rooms.some((r) => r.id === roomId));
  const room = hotel?.rooms.find((r) => r.id === roomId);
  if (!hotel || !room) return '';
  return t('builder.roomWithHotel', { hotel: hotel.name, room: localisedText(room.name) });
}
