import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createSchedule, DemoError, profiles, requireRole } from './schedule.mjs';

const MAX_BYTES = 12 * 1024;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 256;

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// An ambiguous filter must never silently become an all-clinics response.
function readScope(target, route) {
  const at = target.indexOf('?');
  if (at === -1) return undefined;
  const query = new URLSearchParams(target.slice(at + 1));
  if ((route !== 'GET /v1/catalog' && route !== 'GET /v1/appointments') ||
      query.size !== 1 || !query.get('clinicId')) {
    throw new DemoError(400, 'Проверьте параметры запроса.');
  }
  return query.get('clinicId');
}

async function readFields(req, fields) {
  const mime = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (mime !== 'application/json') throw new DemoError(415, 'Нужен запрос в формате JSON.');
  const tooLarge = () => new DemoError(413, 'Запрос слишком большой.');
  if (Number(req.headers['content-length']) > MAX_BYTES) throw tooLarge();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new DemoError(400, 'Не удалось прочитать JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).length !== fields.length || fields.some(f => !Object.hasOwn(data, f))) {
    throw new DemoError(400, 'Проверьте поля запроса.');
  }
  return data;
}

// DEMO ONLY: role selection names a fixed fictional account, not a verified person.
function createDemoSessions(clock) {
  const sessions = new Map();
  return {
    start(role) {
      if (role !== 'patient' && role !== 'doctor') throw new DemoError(400, 'Выберите роль.');
      const token = randomBytes(32).toString('base64url');
      const account = profiles[role];
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      sessions.set(token, { account, expiresAt: clock() + SESSION_TTL });
      return { token, role, name: account.name };
    },
    fromRequest(req) {
      const token = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const session = sessions.get(token);
      if (!session || clock() >= session.expiresAt) {
        sessions.delete(token);
        throw new DemoError(401, 'Выберите демо-роль заново.');
      }
      return session.account;
    },
  };
}

function setHeaders(req, res, extraOrigin) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Data-Mode', 'synthetic');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin && (origin === extraOrigin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  }
}

export function createDemoServer({ clock = Date.now, origin = process.env.DEMO_ORIGIN } = {}) {
  const schedule = createSchedule(clock);
  const sessions = createDemoSessions(clock);
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    try {
      setHeaders(req, res, origin);
      const path = req.url.split('?')[0];
      const route = req.method + ' ' + path;
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
      if (route === 'GET /health') return send(res, 200, { ok: true, mode: 'demo' });
      if (route === 'POST /v1/session') {
        const { role } = await readFields(req, ['role']);
        return send(res, 200, sessions.start(role));
      }
      if (!path.startsWith('/v1/')) throw new DemoError(404, 'Маршрут не найден.');
      const actor = sessions.fromRequest(req);
      const clinicId = readScope(req.url, route);
      if (route === 'GET /v1/catalog') return send(res, 200, schedule.catalog(actor, clinicId));
      if (route === 'GET /v1/appointments') {
        return send(res, 200, { appointments: schedule.list(actor, clinicId) });
      }
      if (route === 'POST /v1/appointments') {
        requireRole(actor, 'patient');
        const { slotId } = await readFields(req, ['slotId']);
        return send(res, 201, { appointment: schedule.book(actor, slotId) });
      }
      const match = /^PATCH \/v1\/appointments\/([a-zA-Z0-9-]+)$/.exec(route);
      if (match) {
        requireRole(actor, 'doctor');
        const { note, publish } = await readFields(req, ['note', 'publish']);
        return send(res, 200, { appointment: schedule.update(actor, match[1], note, publish) });
      }
      throw new DemoError(404, 'Маршрут не найден.');
    } catch (error) {
      req.resume();
      if (res.destroyed || res.headersSent) return;
      const known = error instanceof DemoError;
      send(res, known ? error.status : 500, {
        message: known ? error.message : 'Не удалось выполнить действие. Повторите попытку.',
      });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT: 1–65535');
  createDemoServer().listen(port, host, () => {
    console.info('MyDoc DEMO · ' + host + ':' + port + ' · Только вымышленные данные.');
  });
}
