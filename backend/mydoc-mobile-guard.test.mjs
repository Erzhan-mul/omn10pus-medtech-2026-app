// Real operator factory + HTTP, with a closed synthetic transport: no live visit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthorizedTestMobilePilot, createFixtureMobilePilot } from './mydoc-mobile-runner.mjs';

const accessCode = 'private_mobile_fixture_operator_code';
const subscriberToken = 'synthetic-upstream-fixture';
const fixture = { branchId: 817001, masterId: 817002, serviceIds: [817003], date: '2038-01-09', time: '16:00',
  countryId: 817004, sourceId: 817005, syntheticPatientId: 817006, expectedDurationSeconds: 1800 };
const slot = { branch: 'Учебный филиал', service: 'Учебная проверка', date: fixture.date, start: fixture.time, end: '16:30' };
const delayless = { run: task => Promise.resolve().then(task) };

function createCase(t, { loseReceipt = false, mismatch = false, beforeAvailability } = {}) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'operator-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const payload = {
    '/api/bookingservices': {
      categories: [{ id: 1, name: 'Тест', branch_id: 817001 }],
      services: [{ id: 817003, cat_id: 1, branch_id: 817001, name: 'Тест', cost: 0, minCost: 0, maxCost: 0,
        duration: 1800, isonline: 1, status: 1, slots_count: 1, max_window: 1800, first_date: slot.date }],
    },
    '/api/bookingstaff': [{ id: 817002, fullname: 'Учебный специалист', position: 'Тест', duration: 1800, cost: 0 }],
    '/api/bookingavailability': { date: slot.date, master_id: 817002, service_ids: [817003], min_duration: 1800,
      available_dates: [slot.date], slots: [{ from: 57600, to: 59400, from_time: '16:00', to_time: '16:30' }] },
    '/api/appointments': { id: 817007, day: slot.date, time_from: '16:00', time_to: '16:30', duration: 1800,
      master_id: 817002, patient_id: 817006, is_new_patient: false, token: 'never-return-this-receipt' },
    '/api/journal': [{ id: mismatch ? 817008 : 817007, patient_id: 817006, branch_id: 817001,
      master_id: 817002, rec_status: 1, day: Date.parse(slot.date + 'T00:00:00+05:00') / 1000,
      timefrom: 57600, timeto: 59400, details: [{ service_id: 817003, detail_status: 1 }] }],
  };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), ...init });
    if (u.origin !== 'https://api.my-doc.kz' || !Object.hasOwn(payload, u.pathname)) throw Error('unexpected fixture URL');
    if (u.pathname === '/api/bookingavailability') await beforeAvailability?.();
    if (u.pathname === '/api/appointments' && loseReceipt) throw Error('lost synthetic receipt');
    return Response.json({ IsSuccess: true, Error: null, Data: payload[u.pathname] });
  };
  const options = (permitId = 'synthetic-operator-permit') => {
    const approvedAt = Date.now();
    return { enabled: true, accessCode, slot: { ...slot },
      authorization: { freshBookingApproved: true, externalNotificationsCleared: true, scopedJournalReadApproved: true,
        approvedAt, expiresAt: approvedAt + 600_000, permitId },
      config: { bookingPermit: { id: permitId, fixture: structuredClone(fixture) }, allowedBranchIds: [817001],
        subscriberToken, ledgerDirectory: dir, fetchImpl, pacer: delayless } };
  };
  return { dir, calls, options };
}

async function client(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return async (write = false) => {
    const r = await fetch(origin + '/v1/pilot' + (write ? '/confirm' : ''), {
      method: write ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + accessCode }, redirect: 'error',
    });
    const data = await r.json();
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(data).sort(), ['mode', 'slot', 'status']);
    assert.deepEqual(Object.keys(data.slot).sort(), ['branch', 'date', 'end', 'service', 'start']);
    assert.doesNotMatch(JSON.stringify(data), /81700|synthetic-upstream|private_mobile|never-return/);
    return [r.status, data.status, data.mode];
  };
}

test('protected operator: exact HTTP → catalogue → staff → window → one POST → one scoped journal row', async t => {
  const { calls, options, dir } = createCase(t);
  const config = options();
  const send = await client(t, createAuthorizedTestMobilePilot(config));
  config.config.bookingPermit.fixture.syntheticPatientId = 1;
  config.slot.start = '17:00';
  assert.deepEqual(await send(), [200, 'ready', 'mydoc-test']);
  assert.equal(calls.length, 0);
  assert.deepEqual(await send(true), [200, 'confirmed', 'mydoc-test']);
  assert.deepEqual(await send(true), [409, 'confirmed', 'mydoc-test']);
  assert.deepEqual(calls.map(c => c.method + ' ' + c.path), [
    'GET /api/bookingservices', 'GET /api/bookingstaff', 'GET /api/bookingavailability',
    'POST /api/appointments', 'GET /api/journal',
  ]);
  assert(calls.every(c => c.redirect === 'error' && c.headers.Authorization === subscriberToken));
  assert.deepEqual(JSON.parse(calls[3].body), { branch_id: 817001, master_id: 817002, service_ids: '817003',
    day: slot.date, time_from: '16:00', country_id: 817004, source: 817005, cl_id: 817006 });
  assert.deepEqual(calls[4].query, { id: '817007', patient_id: '817006', master_id: '817002',
    branch_id: '817001', day: slot.date, rec_status: '1' });
  const claims = readdirSync(dir).filter(name => /^[a-f0-9]{64}$/.test(name));
  assert.equal(claims.length, 2);
  for (const name of claims) {
    const stat = statSync(join(dir, name));
    assert.equal(stat.size, 0);
    assert.equal(stat.mode & 0o777, 0o600);
  }
});

test('two independent listeners racing one grant cause just one upstream write; even a new grant ID cannot repeat it', { timeout: 5000 }, async t => {
  const arrived = Promise.withResolvers();
  let count = 0;
  const { calls, options } = createCase(t, { beforeAvailability: async () => {
    if (++count === 2) arrived.resolve();
    await arrived.promise;
  } });
  const a = await client(t, createAuthorizedTestMobilePilot(options()));
  const b = await client(t, createAuthorizedTestMobilePilot(options()));
  const results = await Promise.all([a(true), b(true)]);
  assert.deepEqual(results.map(x => x[1]).sort(), ['confirmed', 'uncertain']);
  const before = calls.length;
  for (const id of ['synthetic-operator-permit', 'different-operator-permit']) {
    const restarted = await client(t, createAuthorizedTestMobilePilot(options(id)));
    assert.deepEqual(await restarted(), [200, 'uncertain', 'mydoc-test']);
    assert.deepEqual(await restarted(true), [503, 'uncertain', 'mydoc-test']);
  }
  assert.equal(calls.length, before);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});

test('lost receipt or wrong journal: HTTP 503 uncertain, no retry after a restart or a repeated submit', async t => {
  for (const fault of [{ loseReceipt: true }, { mismatch: true }]) {
    const { calls, options } = createCase(t, fault);
    const first = await client(t, createAuthorizedTestMobilePilot(options()));
    assert.deepEqual(await first(true), [503, 'uncertain', 'mydoc-test']);
    assert.deepEqual(await first(true), [503, 'uncertain', 'mydoc-test']);
    const n = calls.length;
    const next = await client(t, createAuthorizedTestMobilePilot(options()));
    assert.deepEqual(await next(), [200, 'uncertain', 'mydoc-test']);
    assert.deepEqual(await next(true), [503, 'uncertain', 'mydoc-test']);
    assert.equal(calls.length, n);
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  }
});

test('past, expired, unapproved or incorrectly scoped operator settings never reach the transport', t => {
  const { calls, options, dir } = createCase(t);
  for (const corrupt of [
    o => { o.config.bookingClaims = { take: async () => true }; },
    o => { o.authorization.externalNotificationsCleared = false; },
    o => { o.authorization.scopedJournalReadApproved = false; },
    o => { o.authorization.permitId = 'some-other-permit'; },
    o => { o.authorization.approvedAt = Date.now() + 60_000; },
    o => { o.authorization.expiresAt = Date.now() - 1; },
    o => { o.authorization.expiresAt = o.authorization.approvedAt + 900_001; },
    o => { o.config.bookingPermit.fixture.date = o.slot.date = '2020-01-01'; },
    o => { o.config.subscriberToken = o.accessCode; },
    o => { o.slot.service = 'Alias ' + o.config.subscriberToken; },
    o => { o.slot.service = 'Alias ' + o.accessCode; },
    o => { o.config.allowedBranchIds = [2]; },
    o => { o.config.ledgerDirectory = undefined; },
    o => { o.config.bookingPermit.fixture.expectedDurationSeconds = 1801; },
  ]) {
    const input = options();
    corrupt(input);
    assert.throws(() => createAuthorizedTestMobilePilot(input));
  }
  chmodSync(dir, 0o755);
  assert.throws(() => createAuthorizedTestMobilePilot(options()), /PRIVATE_LEDGER/);
  assert.equal(calls.length, 0);
});

test('expiry is rechecked after the app loads a slot and before dispatching a queued POST', async t => {
  const now = Date.now();
  let offset = 0;
  t.mock.method(Date, 'now', () => now + offset);
  const { calls, options } = createCase(t);
  const send = await client(t, createAuthorizedTestMobilePilot(options()));
  assert.deepEqual(await send(), [200, 'ready', 'mydoc-test']);
  offset = 600_001;
  assert.deepEqual(await send(true), [409, 'blocked', 'mydoc-test']);
  assert.equal(calls.length, 0);
  offset = 0;
  const next = options();
  let queued = 0;
  next.config.pacer = { run: task => { if (++queued === 4) offset = 600_001; return task(); } };
  const sendLate = await client(t, createAuthorizedTestMobilePilot(next));
  assert.deepEqual(await sendLate(true), [503, 'uncertain', 'mydoc-test']);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET']);
});

test('protected rehearsal always remains fixture-labelled and stays locked after restart', async t => {
  const { dir } = createCase(t);
  const make = () => client(t, createFixtureMobilePilot({ accessCode, ledgerDirectory: dir, pacer: delayless }));
  const a = await make();
  assert.deepEqual(await a(true), [200, 'confirmed', 'fixture']);
  const b = await make();
  assert.deepEqual(await b(), [200, 'uncertain', 'fixture']);
  assert.deepEqual(await b(true), [503, 'uncertain', 'fixture']);
});

test('a contradictory receipt or mixed-unit journal time is not confirmation or a definite refusal', async t => {
  for (const defect of ['contradictory', 'mixed-time']) {
    const { options, calls } = createCase(t);
    const input = options();
    const transport = input.config.fetchImpl;
    input.config.fetchImpl = async (url, init) => {
      const response = await transport(url, init);
      const data = await response.json();
      if (defect === 'contradictory' && init.method === 'POST') data.IsSuccess = false;
      if (defect === 'mixed-time' && new URL(url).pathname === '/api/journal') data.Data[0].timeto += data.Data[0].day;
      return Response.json(data);
    };
    const send = await client(t, createAuthorizedTestMobilePilot(input));
    assert.deepEqual(await send(true), [503, 'uncertain', 'mydoc-test']);
    assert.deepEqual(await send(true), [503, 'uncertain', 'mydoc-test']);
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  }
});

test('ledger losing privacy or its salt disables confirmation instead of silently opening a new attempt', async t => {
  const { options, calls, dir } = createCase(t);
  const first = await client(t, createAuthorizedTestMobilePilot(options()));
  assert.deepEqual(await first(), [200, 'ready', 'mydoc-test']);
  chmodSync(dir, 0o755);
  assert.deepEqual(await first(true), [503, 'uncertain', 'mydoc-test']);
  assert.equal(calls.length, 0);
  chmodSync(dir, 0o700);
  const again = await client(t, createAuthorizedTestMobilePilot(options()));
  assert.deepEqual(await again(true), [200, 'confirmed', 'mydoc-test']);
  unlinkSync(join(dir, '.mobile-slot-key-v1'));
  assert.throws(() => createAuthorizedTestMobilePilot(options('synthetic-new-permit')), /PRIVATE_LEDGER/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});
