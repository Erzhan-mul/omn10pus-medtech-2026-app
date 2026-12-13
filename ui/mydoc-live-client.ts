// Pure TypeScript client & validators for the MyDoc live-read gateway.
// Never talks directly to *.my-doc.kz, never stores credentials, and never
// substitutes mock/demo records when the live gateway fails.

export type LiveBranch = {
  id: number;
  name: string;
  short_name: string;
  alias: string;
};

export type LiveCategory = {
  id: number;
  branch_id: number;
  name: string;
};

export type LiveService = {
  id: number;
  cat_id: number;
  branch_id: number;
  name: string;
  cost: number;
  minCost: number;
  maxCost: number;
  duration: number;
  durationMinutes: number;
  slots_count: number;
  first_date: string;
};

export type LiveStaffMember = {
  id: number;
  displayName: string;
  position: string;
  duration: number | null;
  durationMinutes: number | null;
  cost: number | null;
};

export type LiveSlotWindow = {
  from: number;
  to: number;
  from_time: string;
  to_time: string;
};

export type LiveBranchesPayload = {
  timezone: string;
  updatedAtUtc5: string;
  cached: boolean;
  branches: LiveBranch[];
};

export type LiveServicesPayload = {
  branchId: number;
  timezone: string;
  updatedAtUtc5: string;
  cached: boolean;
  categories: LiveCategory[];
  services: LiveService[];
};

export type LiveStaffPayload = {
  branchId: number;
  serviceIds: number[];
  timezone: string;
  updatedAtUtc5: string;
  cached: boolean;
  staff: LiveStaffMember[];
};

export type LiveAvailabilityPayload = {
  branchId: number;
  staffId: number;
  serviceIds: number[];
  requestedDate: string | null;
  date: string | null;
  timezone: string;
  updatedAtUtc5: string;
  cached: boolean;
  minDurationSeconds: number | null;
  requiredDurationSeconds: number | null;
  slots: LiveSlotWindow[];
  fittingSlots: LiveSlotWindow[];
  availableDates: string[];
};

export class LiveGatewayClientError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'LiveGatewayClientError';
    this.status = status;
  }
}

const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function trustedPilotOrigin(value?: string): string | null {
  if (!value || value.length > 270) return null;
  const trimmed = value.trim();
  if (trimmed !== value) return null;
  const parts = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/.exec(trimmed.toLowerCase());
  if (!parts) return null;
  const [, scheme, host, port] = parts;
  if (host.length > 253 || (port && Number(port) > 65535) || /(^|\.)(my-doc|mydoc)\.kz$/.test(host)) {
    return null;
  }
  if (scheme === 'http' && host !== 'localhost' && host !== '127.0.0.1') return null;
  if (host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null;
  try {
    const url = new URL(trimmed.toLowerCase());
    return url.hostname === host && url.origin === trimmed.toLowerCase() ? url.origin : null;
  } catch {
    return null;
  }
}

export function formatTenge(cost: number | null, minCost?: number, maxCost?: number): string {
  const fmt = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
  if (cost === null || !Number.isFinite(cost)) return 'Цена по прайсу филиала';
  if (typeof minCost === 'number' && typeof maxCost === 'number' && Number.isFinite(minCost) && Number.isFinite(maxCost) && minCost < maxCost) {
    return `${fmt(minCost)} – ${fmt(maxCost)}`;
  }
  return fmt(cost);
}

export function formatDurationMinutes(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return 'длительность уточняется';
  return `${Math.max(1, Math.round(seconds / 60))} мин`;
}

export function formatRuDate(isoDate: string | null | undefined): string {
  if (!isoDate || !DATE_RE.test(isoDate)) return 'Дата не выбрана';
  const [y, m, d] = isoDate.split('-');
  return `${d}.${m}.${y}`;
}

export function suggestAlternativeDates(selectedDate: string | null, availableDates: readonly string[]): string[] {
  return availableDates.filter(d => DATE_RE.test(d) && d !== selectedDate);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isPosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function getGatewayJson(
  baseOrigin: string,
  pathWithQuery: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const validOrigin = trustedPilotOrigin(baseOrigin);
  if (!validOrigin) {
    throw new LiveGatewayClientError('Некорректный адрес шлюза живого каталога MyDoc.');
  }
  const url = validOrigin + pathWithQuery;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new LiveGatewayClientError('Нет соединения с HTTPS-шлюзом MyDoc. Проверьте мобильный интернет.');
  }

  if (response.redirected) {
    throw new LiveGatewayClientError('Шлюз вернул небезопасное перенаправление.', response.status);
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new LiveGatewayClientError(`Некорректный ответ шлюза (HTTP ${response.status}).`, response.status);
  }
  const text = await response.text();
  if (text.length > 512 * 1024) {
    throw new LiveGatewayClientError('Ответ шлюза превысил допустимый размер.', response.status);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LiveGatewayClientError('Шлюз вернул повреждённый JSON.', response.status);
  }
  if (!isObject(parsed)) {
    throw new LiveGatewayClientError('Неверный формат ответа шлюза.', response.status);
  }
  if (response.status !== 200) {
    const serverMessage = typeof parsed.message === 'string' && parsed.message.length <= 200
      ? parsed.message
      : `Шлюз MyDoc вернул ошибку (HTTP ${response.status}).`;
    throw new LiveGatewayClientError(serverMessage, response.status);
  }
  return parsed;
}

export async function fetchLiveBranches(
  baseOrigin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveBranchesPayload> {
  const data = await getGatewayJson(baseOrigin, '/v1/live/branches', signal, fetchFn);
  if (typeof data.updatedAtUtc5 !== 'string' || !CLOCK_RE.test(data.updatedAtUtc5) || !Array.isArray(data.branches)) {
    throw new LiveGatewayClientError('Ответ со списком филиалов не прошёл проверку контракта.');
  }
  const branches: LiveBranch[] = data.branches.map(item => {
    if (!isObject(item) || !isPosInt(item.id) || typeof item.name !== 'string' || typeof item.short_name !== 'string') {
      throw new LiveGatewayClientError('Некорректная карточка филиала в ответе шлюза.');
    }
    if ('bin' in item || 'director' in item) {
      throw new LiveGatewayClientError('Ответ филиала содержит неотфильтрованные служебные поля.');
    }
    return {
      id: item.id,
      name: item.name,
      short_name: item.short_name,
      alias: typeof item.alias === 'string' && item.alias ? item.alias : item.short_name,
    };
  });
  return {
    timezone: 'UTC+5',
    updatedAtUtc5: data.updatedAtUtc5,
    cached: Boolean(data.cached),
    branches,
  };
}

export async function fetchLiveServices(
  baseOrigin: string,
  branchId: number,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveServicesPayload> {
  if (!isPosInt(branchId)) throw new LiveGatewayClientError('Некорректный идентификатор филиала.');
  const data = await getGatewayJson(baseOrigin, `/v1/live/services?branch_id=${branchId}`, signal, fetchFn);
  if (typeof data.updatedAtUtc5 !== 'string' || !CLOCK_RE.test(data.updatedAtUtc5) ||
      !Array.isArray(data.categories) || !Array.isArray(data.services)) {
    throw new LiveGatewayClientError('Ответ со списком услуг не прошёл проверку контракта.');
  }
  const categories: LiveCategory[] = data.categories.map(cat => {
    if (!isObject(cat) || !isPosInt(cat.id) || !isPosInt(cat.branch_id) || typeof cat.name !== 'string') {
      throw new LiveGatewayClientError('Некорректная категория услуг.');
    }
    return { id: cat.id, branch_id: cat.branch_id, name: cat.name };
  });
  const services: LiveService[] = data.services.map(svc => {
    if (!isObject(svc) || !isPosInt(svc.id) || !isPosInt(svc.cat_id) || !isPosInt(svc.branch_id) ||
        typeof svc.name !== 'string' || typeof svc.cost !== 'number' || typeof svc.minCost !== 'number' ||
        typeof svc.maxCost !== 'number' || !isPosInt(svc.duration) || typeof svc.first_date !== 'string') {
      throw new LiveGatewayClientError('Некорректная услуга в ответе шлюза.');
    }
    return {
      id: svc.id,
      cat_id: svc.cat_id,
      branch_id: svc.branch_id,
      name: svc.name,
      cost: svc.cost,
      minCost: svc.minCost,
      maxCost: svc.maxCost,
      duration: svc.duration,
      durationMinutes: isPosInt(svc.durationMinutes) ? svc.durationMinutes : Math.max(1, Math.round(svc.duration / 60)),
      slots_count: typeof svc.slots_count === 'number' ? svc.slots_count : 0,
      first_date: svc.first_date,
    };
  });
  return {
    branchId,
    timezone: 'UTC+5',
    updatedAtUtc5: data.updatedAtUtc5,
    cached: Boolean(data.cached),
    categories,
    services,
  };
}

export async function fetchLiveStaff(
  baseOrigin: string,
  branchId: number,
  serviceId: number,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveStaffPayload> {
  if (!isPosInt(branchId) || !isPosInt(serviceId)) {
    throw new LiveGatewayClientError('Некорректные параметры загрузки специалистов.');
  }
  const data = await getGatewayJson(
    baseOrigin,
    `/v1/live/staff?branch_id=${branchId}&service_ids=${serviceId}`,
    signal,
    fetchFn,
  );
  if (typeof data.updatedAtUtc5 !== 'string' || !CLOCK_RE.test(data.updatedAtUtc5) || !Array.isArray(data.staff)) {
    throw new LiveGatewayClientError('Ответ со списком специалистов не прошёл проверку контракта.');
  }
  const staff: LiveStaffMember[] = data.staff.map((item, idx) => {
    if (!isObject(item) || !isPosInt(item.id) || typeof item.position !== 'string') {
      throw new LiveGatewayClientError('Некорректная карточка специалиста.');
    }
    if ('fullname' in item || 'photo' in item) {
      throw new LiveGatewayClientError('Ответ содержит необезличенные поля специалиста.');
    }
    const duration = item.duration === null ? null : isPosInt(item.duration) ? item.duration : null;
    return {
      id: item.id,
      displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName : `Специалист #${idx + 1}`,
      position: item.position,
      duration,
      durationMinutes: duration ? Math.max(1, Math.round(duration / 60)) : null,
      cost: typeof item.cost === 'number' && Number.isFinite(item.cost) ? item.cost : null,
    };
  });
  return {
    branchId,
    serviceIds: [serviceId],
    timezone: 'UTC+5',
    updatedAtUtc5: data.updatedAtUtc5,
    cached: Boolean(data.cached),
    staff,
  };
}

export async function fetchLiveAvailability(
  baseOrigin: string,
  params: { branchId: number; serviceId: number; staffId: number; date?: string; durationSeconds?: number },
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveAvailabilityPayload> {
  const { branchId, serviceId, staffId, date, durationSeconds } = params;
  if (!isPosInt(branchId) || !isPosInt(serviceId) || !isPosInt(staffId)) {
    throw new LiveGatewayClientError('Некорректные параметры загрузки расписания.');
  }
  if (date !== undefined && !DATE_RE.test(date)) {
    throw new LiveGatewayClientError('Дата должна передаваться в формате YYYY-MM-DD (UTC+5).');
  }
  let query = `/v1/live/availability?branch_id=${branchId}&service_ids=${serviceId}&staff_id=${staffId}`;
  if (date) query += `&date=${date}`;
  if (durationSeconds && isPosInt(durationSeconds)) query += `&duration=${durationSeconds}`;

  const data = await getGatewayJson(baseOrigin, query, signal, fetchFn);
  if (typeof data.updatedAtUtc5 !== 'string' || !CLOCK_RE.test(data.updatedAtUtc5) ||
      !Array.isArray(data.slots) || !Array.isArray(data.fittingSlots) || !Array.isArray(data.availableDates)) {
    throw new LiveGatewayClientError('Ответ с окнами расписания не прошёл проверку контракта.');
  }
  const parseSlots = (arr: unknown[]): LiveSlotWindow[] => arr.map(w => {
    if (!isObject(w) || typeof w.from !== 'number' || typeof w.to !== 'number' ||
        typeof w.from_time !== 'string' || typeof w.to_time !== 'string') {
      throw new LiveGatewayClientError('Некорректный интервал времени в расписании.');
    }
    return { from: w.from, to: w.to, from_time: w.from_time, to_time: w.to_time };
  });
  const availableDates = data.availableDates.filter((d): d is string => typeof d === 'string' && DATE_RE.test(d));
  return {
    branchId,
    staffId,
    serviceIds: [serviceId],
    requestedDate: typeof data.requestedDate === 'string' ? data.requestedDate : null,
    date: typeof data.date === 'string' ? data.date : null,
    timezone: 'UTC+5',
    updatedAtUtc5: data.updatedAtUtc5,
    cached: Boolean(data.cached),
    minDurationSeconds: typeof data.minDurationSeconds === 'number' ? data.minDurationSeconds : null,
    requiredDurationSeconds: typeof data.requiredDurationSeconds === 'number' ? data.requiredDurationSeconds : null,
    slots: parseSlots(data.slots),
    fittingSlots: parseSlots(data.fittingSlots),
    availableDates,
  };
}
