// Closed operator pilot only. Does not listen, obtain secrets or select a fixture.
// The operator injects a fresh random accessCode (NOT the subscriber token), safe
// display aliases, and createMyDocPilot(...).confirmOne for the same single slot.
// Keep that pilot's persistent booking claims across restarts. No client payload
// or access code is passed to confirmOne. Do not mount on the public demo server.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { BookingProofError } from './mydoc-booking-proof.mjs';

const STATUS = '/v1/pilot';
const CONFIRM = '/v1/pilot/confirm';
const digest = value => createHash('sha256').update(value).digest();
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const alias = value => typeof value === 'string' && value === value.trim() && value.length <= 100 &&
  /\p{L}/u.test(value) && !/[\p{C}<>@\u2028\u2029]|\d{5}/u.test(value);

function requireConfig(valid) {
  if (!valid) throw new Error('INVALID_MOBILE_PILOT_CONFIGURATION');
}

function displaySlot(input) {
  const { branch, service, date, start, end } = input ?? {};
  requireConfig(alias(branch) && alias(service) && day(date) && time(start) &&
    (time(end) || end === '24:00') && start < end);
  // Copy just the five primitive display fields. Never serialize operator objects.
  return Object.freeze({ branch, service, date, start, end });
}

function validateOrigin(value) {
  if (value === undefined) return;
  requireConfig(typeof value === 'string' && !value.includes('*') && URL.canParse(value));
  const url = new URL(value);
  requireConfig(url.origin === value && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))));
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// Only known definite refusals are "blocked". Lost responses, consumed claims
// after a restart, unverifiable receipts and unclassified errors are uncertain.
const refused = new Set([
  'TEST_BOOKING_NOT_APPROVED', 'INVALID_SYNTHETIC_FIXTURE', 'SERVER_DEPENDENCY_REQUIRED',
  'APPROVED_SERVICE_NOT_AVAILABLE', 'APPROVED_STAFF_OR_DURATION_MISMATCH',
  'APPROVED_SLOT_NOT_AVAILABLE', 'MYDOC_BOOKING_REJECTED', 'PRIVATE_LEDGER_REQUIRED',
  'LEDGER_NOT_WRITABLE', 'INVALID_CLAIM_KEY',
]);

export function createMyDocMobileServer({
  enabled = false, mode, accessCode, webOrigin, slot, allowWrite = false, confirmOne, readback, readiness,
} = {}) {
  const settings = { headersTimeout: 5_000, requestTimeout: 10_000, maxHeaderSize: 8_192 };
  if (enabled !== true) return createServer(settings, (req, res) => {
    req.resume();
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
  });
  requireConfig(mode === 'fixture' || mode === 'mydoc-test' || mode === 'mydoc-readback');
  requireConfig(typeof accessCode === 'string' && /^[a-zA-Z0-9_-]{24,128}$/.test(accessCode));
  requireConfig(typeof allowWrite === 'boolean' && (!allowWrite || typeof confirmOne === 'function'));
  requireConfig(mode === 'mydoc-readback' ? !allowWrite && typeof readback === 'function' && !confirmOne : readback === undefined);
  requireConfig(readiness === undefined || (allowWrite && typeof readiness === 'function'));
  validateOrigin(webOrigin);
  const display = displaySlot(slot);
  requireConfig(!display.branch.includes(accessCode) && !display.service.includes(accessCode));
  const expected = digest('Bearer ' + accessCode);
  let status = allowWrite ? 'ready' : 'blocked';
  let checking = null;

  return createServer(settings, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Vary', 'Origin');
    const stop = (code, error) => {
      req.resume();
      json(res, code, { error });
    };
    const reply = code => json(res, code, { mode, status, slot: display });
    // Match the whole request target; no query strings, alternative slots or IDs.
    const method = req.url === STATUS ? 'GET' : req.url === CONFIRM ? 'POST' : null;
    if (!method) return stop(404, 'not_found');
    const headers = req.headersDistinct;
    if (headers.origin) {
      if (headers.origin.length !== 1 || headers.origin[0] !== webOrigin) return stop(403, 'origin');
      res.setHeader('Access-Control-Allow-Origin', webOrigin);
    }
    // Even {} and whitespace are input. Reject streaming and unknown framing.
    if (headers['transfer-encoding'] || headers['content-encoding'] ||
        (headers['content-length'] && req.headers['content-length'] !== '0')) {
      res.setHeader('Connection', 'close');
      return stop(400, 'empty_body_required');
    }
    if (req.method === 'OPTIONS') {
      const requested = req.headers['access-control-request-headers'] ?? 'authorization';
      if (!headers.origin || req.headers['access-control-request-method'] !== method ||
          !requested.split(',').every(h => /^(authorization|content-type)$/i.test(h.trim()))) {
        return stop(403, 'preflight');
      }
      res.writeHead(204, {
        'Access-Control-Allow-Methods': method,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      }).end();
      return;
    }
    if (req.method !== method) return stop(405, 'method');
    if (headers.authorization?.length !== 1 ||
        !timingSafeEqual(expected, digest(headers.authorization[0]))) {
      return stop(401, 'unauthorized');
    }
    if (status === 'ready' && readiness) {
      // Sync and fail closed: both GET and POST check the same durable gate.
      try {
        const next = readiness();
        status = next === 'ready' || next === 'blocked' ? next : 'uncertain';
      } catch { status = 'uncertain'; }
    }
    if (method === 'GET') {
      if (mode === 'mydoc-readback') {
        if (!checking) checking = Promise.resolve().then(readback)
          .then(result => result === true ? 'confirmed' : 'uncertain', () => 'uncertain')
          .finally(() => { checking = null; });
        status = await checking;
      }
      return reply(200);
    }
    if (mode === 'mydoc-readback') return reply(409);
    if (status !== 'ready') return reply(status === 'uncertain' ? 503 : 409);

    // Claim this one process-local attempt before the first await. The pilot
    // independently claims the permit on persistent storage before its write.
    status = 'blocked';
    try {
      const receipt = await confirmOne();
      status = receipt?.status === 'verified' && Number.isSafeInteger(receipt.bookingId) && receipt.bookingId > 0 &&
        receipt.date === display.date && receipt.time === display.start
        ? 'confirmed' : 'uncertain';
    } catch (error) {
      status = error instanceof BookingProofError && refused.has(error.code) ? 'blocked' : 'uncertain';
    }
    return reply(status === 'confirmed' ? 200 : status === 'uncertain' ? 503 : 409);
  });
}
