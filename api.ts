/** Synthetic demo only. No clinic secrets, medical API calls, or persistent storage. */
export type Role = 'patient' | 'doctor';
export type Clinic = {
  id: string;
  name: string;
  address: string;
  bonusPoints?: number;
  balanceDueKzt?: number;
};
export type Service = { id: string; name: string };
export type Slot = {
  id: string;
  clinicId: string;
  serviceId: string;
  doctorName: string;
  startsAt: string;
  label: string;
  available: boolean;
};
export type Catalog = { clinics: Clinic[]; services: Service[]; slots: Slot[] };
export type Appointment = {
  id: string;
  slotId: string;
  clinicId?: string;
  startsAt?: string;
  clinicName: string;
  serviceName: string;
  doctorName: string;
  slotLabel: string;
  patientName: string;
  patientId?: string;
  status: 'booked' | 'draft' | 'published';
  note?: string;
};
export type Api = {
  readonly demoMode: 'offline' | 'shared';
  catalog(): Promise<Catalog>;
  appointments(): Promise<{ appointments: Appointment[] }>;
  book(slotId: string): Promise<{ appointment: Appointment }>;
  update(id: string, note: string, publish: boolean): Promise<{ appointment: Appointment }>;
};

/** A short cross-screen reference, not an authorization key or patient ID. */
export function visitReference(id: string): string {
  if (id === 'history-north') return 'ДЕМО-001';
  const local = /^local-.+-\d{4}(\d{4})-(\d{4})$/.exec(id);
  return local ? local[1] + local[2] : id.slice(0, 8).toUpperCase();
}

export function demoBookingReceipt(mode: Api['demoMode'], visit: Appointment): string {
  const where = mode === 'offline' ? 'только на этом устройстве' : 'на общем демостенде';
  return 'Учебная запись № ' + visitReference(visit.id) + ' · ' + visit.slotLabel +
    '\nСохранена ' + where + '. В МИС MyDoc не отправлена.';
}

type Session = { api: Api; name: string };
const wrongRole = 'Действие недоступно для этой роли.';
const badResponse = 'Неверный ответ демо-сервера. Проверьте адрес и версию сервера.';
const conflict = 'Время уже занято. Обновите расписание и выберите другое окно.';
const readOnly = 'Опубликованное заключение нельзя изменить.';
const missing = 'Запись или время не найдены. Обновите список.';
const invalidNote = 'Введите текст от 1 до 2000 знаков без служебных символов.';
const uncertain = 'Нет подтверждения от сервера. Обновите список записей перед повтором.';
const badUrl = 'Укажите адрес демо-сервера HTTPS или локальной сети без параметров.';

function validateNote(note: string, publish: boolean): string {
  if (typeof note !== 'string' || typeof publish !== 'boolean' || !note.trim() ||
      note.trim().length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note)) {
    throw new Error(invalidNote);
  }
  return note.trim();
}

// Defense in depth: choose fields explicitly and never surface a draft to a patient.
// Remote authorization and actual patient isolation must also happen on the server.
function visible(raw: Appointment, role: Role): Appointment {
  if (!raw || !['booked', 'draft', 'published'].includes(raw.status) ||
      ![raw.id, raw.slotId, raw.clinicName, raw.serviceName, raw.doctorName, raw.slotLabel,
        raw.patientName].every(value => typeof value === 'string' && value.length > 0)) {
    throw new Error(badResponse);
  }
  if (role === 'doctor' && raw.clinicId !== 'north') throw new Error(badResponse);
  const status = role === 'patient' && raw.status === 'draft' ? 'booked' : raw.status;
  const item: Appointment = {
    id: raw.id, slotId: raw.slotId, clinicName: raw.clinicName, serviceName: raw.serviceName,
    doctorName: raw.doctorName, slotLabel: raw.slotLabel, patientName: raw.patientName, status,
  };
  if (role === 'doctor' && typeof raw.patientId === 'string') item.patientId = raw.patientId;
  if (typeof raw.clinicId === 'string') item.clinicId = raw.clinicId;
  if (typeof raw.startsAt === 'string' && Number.isFinite(Date.parse(raw.startsAt))) item.startsAt = raw.startsAt;
  if (status !== 'booked' && typeof raw.note === 'string') item.note = raw.note;
  return item;
}

function checkedCatalog(data: Catalog, role: Role): Catalog {
  if (!data || !Array.isArray(data.clinics) || !Array.isArray(data.services) ||
      !Array.isArray(data.slots) ||
      !data.clinics.every(c => c && typeof c.id === 'string' && typeof c.name === 'string' &&
        typeof c.address === 'string' &&
        (c.bonusPoints === undefined || Number.isFinite(c.bonusPoints)) &&
        (c.balanceDueKzt === undefined || Number.isFinite(c.balanceDueKzt))) ||
      !data.services.every(s => s && typeof s.id === 'string' && typeof s.name === 'string') ||
      !data.slots.every(s => s && typeof s.id === 'string' && typeof s.available === 'boolean' &&
        typeof s.doctorName === 'string' && typeof s.label === 'string' &&
        typeof s.startsAt === 'string' && Number.isFinite(Date.parse(s.startsAt)) &&
        data.clinics.some(c => c.id === s.clinicId) && data.services.some(t => t.id === s.serviceId))) {
    throw new Error(badResponse);
  }
  if (role === 'doctor') {
    // This demo account only has access to the North site. The server enforces this too.
    return {
      clinics: data.clinics.filter(c => c.id === 'north').map(({ id, name, address }) => ({ id, name, address })),
      services: data.services.filter(s => s.id === 'consult' || s.id === 'followup'),
      slots: data.slots.filter(s => s.clinicId === 'north'),
    };
  }
  return data;
}

/** Only the team's demo origin is intended here, never MyDoc infrastructure. */
function demoOrigin(input: string): string {
  const match = /^(https?):\/\/([a-z0-9.-]+|\[::1\])(?::([0-9]{1,5}))?((?:\/[a-z0-9_-]+)*)\/*$/i.exec(input);
  if (!match) throw new Error(badUrl);
  const [, scheme, hostname, port, prefix] = match;
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host.startsWith('.') || host.includes('..') ||
      (port && (Number(port) < 1 || Number(port) > 65535))) throw new Error(badUrl);
  if (/(^|\.)my-?doc\.kz$/.test(host)) {
    throw new Error('Адрес MyDoc не предназначен для демо. Нужен сервер команды.');
  }
  const lan = /^(?:localhost|\[::1\]|(?:127|10)\.\d{1,3}\.\d{1,3}\.\d{1,3}|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3})$/.test(host);
  if (scheme.toLowerCase() === 'http' && !lan) throw new Error(badUrl);
  return scheme.toLowerCase() + '://' + host + (port ? ':' + port : '') + prefix;
}

function statusMessage(status: number, method: string): string {
  switch (status) {
    case 400:
    case 413:
    case 422: return method === 'PATCH' ? invalidNote : 'Проверьте выбранное время и обновите список.';
    case 401: return 'Сессия истекла. Войдите снова.';
    case 403: return wrongRole;
    case 404: return missing;
    case 409: return method === 'PATCH' ? readOnly : conflict;
    case 429: return 'Слишком много запросов. Подождите немного и обновите список.';
    default: return 'Демо-сервер недоступен. Проверьте подключение и попробуйте снова.';
  }
}

async function request<T>(base: string, path: string, method: 'GET' | 'POST' | 'PATCH',
                          token?: string, body?: object): Promise<T> {
  const isChange = path !== '/session' && method !== 'GET';
  const controller = new AbortController();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Also race body parsing: some native clients do not immediately honor abort.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(isChange ? uncertain : 'Демо-сервер не успел ответить. Попробуйте ещё раз.'));
        controller.abort();
      }, 10000);
    });
    const operation = async (): Promise<T> => {
      const response = await fetch(base + '/v1' + path, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal, redirect: 'error', credentials: 'omit',
      }).catch(() => {
        throw new Error(isChange ? uncertain : 'Нет связи с демо-сервером. Проверьте подключение и адрес.');
      });
      if (!response.ok) {
        if (path === '/session' && response.status === 404) throw new Error(badResponse);
        throw new Error(isChange && response.status >= 500 ? uncertain : statusMessage(response.status, method));
      }
      return response.json().catch(() => { throw new Error(isChange ? uncertain : badResponse); });
    };
    return await Promise.race([deadline, operation()]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function remoteSession(role: Role, base: string): Promise<Session> {
  const data = await request<{ role: Role; token: string; name: string }>(
    base, '/session', 'POST', undefined, { role },
  );
  if (!data || data.role !== role || typeof data.name !== 'string' || !data.name.trim() ||
      typeof data.token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(data.token)) {
    throw new Error(badResponse);
  }
  const { token, name } = data;
  const api: Api = {
    demoMode: 'shared',
    async catalog() {
      return checkedCatalog(await request<Catalog>(base, '/catalog', 'GET', token), role);
    },
    async appointments() {
      const result = await request<{ appointments: Appointment[] }>(base, '/appointments', 'GET', token);
      if (!result || !Array.isArray(result.appointments)) throw new Error(badResponse);
      return { appointments: result.appointments.map(a => visible(a, role)) };
    },
    async book(slotId) {
      if (role !== 'patient') throw new Error(wrongRole);
      if (!slotId) throw new Error(missing);
      const result = await request<{ appointment: Appointment }>(
        base, '/appointments', 'POST', token, { slotId },
      );
      if (result?.appointment?.slotId !== slotId || result.appointment.status !== 'booked') {
        throw new Error(uncertain);
      }
      return { appointment: visible(result.appointment, role) };
    },
    async update(id, note, publish) {
      if (role !== 'doctor') throw new Error(wrongRole);
      if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error(missing);
      const text = validateNote(note, publish);
      const result = await request<{ appointment: Appointment }>(
        base, '/appointments/' + encodeURIComponent(id), 'PATCH', token, {
          note: text, publish,
        },
      );
      if (result?.appointment?.id !== id || result.appointment.status !== (publish ? 'published' : 'draft') ||
          result.appointment.note !== text) {
        throw new Error(uncertain);
      }
      return { appointment: visible(result.appointment, role) };
    },
  };
  return { name, api };
}

// Local fallback: one synthetic patient and one signed-in doctor from the north site.
// Shared in this JS runtime only, including across intentional demo role changes.
const names = { patient: 'Айя · демо', doctor: 'Врач · демо' };
const sites: Clinic[] = [
  { id: 'north', name: 'Север · демо', address: 'ул. Примерная, 1', bonusPoints: 320, balanceDueKzt: 0 },
  { id: 'south', name: 'Юг · демо', address: 'ул. Примерная, 2', bonusPoints: 0, balanceDueKzt: 4500 },
];
const services: Service[] = [
  { id: 'consult', name: 'Консультация' },
  { id: 'followup', name: 'Повторный приём' },
  { id: 'ultrasound', name: 'УЗИ' },
];
const months = 'янв фев мар апр май июн июл авг сен окт ноя дек'.split(' ');
const localRows = new Map<string, Appointment>();
const reserved = new Set<string>();

function slotAt(day: number, clinicId: string, serviceId: string, time: string): Slot {
  const date = new Date(day * 86400000);
  const iso = date.toISOString().slice(0, 10);
  const id = [clinicId, serviceId, iso.replace(/-/g, ''), time.replace(':', '')].join('-');
  return {
    id, clinicId, serviceId,
    doctorName: clinicId === 'north' ? names.doctor : 'Врач Юга · демо',
    startsAt: iso + 'T' + time + ':00+05:00',
    label: date.getUTCDate() + ' ' + months[date.getUTCMonth()] + ' · ' + time,
    available: !reserved.has(id),
  };
}

function kazakhDay(): number {
  return Math.floor((Date.now() + 5 * 3600000) / 86400000);
}

function localSlots(): Slot[] {
  const slots: Slot[] = [];
  const today = kazakhDay();
  for (let day = today + 1; day <= today + 3; day++) {
    for (const site of sites) {
      const north = site.id === 'north';
      for (const service of ['consult', north ? 'followup' : 'ultrasound']) {
        const hour = (north ? 9 : 14) + Number(service !== 'consult');
        for (const minute of ['00', '30']) {
          slots.push(slotAt(day, site.id, service, String(hour).padStart(2, '0') + ':' + minute));
        }
      }
    }
  }
  return slots;
}

function newRow(id: string, slot: Slot): Appointment {
  return {
    id, slotId: slot.id, clinicId: slot.clinicId, startsAt: slot.startsAt,
    clinicName: sites.find(c => c.id === slot.clinicId)!.name,
    serviceName: services.find(s => s.id === slot.serviceId)!.name,
    doctorName: slot.doctorName, patientName: names.patient, patientId: 'demo-patient',
    slotLabel: slot.label, status: 'booked',
  };
}

function localSession(role: Role): Session {
  if (!localRows.size) {
    const row = newRow('history-north', slotAt(kazakhDay() - 1, 'north', 'consult', '09:00'));
    localRows.set(row.id, {
      ...row, slotId: 'history-north-consult', status: 'published',
      note: 'Учебный документ. Не медицинское заключение.',
    });
  }
  const api: Api = {
    demoMode: 'offline',
    async catalog() {
      return checkedCatalog({
        clinics: sites.map(c => ({ ...c })),
        services: services.map(s => ({ ...s })),
        slots: localSlots(),
      }, role);
    },
    async appointments() {
      const appointments = Array.from(localRows.values()).reverse()
        .filter(row => role === 'patient' || row.clinicId === 'north')
        .map(row => visible(row, role));
      return { appointments };
    },
    async book(slotId) {
      if (role !== 'patient') throw new Error(wrongRole);
      const slot = localSlots().find(s => s.id === slotId);
      if (!slot) throw new Error(missing);
      if (!slot.available) throw new Error(conflict);
      const row = newRow('local-' + slot.id, slot);
      // No await between availability check and reservation.
      reserved.add(slotId);
      localRows.set(row.id, row);
      return { appointment: visible(row, role) };
    },
    async update(id, note, publish) {
      if (role !== 'doctor') throw new Error(wrongRole);
      const row = localRows.get(id);
      if (!row || row.clinicId !== 'north') throw new Error(missing);
      const text = validateNote(note, publish);
      if (row.status === 'published') {
        if (!publish || row.note !== text) throw new Error(readOnly);
      } else {
        row.note = text;
        row.status = publish ? 'published' : 'draft';
      }
      return { appointment: visible(row, role) };
    },
  };
  return { api, name: names[role] };
}

/** An empty base URL explicitly selects offline demo mode. Network failures never do. */
export async function login(role: Role, baseUrl: string): Promise<Session> {
  if (role !== 'patient' && role !== 'doctor') throw new Error(wrongRole);
  if (typeof baseUrl !== 'string') throw new Error(badUrl);
  const input = baseUrl.trim();
  return input ? remoteSession(role, demoOrigin(input)) : localSession(role);
}

