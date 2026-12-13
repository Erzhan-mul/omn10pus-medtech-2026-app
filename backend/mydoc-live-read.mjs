// Single-process MyDoc live-read gateway (API v1.1.0 §§1,19–21) with optional
// operator-gated readback / 1-shot Scenario A write sharing one 2s FIFO pacer.
// Raw subscriberToken stays strictly server-side; doctor names, BIN/IIN,
// patient IDs and booking tokens are never returned to clients or logged.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createMyDocGateway, MyDocReadError, sharedMyDocPacer } from './mydoc-gateway.mjs';
import { createServerMyDocTransport } from './mydoc-transport.mjs';
import { createReadOnlyMyDocMobileProof } from './mydoc-mobile-readback.mjs';
import { createAuthorizedTestMobilePilot } from './mydoc-mobile-runner.mjs';

const UTC5_MS = 5 * 3600_000;
const MAX_CACHE_ENTRIES = 256;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POS_INT_RE = /^[1-9]\d{0,14}$/;
const CSV_IDS_RE = /^[1-9]\d{0,14}(?:,[1-9]\d{0,14})*$/;

export function formatAlmatyClock(epochMs = Date.now()) {
  const shifted = new Date(epochMs + UTC5_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parseAllowedBranchIds(input) {
  const raw = Array.isArray(input)
    ? input.map(v => String(v).trim())
    : typeof input === 'string'
      ? input.split(',').map(v => v.trim()).filter(Boolean)
      : [];
  if (!raw.length || raw.length > 16 || !raw.every(v => POS_INT_RE.test(v))) {
    throw new Error('INVALID_ALLOWED_BRANCH_IDS');
  }
  const nums = raw.map(Number);
  if (!nums.every(n => Number.isSafeInteger(n) && n > 0) || new Set(nums).size !== nums.length) {
    throw new Error('INVALID_ALLOWED_BRANCH_IDS');
  }
  return Object.freeze(nums);
}

function validCalendarDate(value) {
  return typeof value === 'string' && DATE_RE.test(value) &&
    Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
}

function scrubPublicLabel(text, fallback) {
  if (typeof text !== 'string') return fallback;
  const cleaned = text
    .replace(/\b\d{12}\b/g, '')
    .replace(/\S+@\S+\.\S+/g, '')
    .replace(/\+?\d[\d\s()-]{8,}\d/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function sanitizeDoctorPosition(position, fullname) {
  const base = scrubPublicLabel(position, 'Приём специалиста').slice(0, 80);
  if (typeof fullname === 'string' && fullname.trim()) {
    const tokens = fullname
      .toLowerCase()
      .split(/[\s.,()-]+/u)
      .filter(part => part.length >= 3);
    const lower = base.toLowerCase();
    if (tokens.some(part => lower.includes(part))) return 'Приём специалиста';
  }
  return base;
}

function branchAlias(index) {
  if (index === 0) return 'Первый филиал';
  if (index === 1) return 'Второй Филиал';
  return `Филиал #${index + 1}`;
}

function bearerDigest(code) {
  return createHash('sha256').update('Bearer ' + code).digest();
}

function matchesBearer(headerValue, expectedDigest) {
  if (typeof headerValue !== 'string' || !expectedDigest) return false;
  return timingSafeEqual(expectedDigest, createHash('sha256').update(headerValue).digest());
}

function errorStatus(error) {
  if (!(error instanceof MyDocReadError)) {
    return { status: 502, code: 'upstream_unavailable', message: 'Живой стенд MyDoc временно недоступен.' };
  }
  switch (error.code) {
    case 'scope':
      return { status: 403, code: 'forbidden_branch', message: 'Филиал не входит в разрешённый тестовый список.' };
    case 'request':
      return { status: 400, code: 'invalid_request', message: error.message };
    case 'busy':
      return { status: 429, code: 'queue_busy', message: error.message };
    case 'timeout':
      return { status: 504, code: 'upstream_timeout', message: error.message };
    case 'unavailable':
      return { status: 503, code: 'upstream_unavailable', message: error.message };
    default:
      return { status: 502, code: 'upstream_rejected', message: error.message };
  }
}

function createTtlCache({ ttlMs, now }) {
  const entries = new Map();
  const inflight = new Map();

  return {
    async read(key, loader) {
      const ts = now();
      const hit = entries.get(key);
      if (hit && hit.expiresAt > ts) {
        return { value: structuredClone(hit.value), cached: true, updatedAtUtc5: hit.updatedAtUtc5 };
      }
      if (hit) entries.delete(key);
      let pending = inflight.get(key);
      let shared = true;
      if (!pending) {
        shared = false;
        pending = Promise.resolve().then(async () => {
          const fresh = await loader();
          const storedAt = now();
          const updatedAtUtc5 = formatAlmatyClock(storedAt);
          if (entries.size >= MAX_CACHE_ENTRIES) {
            const oldestKey = entries.keys().next().value;
            if (oldestKey !== undefined) entries.delete(oldestKey);
          }
          entries.set(key, {
            value: structuredClone(fresh),
            expiresAt: storedAt + ttlMs,
            updatedAtUtc5,
          });
          return { value: fresh, updatedAtUtc5 };
        }).finally(() => {
          inflight.delete(key);
        });
        inflight.set(key, pending);
      }
      const resolved = await pending;
      return {
        value: structuredClone(resolved.value),
        cached: shared,
        updatedAtUtc5: resolved.updatedAtUtc5,
      };
    },
  };
}

export function createMyDocLiveReadServer({
  liveRead = false,
  publicTestCatalog = false,
  subscriberToken,
  allowedBranchIds,
  fetchImpl = globalThis.fetch,
  pacer = sharedMyDocPacer,
  cacheTtlMs = 60_000,
  timeoutMs = 8_000,
  clockNow = () => Date.now(),
  corsOrigin = '*',
  readback = null,
  controlledWrite = null,
} = {}) {
  if (liveRead !== true) throw new Error('LIVE_READ_MODE_REQUIRED');
  if (publicTestCatalog !== true) throw new Error('PUBLIC_TEST_CATALOG_OPT_IN_REQUIRED');
  if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 1_000 || cacheTtlMs > 300_000) {
    throw new Error('INVALID_CACHE_TTL');
  }
  if (typeof corsOrigin !== 'string' || !corsOrigin.trim()) {
    throw new Error('INVALID_CORS_ORIGIN');
  }
  const branchesAllowlist = parseAllowedBranchIds(allowedBranchIds);
  const readbackEnabled = Boolean(readback && readback.enabled === true);
  const writeEnabled = Boolean(controlledWrite && controlledWrite.enabled === true);

  if (readbackEnabled && writeEnabled && readback.accessCode === controlledWrite.accessCode) {
    throw new Error('DISTINCT_OPERATOR_CODES_REQUIRED');
  }

  const transport = createServerMyDocTransport({
    subscriberToken,
    fetchImpl,
    allowApprovedProof: readbackEnabled || writeEnabled,
  });
  const gateway = createMyDocGateway({
    enabled: true,
    allowedBranchIds: branchesAllowlist,
    fetchImpl: transport,
    pacer,
    timeoutMs,
  });
  const cache = createTtlCache({ ttlMs: cacheTtlMs, now: clockNow });

  const readbackServer = readbackEnabled
    ? createReadOnlyMyDocMobileProof({
        authorized: true,
        accessCode: readback.accessCode,
        webOrigin: readback.webOrigin,
        slot: readback.slot,
        record: readback.record,
        subscriberToken,
        fetchImpl,
        pacer,
      })
    : null;
  const readbackHash = readbackEnabled ? bearerDigest(readback.accessCode) : null;

  const writeServer = writeEnabled
    ? createAuthorizedTestMobilePilot({
        enabled: true,
        accessCode: controlledWrite.accessCode,
        webOrigin: controlledWrite.webOrigin,
        slot: controlledWrite.slot,
        authorization: controlledWrite.authorization,
        config: {
          subscriberToken,
          fetchImpl,
          allowedBranchIds: [...branchesAllowlist],
          ledgerDirectory: controlledWrite.ledgerDirectory,
          bookingPermit: controlledWrite.bookingPermit,
          pacer,
        },
      })
    : null;
  const writeHash = writeEnabled ? bearerDigest(controlledWrite.accessCode) : null;

  function applyBaseHeaders(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (corsOrigin === '*') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (req.headers.origin === corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Vary', 'Origin');
    }
  }

  function sendJson(req, res, status, payload, extraHeaders = {}) {
    applyBaseHeaders(req, res);
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.byteLength),
      ...extraHeaders,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  }

  function onlyParams(searchParams, allowedKeys) {
    for (const key of searchParams.keys()) {
      if (!allowedKeys.includes(key)) return false;
    }
    const seen = new Set();
    for (const [key] of searchParams.entries()) {
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  }

  function checkBranchParam(searchParams) {
    const raw = searchParams.get('branch_id');
    if (!raw || !POS_INT_RE.test(raw)) return { error: 400, code: 'invalid_branch_id', message: 'Укажите корректный branch_id.' };
    const branchId = Number(raw);
    if (!branchesAllowlist.includes(branchId)) {
      return { error: 403, code: 'forbidden_branch', message: 'Филиал не входит в разрешённый тестовый список.' };
    }
    return { branchId };
  }

  function checkServiceIdsParam(searchParams) {
    const raw = searchParams.get('service_ids');
    if (!raw || !CSV_IDS_RE.test(raw)) {
      return { error: 400, code: 'invalid_service_ids', message: 'Укажите корректный список service_ids.' };
    }
    const serviceIds = raw.split(',').map(Number);
    if (serviceIds.length > 20 || new Set(serviceIds).size !== serviceIds.length) {
      return { error: 400, code: 'invalid_service_ids', message: 'Список service_ids содержит дубли или слишком длинный.' };
    }
    return { serviceIds };
  }

  const settings = { headersTimeout: 5_000, requestTimeout: 25_000, maxHeaderSize: 8_192 };
  return createServer(settings, async (req, res) => {
    let parsed;
    try {
      parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      req.resume();
      return sendJson(req, res, 400, { error: 'bad_url', message: 'Некорректный URL запроса.' });
    }
    const { pathname, searchParams } = parsed;

    // Never expose raw /api/* MyDoc proxy paths.
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      req.resume();
      return sendJson(req, res, 404, { error: 'not_found', message: 'Прямой прокси MyDoc отключён.' });
    }

    // Delegate operator-gated /v1/pilot and /v1/pilot/confirm when configured.
    if (pathname === '/v1/pilot' || pathname === '/v1/pilot/confirm') {
      if (pathname === '/v1/pilot/confirm' && !writeEnabled) {
        req.resume();
        return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Запись отключена на сервере.' }, { Allow: 'GET, OPTIONS' });
      }
      if (!readbackEnabled && !writeEnabled) {
        req.resume();
        if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
          return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Разрешён только метод GET.' }, { Allow: 'GET, OPTIONS' });
        }
        return sendJson(req, res, 404, { error: 'not_found', message: 'Закрытый маршрут сверки не включён.' });
      }
      if (pathname === '/v1/pilot/confirm') {
        writeServer.emit('request', req, res);
        return;
      }
      const authHeader = req.headersDistinct?.authorization?.[0];
      if (writeEnabled && readbackEnabled) {
        const target = matchesBearer(authHeader, writeHash) ? writeServer : readbackServer;
        target.emit('request', req, res);
        return;
      }
      const single = writeEnabled ? writeServer : readbackServer;
      single.emit('request', req, res);
      return;
    }

    const knownGetRoutes = new Set([
      '/health',
      '/v1/live/branches',
      '/v1/live/services',
      '/v1/live/staff',
      '/v1/live/availability',
    ]);

    if (req.method === 'OPTIONS') {
      req.resume();
      if (!knownGetRoutes.has(pathname)) {
        return sendJson(req, res, 404, { error: 'not_found', message: 'Маршрут не найден.' });
      }
      applyBaseHeaders(req, res);
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Accept, Content-Type',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.resume();
      return sendJson(
        req,
        res,
        405,
        { error: 'method_not_allowed', message: 'Шлюз каталога поддерживает только чтение (GET).' },
        { Allow: 'GET, OPTIONS' },
      );
    }

    const headers = req.headersDistinct ?? {};
    if (headers['transfer-encoding'] || headers['content-encoding'] ||
        (headers['content-length'] && req.headers['content-length'] !== '0')) {
      req.resume();
      res.setHeader('Connection', 'close');
      return sendJson(req, res, 400, { error: 'empty_body_required', message: 'Тело запроса не допускается.' });
    }
    req.resume();

    if (!knownGetRoutes.has(pathname)) {
      return sendJson(req, res, 404, { error: 'not_found', message: 'Маршрут не найден.' });
    }

    try {
      if (pathname === '/health') {
        if ([...searchParams.keys()].length > 0) {
          return sendJson(req, res, 400, { error: 'invalid_request', message: 'Лишние параметры запроса.' });
        }
        return sendJson(req, res, 200, {
          ok: true,
          service: 'omn10pus-mydoc-live-gateway',
          mode: 'live-read',
          timezone: 'Asia/Almaty',
          utcOffset: '+05:00',
          updatedAtUtc5: formatAlmatyClock(clockNow()),
          publicTestCatalog: true,
          readbackEnabled,
          writeEnabled,
          allowedBranchIds: [...branchesAllowlist],
          cacheTtlSeconds: Math.round(cacheTtlMs / 1000),
          minRequestIntervalMs: 2000,
        });
      }

      if (pathname === '/v1/live/branches') {
        if ([...searchParams.keys()].length > 0) {
          return sendJson(req, res, 400, { error: 'invalid_request', message: 'Лишние параметры запроса.' });
        }
        const { value, cached, updatedAtUtc5 } = await cache.read('branches', async () => {
          const items = await gateway.branches();
          return items.map((item, idx) => ({
            id: item.id,
            name: scrubPublicLabel(item.name, branchAlias(idx)),
            short_name: scrubPublicLabel(item.short_name, `Филиал ${idx + 1}`),
            alias: branchAlias(idx),
          }));
        });
        return sendJson(req, res, 200, {
          source: 'mydoc-live-api',
          timezone: 'UTC+5',
          updatedAtUtc5,
          cached,
          branches: value,
        });
      }

      if (pathname === '/v1/live/services') {
        if (!onlyParams(searchParams, ['branch_id'])) {
          return sendJson(req, res, 400, { error: 'invalid_request', message: 'Разрешён только параметр branch_id.' });
        }
        const branchCheck = checkBranchParam(searchParams);
        if (branchCheck.error) {
          return sendJson(req, res, branchCheck.error, { error: branchCheck.code, message: branchCheck.message });
        }
        const { branchId } = branchCheck;
        const { value, cached, updatedAtUtc5 } = await cache.read(`services:${branchId}`, async () => {
          const result = await gateway.services({ branchId });
          return {
            categories: result.categories.map(cat => ({
              id: cat.id,
              branch_id: cat.branch_id,
              name: scrubPublicLabel(cat.name, 'Категория'),
            })),
            services: result.services.map(svc => ({
              id: svc.id,
              cat_id: svc.cat_id,
              branch_id: svc.branch_id,
              name: scrubPublicLabel(svc.name, `Услуга #${svc.id}`),
              cost: svc.cost,
              minCost: svc.minCost,
              maxCost: svc.maxCost,
              duration: svc.duration,
              durationMinutes: Math.max(1, Math.round(svc.duration / 60)),
              slots_count: svc.slots_count,
              max_window: svc.max_window,
              first_date: svc.first_date,
            })),
          };
        });
        return sendJson(req, res, 200, {
          source: 'mydoc-live-api',
          branchId,
          timezone: 'UTC+5',
          updatedAtUtc5,
          cached,
          categories: value.categories,
          services: value.services,
        });
      }

      if (pathname === '/v1/live/staff') {
        if (!onlyParams(searchParams, ['branch_id', 'service_ids'])) {
          return sendJson(req, res, 400, { error: 'invalid_request', message: 'Ожидаются параметры branch_id и service_ids.' });
        }
        const branchCheck = checkBranchParam(searchParams);
        if (branchCheck.error) {
          return sendJson(req, res, branchCheck.error, { error: branchCheck.code, message: branchCheck.message });
        }
        const svcCheck = checkServiceIdsParam(searchParams);
        if (svcCheck.error) {
          return sendJson(req, res, svcCheck.error, { error: svcCheck.code, message: svcCheck.message });
        }
        const { branchId } = branchCheck;
        const { serviceIds } = svcCheck;
        const key = `staff:${branchId}:${serviceIds.join(',')}`;
        const { value, cached, updatedAtUtc5 } = await cache.read(key, async () => {
          const items = await gateway.staff({ branchId, serviceIds });
          return items.map((item, idx) => ({
            id: item.id,
            displayName: `Специалист #${idx + 1}`,
            position: sanitizeDoctorPosition(item.position, item.fullname),
            duration: item.duration,
            durationMinutes: item.duration ? Math.max(1, Math.round(item.duration / 60)) : null,
            cost: item.cost,
          }));
        });
        return sendJson(req, res, 200, {
          source: 'mydoc-live-api',
          branchId,
          serviceIds,
          timezone: 'UTC+5',
          updatedAtUtc5,
          cached,
          staff: value,
        });
      }

      if (pathname === '/v1/live/availability') {
        if (!onlyParams(searchParams, ['branch_id', 'service_ids', 'staff_id', 'date', 'datetime', 'duration'])) {
          return sendJson(req, res, 400, { error: 'invalid_request', message: 'Недопустимые параметры запроса окон.' });
        }
        const branchCheck = checkBranchParam(searchParams);
        if (branchCheck.error) {
          return sendJson(req, res, branchCheck.error, { error: branchCheck.code, message: branchCheck.message });
        }
        const svcCheck = checkServiceIdsParam(searchParams);
        if (svcCheck.error) {
          return sendJson(req, res, svcCheck.error, { error: svcCheck.code, message: svcCheck.message });
        }
        const rawStaff = searchParams.get('staff_id');
        if (!rawStaff || !POS_INT_RE.test(rawStaff)) {
          return sendJson(req, res, 400, { error: 'invalid_staff_id', message: 'Укажите корректный staff_id.' });
        }
        const staffId = Number(rawStaff);
        const dateParam = searchParams.get('date');
        const datetimeParam = searchParams.get('datetime');
        if (dateParam !== null && datetimeParam !== null && dateParam !== datetimeParam) {
          return sendJson(req, res, 400, { error: 'conflicting_date', message: 'Параметры date и datetime не совпадают.' });
        }
        const rawDate = dateParam ?? datetimeParam ?? undefined;
        if (rawDate !== undefined && !validCalendarDate(rawDate)) {
          return sendJson(req, res, 400, { error: 'invalid_date', message: 'Дата должна быть в формате YYYY-MM-DD (UTC+5, без Z).' });
        }
        const rawDuration = searchParams.get('duration');
        let requestedDuration = null;
        if (rawDuration !== null) {
          if (!POS_INT_RE.test(rawDuration) || Number(rawDuration) > 86_400) {
            return sendJson(req, res, 400, { error: 'invalid_duration', message: 'Некорректная длительность услуги.' });
          }
          requestedDuration = Number(rawDuration);
        }
        const { branchId } = branchCheck;
        const { serviceIds } = svcCheck;
        const key = `availability:${branchId}:${staffId}:${serviceIds.join(',')}:${rawDate ?? 'first'}`;
        const { value, cached, updatedAtUtc5 } = await cache.read(key, async () =>
          gateway.availability({ branchId, staffId, serviceIds, date: rawDate }),
        );
        const minDuration = value.min_duration ?? 0;
        const requiredDuration = Math.max(minDuration, requestedDuration ?? minDuration);
        const fittingSlots = value.slots.filter(slot => slot.to - slot.from >= requiredDuration);
        return sendJson(req, res, 200, {
          source: 'mydoc-live-api',
          branchId,
          staffId,
          serviceIds: value.service_ids,
          requestedDate: rawDate ?? null,
          date: value.date,
          timezone: 'UTC+5',
          updatedAtUtc5,
          cached,
          minDurationSeconds: value.min_duration,
          requiredDurationSeconds: requiredDuration || null,
          slots: value.slots,
          fittingSlots,
          availableDates: value.available_dates,
        });
      }
    } catch (error) {
      const mapped = errorStatus(error);
      return sendJson(req, res, mapped.status, { error: mapped.code, message: mapped.message });
    }
  });
}
