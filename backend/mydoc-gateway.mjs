// Server only. MyDoc public API v1.1.0 §§1,19–21: https://api.my-doc.kz/
// No default network transport, credentials, client routes, patient or write methods.
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = 'https://api.my-doc.kz/api/';
const MAX_BYTES = 512 * 1024;
const codes = {
  disabled: 'Справочники MyDoc отключены.',
  config: 'Не настроен допуск к тестовому справочнику.',
  request: 'Проверьте параметры справочника.',
  scope: 'Филиал недоступен.',
  unavailable: 'Нет ответа от справочника MyDoc.',
  rejected: 'MyDoc не подтвердил успешный ответ.',
  invalid: 'Ответ справочника MyDoc не прошёл проверку.',
  timeout: 'Справочник MyDoc не ответил вовремя.',
  busy: 'Слишком много запросов к справочнику.',
};

export class MyDocReadError extends Error {
  constructor(code) {
    super(codes[code]);
    this.name = 'MyDocReadError';
    this.code = code;
  }
}
function check(ok, code = 'invalid') {
  if (!ok) throw new MyDocReadError(code);
}

// One FIFO per subscriber/process, shared across readers and any future writer.
// Do not fork workers with the same subscriber unless using a distributed pacer.
export function createMyDocPacer({ now = () => performance.now(), wait = sleep } = {}) {
  let tail = Promise.resolve(), nextStart = 0, pending = 0;
  return Object.freeze({
    run(task) {
      if (pending >= 16) return Promise.reject(new MyDocReadError('busy'));
      pending++;
      const call = tail.then(async () => {
        while (now() < nextStart) await wait(Math.ceil(nextStart - now()));
        nextStart = now() + 2000;
        return task();
      });
      tail = call.then(() => { pending--; }, () => { pending--; });
      return call;
    },
  });
}
export const sharedMyDocPacer = createMyDocPacer();

const id = n => Number.isSafeInteger(n) && n > 0;
const money = n => Number.isFinite(n) && n >= 0;
const record = obj => !!obj && typeof obj === 'object' && !Array.isArray(obj);
const label = s => typeof s === 'string' && !!s.trim() && s.length <= 300 && !/[\u0000-\u001f\u007f]/u.test(s);
const dateOnly = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const time = sec => String(Math.floor(sec / 3600)).padStart(2, '0') + ':' +
  String(Math.floor(sec / 60) % 60).padStart(2, '0');

function ids(values, code) {
  check(Array.isArray(values) && values.length > 0 && values.length <= 32 &&
    new Set(values).size === values.length && Array.from(values).every(id), code);
  return [...values];
}
function rows(items, project) {
  check(Array.isArray(items));
  const seen = new Set();
  return items.map(item => {
    check(record(item) && id(item.id) && !seen.has(item.id));
    seen.add(item.id);
    return project(item);
  });
}
function branches(data, branchId) {
  return rows(data, ({ id, name, short_name }) => {
    check(id === branchId && label(name) && label(short_name));
    return { id, name, short_name };
  });
}
function services(data, branchId) {
  check(record(data));
  const categories = rows(data.categories, ({ id, name, branch_id }) => {
    check(branch_id === branchId && label(name));
    return { id, name, branch_id };
  });
  const cats = new Set(categories.map(item => item.id));
  const services = rows(data.services, item => {
    const { id: serviceId, cat_id, branch_id, name, cost, minCost, maxCost, duration,
      isonline, status, slots_count, max_window, first_date } = item;
    check(branch_id === branchId && cats.has(cat_id) && label(name) &&
      money(cost) && money(minCost) && money(maxCost) && minCost <= maxCost &&
      id(duration) && isonline === 1 && status === 1 && id(slots_count) &&
      id(max_window) && max_window >= duration && dateOnly(first_date));
    return { id: serviceId, cat_id, branch_id, name, cost, minCost, maxCost, duration,
      isonline, status, slots_count, max_window, first_date };
  });
  return { categories, services };
}
function staff(data, branchId) {
  return rows(data, item => {
    const { id: staffId, fullname, position, duration, cost } = item;
    check((!Object.hasOwn(item, 'branch_id') || item.branch_id === branchId) &&
      label(fullname) && label(position) && (duration === null || id(duration)) &&
      (cost === null || money(cost)));
    return { id: staffId, fullname, position, duration, cost };
  });
}
function availability(data, branchId, wantedStaff, wantedServices, wantedDate) {
  check(record(data));
  const { date, master_id, service_ids, min_duration, slots, available_dates } = data;
  check(!Object.hasOwn(data, 'branch_id') || data.branch_id === branchId);
  const actual = ids(service_ids, 'invalid');
  check(master_id === wantedStaff && actual.length === wantedServices.length &&
    actual.every(x => wantedServices.includes(x)) &&
    Array.isArray(slots) && Array.isArray(available_dates) && available_dates.every(dateOnly) &&
    (min_duration === null || id(min_duration)));
  if (date === null) check(!slots.length && !available_dates.length);
  else check(dateOnly(date) && (!wantedDate || date === wantedDate));
  // §21.1: if supplied, date_ts must identify the selected day's midnight
  // in MyDoc's UTC+5, independently of the server's local time zone.
  if (Object.hasOwn(data, 'date_ts')) {
    const midnight = date === null ? null : Date.parse(date + 'T00:00:00+05:00') / 1000;
    check(data.date_ts === midnight);
  }
  const windows = slots.map(window => {
    check(record(window));
    const { from, to, from_time, to_time } = window;
    check(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to &&
      to <= 86400 && from_time === time(from) && to_time === time(to) &&
      min_duration !== null && to - from >= min_duration);
    return { from, to, from_time, to_time };
  });
  return { date, master_id, service_ids: actual, min_duration, slots: windows, available_dates: [...available_dates] };
}

async function readJson(response) {
  check(response.status === 200 && response.redirected !== true, 'rejected');
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  check(mime === 'application/json' && !!response.body);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    check(bytes <= MAX_BYTES);
    chunks.push(chunk);
  }
  let envelope;
  try {
    envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new MyDocReadError('invalid');
  }
  check(record(envelope) && envelope.IsSuccess === true && envelope.Error == null, 'rejected');
  check(envelope.Data != null);
  return envelope.Data;
}

// Only the server operator may provide fetchImpl. That wrapper, never a mobile
// request, supplies the subscriber's raw Authorization header (not Bearer).
export function createMyDocGateway({
  enabled = false, allowedBranchIds = [], fetchImpl, pacer = sharedMyDocPacer, timeoutMs = 8000,
} = {}) {
  const configured = enabled === true;
  const allowed = configured ? ids(allowedBranchIds, 'config') : [];
  if (configured) check(typeof fetchImpl === 'function' && typeof pacer?.run === 'function' &&
    Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000, 'config');
  function scope(branchId) {
    check(configured, 'disabled');
    check(id(branchId) && allowed.includes(branchId), 'scope');
  }
  async function get(route, params, project) {
    const url = new URL(route, BASE);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return pacer.run(async () => {
      const controller = new AbortController();
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new MyDocReadError('timeout'));
            controller.abort();
          }, timeoutMs);
        });
        const request = async () => {
          const response = await fetchImpl(url.href, {
            method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store',
            credentials: 'omit', redirect: 'error', signal: controller.signal,
          });
          return project(await readJson(response));
        };
        return await Promise.race([request(), timeout]);
      } catch (error) {
        if (error instanceof MyDocReadError) throw new MyDocReadError(error.code);
        throw new MyDocReadError('unavailable');
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    });
  }
  return Object.freeze({
    async branches() {
      check(configured, 'disabled');
      const result = [];
      // Use the documented exact id filter; never request an unscoped page.
      for (const branchId of allowed) {
        result.push(...await get('branches', { id: branchId }, data => branches(data, branchId)));
      }
      return result;
    },
    async services({ branchId } = {}) {
      scope(branchId);
      return get('bookingservices', { branch_id: branchId }, data => services(data, branchId));
    },
    async staff({ branchId, serviceIds } = {}) {
      scope(branchId);
      const services = ids(serviceIds, 'request');
      return get('bookingstaff', { branch_id: branchId, service_ids: services.join(',') },
        data => staff(data, branchId));
    },
    async availability({ branchId, staffId, serviceIds, date } = {}) {
      scope(branchId);
      const services = ids(serviceIds, 'request');
      check(id(staffId) && (date === undefined || dateOnly(date)), 'request');
      const params = { branch_id: branchId, staff_id: staffId, service_ids: services.join(',') };
      if (date !== undefined) params.datetime = date;
      return get('bookingavailability', params, data => availability(data, branchId, staffId, services, date));
    },
  });
}
