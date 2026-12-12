import type { Appointment, Clinic, Service, Slot } from './api';

export type Period = 'upcoming' | 'past' | 'undated';

// This demo contract has a scheduled start and publication status, not an
// attendance event. Neither a posted note nor the clock proves a visit occurred.
export const timingText: Record<Period, string> = {
  upcoming: 'Приём запланирован. Время указано по клинике (UTC+5)',
  past: 'Назначенное время наступило. Проведение приёма не подтверждено',
  undated: 'Время записи нужно уточнить в клинике',
};

function instant(value?: string): number {
  // Missing timezone must not be interpreted using the phone's local timezone.
  if (!value || !/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return NaN;
  return Date.parse(value);
}

export function groupVisits(visits: Appointment[], now: number) {
  const groups: Record<Period, Appointment[]> = { upcoming: [], past: [], undated: [] };
  const timed = visits.map(item => ({ item, start: instant(item.startsAt) }));
  const scheduled = timed.filter(({ start }) => Number.isFinite(start)).sort((a, b) => a.start - b.start);
  for (const { item, start } of scheduled) {
    if (start > now) groups.upcoming.push(item);
    else groups.past.push(item);
  }
  groups.past.reverse();
  groups.undated = timed.filter(({ start }) => !Number.isFinite(start)).map(({ item }) => item);
  return groups;
}

// Keep the same privacy rule at the rendering boundary, even for malformed data.
export function publishedNote(visit: Appointment): string | null {
  if (visit.status !== 'published' || typeof visit.note !== 'string') return null;
  return visit.note.trim() || null;
}

export type Selection = { slot: Slot; site: Clinic; service: Service };

// A slot ID alone cannot certify the clinic, time or service on an echoed receipt.
// On disagreement, use a read to reconcile; don't replay an ambiguous write.
export function matchesSelection(visit: Appointment, { slot, site, service }: Selection): boolean {
  return !!visit.id.trim() && visit.slotId === slot.id && visit.clinicId === site.id &&
    slot.clinicId === site.id && slot.serviceId === service.id &&
    visit.clinicName === site.name && visit.serviceName === service.name &&
    visit.doctorName === slot.doctorName && visit.slotLabel === slot.label &&
    instant(visit.startsAt) === instant(slot.startsAt);
}

export function unresolvedSelections(pending: Selection[], mine: Appointment[]): Selection[] {
  return pending.filter(choice => !mine.some(visit => matchesSelection(visit, choice)));
}

export type Receipt = { choice: Selection; appointment: Appointment };

// A successful POST can precede its listing. Keep exactly the acknowledged
// appointment until a read returns that same ID and selection, including after
// switching screens. A conflicting row must not replace it or duplicate it.
export function awaitingRead(receipts: Receipt[], rows: Appointment[]): Receipt[] {
  return receipts.filter(({ choice, appointment }) => !rows.some(row =>
    row.id === appointment.id && matchesSelection(row, choice)));
}

export function visitsWithReceipts(rows: Appointment[], receipts: Receipt[]): Appointment[] {
  if (!receipts.length) return rows;
  const held = receipts.map(r => r.appointment);
  return [...held, ...rows.filter(row => !held.some(h => h.id === row.id || h.slotId === row.slotId))];
}
