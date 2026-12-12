import { randomUUID } from 'node:crypto';

export const profiles = Object.freeze({
  patient: Object.freeze({ id: 'demo-patient', role: 'patient', name: 'Айя · демо' }),
  doctor:  Object.freeze({ id: 'demo-doctor',  role: 'doctor',  name: 'Врач · демо' }),
});

const southDoctor = { id: 'demo-doctor-south', role: 'doctor', name: 'Врач Юга · демо' };
const doctors = new Map([['north', profiles.doctor], ['south', southDoctor]]);
const doctorFor = clinicId => doctors.get(clinicId);
const clinics = [
  { id: 'north', name: 'Север · демо', address: 'ул. Примерная, 1' },
  { id: 'south', name: 'Юг · демо', address: 'ул. Примерная, 2' },
];
// Missing account ≠ zero debt. Never infer a patient's balance from the site.
const balances = new Map([
  [profiles.patient.id, new Map([
    ['north', { bonusPoints: 320, balanceDueKzt: 0 }],
    ['south', { bonusPoints: 0, balanceDueKzt: 4500 }],
  ])],
]);
const services = [
  { id: 'consult', name: 'Консультация' },
  { id: 'followup', name: 'Повторный приём' },
  { id: 'ultrasound', name: 'УЗИ' },
];

const monthNames = 'янв фев мар апр май июн июл авг сен окт ноя дек'.split(' ');
const pad = n => String(n).padStart(2, '0');
const DAY_MS = 86_400_000;
const DEMO_OFFSET_MS = 5 * 3_600_000;
export const NOTE_LIMIT = 2000;

export class DemoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireActor(actor) {
  if (!actor || typeof actor.id !== 'string' || !actor.id.trim() ||
      (actor.role !== 'patient' && actor.role !== 'doctor')) {
    throw new DemoError(403, 'Это действие недоступно для вашей роли.');
  }
}

export function requireRole(actor, role) {
  requireActor(actor);
  if (actor.role !== role) throw new DemoError(403, 'Это действие недоступно для вашей роли.');
}

function visibleClinics(actor, clinicId) {
  requireActor(actor);
  const sites = clinics.filter(site => (clinicId === undefined || site.id === clinicId) &&
    (actor.role === 'patient' || doctorFor(site.id)?.id === actor.id));
  if (clinicId !== undefined && !sites.length) throw new DemoError(404, 'Филиал не найден.');
  return sites;
}

// Fixed UTC+05:00 demo clock. The schedule is independent of the host's local time zone.
function createSlots(firstDay) {
  const slots = new Map();
  for (let day = 0; day < 3; day++) {
    const date = new Date((firstDay + day) * DAY_MS);
    const isoDate = date.toISOString().slice(0, 10);
    for (const clinic of clinics) {
      for (const service of services) {
        if (service.id === 'followup' && clinic.id !== 'north') continue;
        if (service.id === 'ultrasound' && clinic.id !== 'south') continue;
        const hour = (clinic.id === 'north' ? 9 : 14) + (service.id === 'consult' ? 0 : 1);
        for (const minute of ['00', '30']) {
          const time = pad(hour) + ':' + minute;
          const id = [clinic.id, service.id, isoDate.replaceAll('-', ''), pad(hour) + minute].join('-');
          slots.set(id, {
            id, clinicId: clinic.id, serviceId: service.id, doctorName: doctorFor(clinic.id).name,
            startsAt: isoDate + 'T' + time + ':00+05:00',
            label: date.getUTCDate() + ' ' + monthNames[date.getUTCMonth()] + ' · ' + time,
          });
        }
      }
    }
  }
  return slots;
}

// Explicit DTO: only doctors need the fictional card ID. Never leak a draft to a patient.
function view(row, actor) {
  const { id, slotId, clinicId, startsAt, clinicName, serviceName, doctorName, slotLabel, patientName, status } = row;
  const hide = actor.role === 'patient' && status === 'draft';
  const item = { id, slotId, clinicId, startsAt, clinicName, serviceName, doctorName, slotLabel, patientName,
    status: hide ? 'booked' : status };
  if (actor.role === 'doctor') item.patientId = row.patientId;
  if (!hide && status !== 'booked') item.note = row.note;
  return item;
}

export function createSchedule(clock = Date.now) {
  const yesterday = Math.floor((clock() + DEMO_OFFSET_MS) / DAY_MS) - 1;
  const past = createSlots(yesterday).values().next().value;
  const history = {
    id: 'history-north', slotId: 'history-north-consult', patientId: profiles.patient.id,
    doctorId: profiles.doctor.id, clinicId: past.clinicId, startsAt: past.startsAt,
    patientName: profiles.patient.name, doctorName: past.doctorName, slotLabel: past.label,
    clinicName: clinics[0].name, serviceName: services[0].name, status: 'published',
    note: 'Учебный документ. Не медицинское заключение.',
  };
  const byId = new Map([[history.id, history]]);
  const reserved = new Set();
  let currentDay;
  let slots;
  function schedule() {
    const day = Math.floor((clock() + DEMO_OFFSET_MS) / DAY_MS);
    if (day !== currentDay) {
      currentDay = day;
      slots = createSlots(day + 1);
    }
    return slots;
  }
  return {
    catalog(actor, clinicId) {
      const sites = visibleClinics(actor, clinicId);
      const account = actor.role === 'patient' ? balances.get(actor.id) : undefined;
      const items = Array.from(schedule().values())
        .filter(slot => sites.some(site => site.id === slot.clinicId))
        .map(slot => ({ ...slot, available: !reserved.has(slot.id) }));
      const offered = new Set(items.map(slot => slot.serviceId));
      // Detached projections: clients cannot mutate another session's catalog.
      return {
        clinics: sites.map(({ id, name, address }) => ({ id, name, address, ...account?.get(id) })),
        services: services.filter(service => offered.has(service.id)).map(({ id, name }) => ({ id, name })),
        slots: items,
      };
    },
    list(actor, clinicId) {
      const sites = visibleClinics(actor, clinicId);
      const ownerKey = actor.role === 'doctor' ? 'doctorId' : 'patientId';
      return Array.from(byId.values())
        .filter(row => row[ownerKey] === actor.id && sites.some(site => site.id === row.clinicId))
        .reverse()
        .map(row => view(row, actor));
    },
    book(actor, slotId) {
      requireRole(actor, 'patient');
      if (typeof slotId !== 'string' || !slotId.trim()) throw new DemoError(400, 'Выберите время.');
      const slot = schedule().get(slotId);
      if (!slot) throw new DemoError(404, 'Время не найдено. Обновите расписание.');
      // Synchronous check+insert in a single Node process; never await in this section.
      if (reserved.has(slotId)) throw new DemoError(409, 'Это время уже занято. Выберите другое.');
      const row = {
        id: randomUUID(), slotId, patientId: actor.id, doctorId: doctorFor(slot.clinicId).id,
        clinicId: slot.clinicId, startsAt: slot.startsAt,
        patientName: actor.name, doctorName: slot.doctorName, slotLabel: slot.label,
        clinicName: clinics.find(c => c.id === slot.clinicId).name,
        serviceName: services.find(s => s.id === slot.serviceId).name,
        status: 'booked',
      };
      reserved.add(slotId);
      byId.set(row.id, row);
      return view(row, actor);
    },
    update(actor, id, note, publish) {
      requireRole(actor, 'doctor');
      const row = byId.get(id);
      if (!row || actor.id !== row.doctorId) throw new DemoError(404, 'Запись не найдена.');
      if (typeof publish !== 'boolean') throw new DemoError(400, 'Укажите, публиковать ли демо-заключение.');
      if (typeof note !== 'string' || !note.trim() || note.trim().length > NOTE_LIMIT ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(note)) {
        throw new DemoError(400, 'Введите демо-заключение от 1 до 2000 символов.');
      }
      const text = note.trim();
      if (row.status === 'published') {
        if (publish && row.note === text) return view(row, actor); // Safe retry after a lost response.
        throw new DemoError(409, 'Демо-заключение уже опубликовано. Изменять его нельзя.');
      }
      row.note = text;
      row.status = publish ? 'published' : 'draft';
      return view(row, actor);
    },
  };
}
