// All clients and listeners in this file are loopback only. No MyDoc fetch,
// patient, subscriber credential, external transport or real booking permit.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import { BookingProofError } from './mydoc-booking-proof.mjs';
import { createMyDocMobileServer } from './mydoc-mobile-server.mjs';

const code = 'mobile_operator_fixture_only_01234';
const authorization = 'Bearer ' + code;
const origin = 'http://127.0.0.1:18873';
const path = '/v1/pilot';
const submit = '/v1/pilot/confirm';
const slot = Object.freeze({
  branch: 'Учебный филиал', service: 'Пилот · консультация', date: '2032-02-29', start: '09:10', end: '09:40',
});
const receipt = { status: 'verified', date: slot.date, time: slot.start, bookingId: 811111, token: 'private' };
const config = { enabled: true, mode: 'fixture', accessCode: code, slot };
const view = (status, mode = 'fixture') => ({ mode, status, slot });

async function open(t, options) {
  const server = createMyDocMobileServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const send = (endpoint = path, options = {}) => fetch(base + endpoint, {
    ...options, headers: { authorization, ...options.headers }, redirect: 'error',
  });
  return { send, base, post: (options = {}) => send(submit, { method: 'POST', ...options }) };
}

async function expect(response, code, data) {
  assert.equal(response.status, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), data);
}

test('off unless explicitly enabled; only a configured test slot and independent access code are accepted', async t => {
  const { send, post } = await open(t);
  assert.equal((await send()).status, 404);
  assert.equal((await post()).status, 404);
  for (const diff of [
    { mode: undefined }, { mode: 'live' }, { accessCode: undefined }, { accessCode: 'short' },
    { accessCode: code + ' ' }, { accessCode: 'a'.repeat(129) },
    { slot: undefined }, { slot: [slot] }, { slot: { ...slot, date: '2031-02-29' } },
    { slot: { ...slot, start: '24:00' } }, { slot: { ...slot, end: '09:10' } },
    { slot: { ...slot, branch: 'user@example.invalid' } }, { slot: { ...slot, service: 'X\nY' } },
    { allowWrite: 'true' }, { allowWrite: true }, { allowWrite: true, confirmOne: 1 },
    { webOrigin: '*' }, { webOrigin: 'null' }, { webOrigin: 'https://*.example.invalid' },
    { webOrigin: 'http://example.invalid' }, { webOrigin: origin + '/' }, { webOrigin: origin + '?a=1' },
  ]) {
    assert.throws(() => createMyDocMobileServer({ ...config, ...diff }),
      { message: 'INVALID_MOBILE_PILOT_CONFIGURATION' });
  }
});

test('read-only status cannot write; mutable options and non-display fields never escape', async t => {
  let calls = 0;
  const input = { ...slot, patientId: 811111, token: 'private', toJSON() { return { token: 'private' }; } };
  const options = { ...config, mode: 'mydoc-test', slot: input, confirmOne: () => { calls++; } };
  const { send, post } = await open(t, options);
  options.allowWrite = true;
  input.start = '16:00';
  await expect(await send(), 200, view('blocked', 'mydoc-test'));
  await expect(await post(), 409, view('blocked', 'mydoc-test'));
  assert.equal(calls, 0);
});

test('both routes reject missing, duplicate or incorrect bearer credentials; native calls need no Origin', async t => {
  let calls = 0;
  const { base, send, post } = await open(t, { ...config, allowWrite: true, confirmOne: () => { calls++; } });
  for (const endpoint of [path, submit]) {
    const method = endpoint === path ? 'GET' : 'POST';
    for (const headers of [{}, { authorization: code }, { authorization: 'Basic ' + code },
      { authorization: authorization + 'x' }, { authorization: authorization.slice(0, -1) + 'x' }]) {
      await expect(await fetch(base + endpoint, { method, headers }), 401, { error: 'unauthorized' });
    }
    const req = request(base + endpoint, { method, headers: { Authorization: [authorization, authorization] } });
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    assert.equal(res.statusCode, 401);
  }
  assert.equal((await post({ headers: { Origin: origin } })).status, 403);
  await expect(await send(), 200, view('ready'));
  assert.equal(calls, 0);
});

test('only exact route + method + empty body can attempt confirmation', async t => {
  let calls = 0;
  const { send, post } = await open(t, { ...config, allowWrite: true, confirmOne: () => { calls++; } });
  for (const body of ['{}', ' ', '\n', '{"date":"2032-01-01","slot":3}', 'x'.repeat(32_768)]) {
    await expect(await post({ body }), 400, { error: 'empty_body_required' });
  }
  const stream = new ReadableStream({ start(ctrl) { ctrl.enqueue(new Uint8Array([1])); ctrl.close(); } });
  assert.equal((await post({ body: stream, duplex: 'half' })).status, 400);
  for (const target of [submit + '?', submit + '?id=3', submit + '/', path + '/other', '/v1/appointments']) {
    assert.equal((await send(target, { method: 'POST' })).status, 404);
  }
  assert.equal((await send(path, { method: 'POST' })).status, 405);
  assert.equal((await send(submit)).status, 405);
  assert.equal((await send(submit, { method: 'PATCH' })).status, 405);
  await expect(await send(), 200, view('ready'));
  assert.equal(calls, 0);
});

test('browser origins and preflight are exact; native requests work; preflight is not authorization', async t => {
  let calls = 0;
  const { send, post, base } = await open(t, {
    ...config, allowWrite: true, webOrigin: origin, confirmOne: () => { calls++; return receipt; },
  });
  for (const Origin of ['null', origin + '0', 'http://localhost:18873', 'https://example.invalid']) {
    const r = await post({ headers: { Origin } });
    assert.equal(r.status, 403);
    assert.equal(r.headers.has('access-control-allow-origin'), false);
  }
  const preflight = (method, headers) => fetch(base + submit, { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers,
  } });
  assert.equal((await preflight('GET', 'authorization')).status, 403);
  assert.equal((await preflight('POST', 'authorization, x-unknown')).status, 403);
  const ok = await preflight('POST', 'authorization, content-type');
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  assert.equal(ok.headers.get('access-control-allow-methods'), 'POST');
  assert.equal(ok.headers.has('access-control-allow-credentials'), false);
  assert.equal((await fetch(base + submit, { method: 'POST', headers: { Origin: origin } })).status, 401);
  await expect(await send(), 200, view('ready'));
  assert.equal(calls, 0);
  const response = await post({ headers: { Origin: origin } });
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  await expect(response, 200, view('confirmed'));
  assert.equal(calls, 1);
});

test('one server-bound proof: concurrent POST and replay do not repeat it or leak receipt data', async t => {
  let calls = 0;
  const started = Promise.withResolvers(), complete = Promise.withResolvers();
  const { post, send } = await open(t, { ...config, allowWrite: true, confirmOne: async (...args) => {
    calls++;
    started.resolve(args);
    return complete.promise;
  } });
  const first = post();
  assert.deepEqual(await started.promise, []);
  try {
    await expect(await send(), 200, view('blocked'));
    await Promise.all(Array.from({ length: 4 }, async () => expect(await post(), 409, view('blocked'))));
  } finally {
    complete.resolve(receipt);
  }
  await expect(await first, 200, view('confirmed'));
  await expect(await send(), 200, view('confirmed'));
  await expect(await post(), 409, view('confirmed'));
  assert.equal(calls, 1);
});

test('definite refusal blocks; lost, mismatched or ambiguous proof stays uncertain without retry', async t => {
  for (const [result, status] of [
    [new BookingProofError('APPROVED_SLOT_NOT_AVAILABLE'), 'blocked'],
    [new BookingProofError('MYDOC_BOOKING_REJECTED'), 'blocked'],
    [new BookingProofError('ATTEMPT_ALREADY_CLAIMED'), 'uncertain'],
    [new BookingProofError('BOOKING_OUTCOME_UNCONFIRMED'), 'uncertain'],
    [new BookingProofError('JOURNAL_READBACK_UNCONFIRMED'), 'uncertain'],
    [new Error('private'), 'uncertain'], [null, 'uncertain'], [true, 'uncertain'],
    [{ ...receipt, status: 'pending' }, 'uncertain'],
    [{ ...receipt, date: '2032-03-01' }, 'uncertain'],
    [{ ...receipt, time: '11:00' }, 'uncertain'],
  ]) {
    let calls = 0;
    const { send, post } = await open(t, { ...config, allowWrite: true, confirmOne: async () => {
      calls++;
      if (result instanceof Error) throw result;
      return result;
    } });
    const http = status === 'blocked' ? 409 : 503;
    await expect(await post(), http, view(status));
    await expect(await send(), 200, view(status));
    await expect(await post(), http, view(status));
    assert.equal(calls, 1);
  }
});
