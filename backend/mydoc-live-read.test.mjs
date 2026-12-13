// Unit & HTTP contract tests for backend/mydoc-live-read.mjs and CLI builder.
// Uses loopback servers and synthetic upstream fixtures only — zero external calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMyDocPacer } from './mydoc-gateway.mjs';
import { createMyDocLiveReadServer, formatAlmatyClock, parseAllowedBranchIds } from './mydoc-live-read.mjs';
import { buildServerFromEnv } from './mydoc-live-read-cli.mjs';

const SUB_TOKEN = 'test-subscriber-secret-token-do-not-leak';
const READBACK_CODE = 'readback_operator_code_2026_omn10pus';
const WRITE_CODE = 'write_operator_code_2026_omn10pus_ok';

function makeUpstream({ losePost = false } = {}) {
  const calls = [];
  let created = null;
  const fetchImpl = async (urlString, init = {}) => {
    const url = new URL(urlString);
    assert.equal(url.origin, 'https://api.my-doc.kz');
    assert.equal(init.headers?.Authorization, SUB_TOKEN);
    calls.push({ method: init.method ?? 'GET', path: url.pathname + url.search });

    const q = url.searchParams;
    if (url.pathname === '/api/branches') {
      const id = Number(q.get('id'));
      const map = {
        2: [{ id: 2, name: 'Медицинский центр Первый 123456789012', short_name: 'MD', director: 'Секретный Директор', bin: '123456789012' }],
        19: [{ id: 19, name: 'Филиал Второй', short_name: 'MD-2', director: 'Второй Директор', bin: '999888777666' }],
      };
      return Response.json({ IsSuccess: true, Error: null, Data: map[id] ?? [], Pagination: null });
    }
    if (url.pathname === '/api/bookingservices') {
      const branchId = Number(q.get('branch_id'));
      if (branchId === 2) {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: {
            categories: [{ id: 10, name: 'Консультации', branch_id: 2 }],
            services: [{
              id: 501, cat_id: 10, branch_id: 2, name: 'Первичный приём терапевта',
              cost: 7500, minCost: 7500, maxCost: 7500, duration: 1800,
              isonline: 1, status: 1, slots_count: 3, max_window: 7200, first_date: '2026-12-14',
            }],
          },
        });
      }
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: {
          categories: [{ id: 20, name: 'Диагностика', branch_id: 19 }],
          services: [{
            id: 601, cat_id: 20, branch_id: 19, name: 'УЗИ комплексное',
            cost: 12000, minCost: 12000, maxCost: 12000, duration: 1800,
            isonline: 1, status: 1, slots_count: 1, max_window: 3600, first_date: '2026-12-15',
          }],
        },
      });
    }
    if (url.pathname === '/api/bookingstaff') {
      const branchId = Number(q.get('branch_id'));
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: [
          {
            id: branchId === 2 ? 701 : 801,
            fullname: 'Иванов Серик Маратович',
            position: branchId === 2 ? 'Врач-терапевт' : 'Врач УЗИ Иванов',
            duration: 1800,
            cost: branchId === 2 ? 7500 : 12000,
            photo: 'https://secret.invalid/photo.jpg',
          },
        ],
      });
    }
    if (url.pathname === '/api/bookingavailability') {
      const branchId = Number(q.get('branch_id'));
      const staffId = Number(q.get('staff_id'));
      const serviceIds = q.get('service_ids').split(',').map(Number);
      const date = q.get('datetime') ?? (branchId === 2 ? '2026-12-14' : '2026-12-15');
      if (branchId === 19 && date === '2026-12-14') {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: {
            date: '2026-12-14',
            master_id: staffId,
            service_ids: serviceIds,
            min_duration: 1800,
            slots: [],
            available_dates: ['2026-12-15', '2026-12-16'],
          },
        });
      }
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: {
          date,
          master_id: staffId,
          service_ids: serviceIds,
          min_duration: 900,
          slots: [
            { from: 32400, to: 33300, from_time: '09:00', to_time: '09:15' },
            { from: 36000, to: 39600, from_time: '10:00', to_time: '11:00' },
          ],
          available_dates: [date, '2026-12-16'],
        },
      });
    }
    if (url.pathname === '/api/appointments' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      created = {
        id: 77001,
        token: 'secret-appointment-token',
        patient_id: body.cl_id,
        master_id: body.master_id,
        day: body.day,
        time_from: body.time_from,
        time_to: '10:30',
        duration: 1800,
        is_new_patient: false,
      };
      if (losePost) throw new Error('UPSTREAM_TIMEOUT_AFTER_WRITE');
      return Response.json({ IsSuccess: true, Error: null, Data: created });
    }
    if (url.pathname === '/api/journal' && init.method === 'GET') {
      const id = Number(q.get('id'));
      const dayEpoch = Date.parse(q.get('day') + 'T00:00:00+05:00') / 1000;
      if (id === 55001) {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: [{
            id: 55001,
            patient_id: 9001,
            branch_id: 2,
            master_id: 701,
            rec_status: 1,
            day: dayEpoch,
            timefrom: 32400,
            timeto: 34200,
            details: [{ service_id: 501, detail_status: 1 }],
          }],
          Pagination: { HasMore: false, TotalCount: 1 },
        });
      }
      if (created && id === created.id) {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: [{
            id: created.id,
            patient_id: created.patient_id,
            branch_id: 2,
            master_id: 701,
            rec_status: 1,
            day: dayEpoch,
            timefrom: 36000,
            timeto: 37800,
            details: [{ service_id: 501, detail_status: 1 }],
          }],
          Pagination: { HasMore: false, TotalCount: 1 },
        });
      }
      return Response.json({ IsSuccess: true, Error: null, Data: [], Pagination: { HasMore: false, TotalCount: 0 } });
    }
    return Response.json({ IsSuccess: false, Error: 'unknown', Data: null }, { status: 404 });
  };
  return { calls, fetchImpl };
}

async function listenLoopback(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('formatAlmatyClock and parseAllowedBranchIds enforce UTC+5 and strict positive branch IDs', () => {
  // 2026-12-13T15:07:00Z == 20:07 in Asia/Almaty (UTC+5)
  assert.equal(formatAlmatyClock(Date.parse('2026-12-13T15:07:00Z')), '20:07');
  assert.deepEqual(parseAllowedBranchIds('2, 19'), [2, 19]);
  for (const bad of ['', '2,2', '0,19', '-1', '2,abc', []]) {
    assert.throws(() => parseAllowedBranchIds(bad), /INVALID_ALLOWED_BRANCH_IDS/);
  }
});

test('live-read catalog: /health, branches 60s cache, anonymized staff, fitting slots and negative guards', async t => {
  let now = Date.parse('2026-12-13T15:10:00Z');
  let pacerClock = 0;
  const paceStarts = [];
  const pacer = createMyDocPacer({
    now: () => pacerClock,
    wait: async ms => { pacerClock += ms; },
  });
  const upstream = makeUpstream();
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2, 19],
    fetchImpl: (u, init) => {
      paceStarts.push(pacerClock);
      return upstream.fetchImpl(u, init);
    },
    pacer,
    cacheTtlMs: 60_000,
    clockNow: () => now,
  });
  const base = await listenLoopback(t, server);

  // 1. /health reports writeEnabled=false and UTC+5 metadata
  const healthRes = await fetch(`${base}/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.writeEnabled, false);
  assert.equal(health.readbackEnabled, false);
  assert.equal(health.publicTestCatalog, true);
  assert.equal(health.utcOffset, '+05:00');
  assert.deepEqual(health.allowedBranchIds, [2, 19]);

  // 2. /v1/live/branches strips bin/director/12-digit IIN and caches for 60s
  const b1 = await (await fetch(`${base}/v1/live/branches`)).json();
  assert.equal(b1.cached, false);
  assert.equal(b1.updatedAtUtc5, '20:10');
  assert.equal(b1.branches.length, 2);
  assert.equal(b1.branches[0].alias, 'Первый филиал');
  assert.equal(b1.branches[1].alias, 'Второй Филиал');
  const serializedBranches = JSON.stringify(b1);
  assert.ok(!serializedBranches.includes('director') && !serializedBranches.includes('Секретный'));
  assert.ok(!serializedBranches.includes('123456789012') && !serializedBranches.includes('999888777666'));

  const callsAfterFirstBranches = upstream.calls.length;
  assert.equal(callsAfterFirstBranches, 2); // id=2 and id=19 paced at 0ms and 2000ms
  assert.deepEqual(paceStarts, [0, 2000]);

  now += 30_000;
  const b2 = await (await fetch(`${base}/v1/live/branches`)).json();
  assert.equal(b2.cached, true);
  assert.equal(upstream.calls.length, 2);

  // 3. Full chain services -> staff (anonymized!) -> availability
  const svc2 = await (await fetch(`${base}/v1/live/services?branch_id=2`)).json();
  assert.equal(svc2.services.length, 1);
  assert.equal(svc2.services[0].cost, 7500);
  assert.equal(svc2.services[0].durationMinutes, 30);

  const svc19 = await (await fetch(`${base}/v1/live/services?branch_id=19`)).json();
  assert.equal(svc19.services.length, 1);
  assert.equal(svc19.services[0].id, 601);

  const staff2 = await (await fetch(`${base}/v1/live/staff?branch_id=2&service_ids=501`)).json();
  const staff19 = await (await fetch(`${base}/v1/live/staff?branch_id=19&service_ids=601`)).json();
  const rawStaffText = JSON.stringify([staff2, staff19]);
  assert.ok(!rawStaffText.includes('Иванов') && !rawStaffText.includes('Серик') && !rawStaffText.includes('Маратович'));
  assert.ok(!rawStaffText.includes('fullname') && !rawStaffText.includes('photo'));
  assert.equal(staff2.staff[0].displayName, 'Специалист #1');
  assert.equal(staff2.staff[0].position, 'Врач-терапевт');
  // Position on branch 19 contained doctor surname "Иванов" -> scrubbed to safe generic label!
  assert.equal(staff19.staff[0].position, 'Приём специалиста');

  const avail2 = await (await fetch(`${base}/v1/live/availability?branch_id=2&service_ids=501&staff_id=701&date=2026-12-14&duration=1800`)).json();
  assert.equal(avail2.slots.length, 2);
  assert.equal(avail2.fittingSlots.length, 1);
  assert.equal(avail2.fittingSlots[0].from_time, '10:00');

  // Branch 19 on 2026-12-14 has 0 slots, returns availableDates chips!
  const avail19Empty = await (await fetch(`${base}/v1/live/availability?branch_id=19&service_ids=601&staff_id=801&date=2026-12-14&duration=1800`)).json();
  assert.equal(avail19Empty.fittingSlots.length, 0);
  assert.deepEqual(avail19Empty.availableDates, ['2026-12-15', '2026-12-16']);

  // Every upstream call obeyed >= 2000ms spacing
  for (let i = 1; i < paceStarts.length; i++) {
    assert.ok(paceStarts[i] - paceStarts[i - 1] >= 2000, `Expected >=2000ms gap at index ${i}`);
  }

  // 4. Negative guards: POST -> 405, /api/appointments -> 404, branch_id=999 -> 403, Z date -> 400
  assert.equal((await fetch(`${base}/v1/live/branches`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/v1/pilot/confirm`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/api/appointments`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${base}/api/branches`)).status, 404);
  assert.equal((await fetch(`${base}/v1/live/services?branch_id=999`)).status, 403);
  assert.equal((await fetch(`${base}/v1/live/staff?branch_id=999&service_ids=501`)).status, 403);
  assert.equal((await fetch(`${base}/v1/live/availability?branch_id=999&service_ids=501&staff_id=701`)).status, 403);
  assert.equal((await fetch(`${base}/v1/live/availability?branch_id=2&service_ids=501&staff_id=701&date=2026-12-14T00:00:00Z`)).status, 400);
});

test('single-flight deduplication shares one upstream request for concurrent callers and never falls back to mock on failure', async t => {
  const pacer = { run: fn => fn() };
  let upstreamCount = 0;
  let failUpstream = false;
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2],
    pacer,
    fetchImpl: async () => {
      upstreamCount++;
      await new Promise(r => setTimeout(r, 25));
      if (failUpstream) throw new Error('NETWORK_DOWN_SECRET_DETAIL');
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: [{ id: 2, name: 'Первый филиал', short_name: 'MD' }],
      });
    },
  });
  const base = await listenLoopback(t, server);

  const [r1, r2, r3] = await Promise.all([
    fetch(`${base}/v1/live/branches`).then(r => r.json()),
    fetch(`${base}/v1/live/branches`).then(r => r.json()),
    fetch(`${base}/v1/live/branches`).then(r => r.json()),
  ]);
  assert.equal(upstreamCount, 1);
  assert.equal(r1.branches[0].id, 2);
  assert.equal(r2.branches[0].id, 2);
  assert.equal(r3.branches[0].id, 2);

  // Uncached route when upstream fails returns honest 503 error, never mock data or secret detail
  failUpstream = true;
  const errRes = await fetch(`${base}/v1/live/services?branch_id=2`);
  assert.equal(errRes.status, 503);
  const errBody = await errRes.text();
  assert.ok(!errBody.includes('NETWORK_DOWN_SECRET_DETAIL'));
  assert.ok(!errBody.includes(SUB_TOKEN));
});

test('Wave 2A optional readback and controlled 1-shot Scenario A write enforce Bearer codes, POSIX ledger, journal match and no retry on timeout', async t => {
  const ledgerDir = mkdtempSync(join(tmpdir(), 'omn10pus-live-ledger-'));
  chmodSync(ledgerDir, 0o700);
  t.after(() => rmSync(ledgerDir, { recursive: true, force: true }));

  const upstream = makeUpstream();
  const pacer = { run: fn => fn() };
  const approvedAt = Date.now();
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2, 19],
    fetchImpl: upstream.fetchImpl,
    pacer,
    readback: {
      enabled: true,
      accessCode: READBACK_CODE,
      slot: { branch: 'MD', service: 'Первичный приём терапевта', date: '2026-12-13', start: '09:00', end: '09:30' },
      record: { id: 55001, patientId: 9001, branchId: 2, staffId: 701, serviceId: 501 },
    },
    controlledWrite: {
      enabled: true,
      accessCode: WRITE_CODE,
      slot: { branch: 'MD', service: 'Первичный приём терапевта', date: '2026-12-14', start: '10:00', end: '10:30' },
      ledgerDirectory: ledgerDir,
      bookingPermit: {
        id: 'permit-wave2a-test-01',
        fixture: {
          branchId: 2,
          masterId: 701,
          serviceIds: [501],
          date: '2026-12-14',
          time: '10:00',
          countryId: 1,
          sourceId: 3,
          syntheticPatientId: 9001,
          expectedDurationSeconds: 1800,
        },
      },
      authorization: {
        freshBookingApproved: true,
        externalNotificationsCleared: true,
        scopedJournalReadApproved: true,
        permitId: 'permit-wave2a-test-01',
        approvedAt,
        expiresAt: approvedAt + 10 * 60_000,
      },
    },
  });
  const base = await listenLoopback(t, server);

  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.readbackEnabled, true);
  assert.equal(health.writeEnabled, true);

  // Unauthenticated /v1/pilot rejected with 401
  assert.equal((await fetch(`${base}/v1/pilot`)).status, 401);

  // Readback code reads verified existing appointment without patient_id or bookingId leak
  const rbRes = await fetch(`${base}/v1/pilot`, { headers: { Authorization: `Bearer ${READBACK_CODE}` } });
  assert.equal(rbRes.status, 200);
  const rbJson = await rbRes.json();
  assert.equal(rbJson.mode, 'mydoc-readback');
  assert.equal(rbJson.status, 'confirmed');
  assert.ok(!JSON.stringify(rbJson).includes('9001') && !JSON.stringify(rbJson).includes('55001'));

  // Readback code cannot call POST /v1/pilot/confirm
  assert.equal(
    (await fetch(`${base}/v1/pilot/confirm`, { method: 'POST', headers: { Authorization: `Bearer ${READBACK_CODE}` } })).status,
    401,
  );

  // Write code inspects ready slot, confirms exactly once, verifies in /api/journal, blocks 2nd attempt
  const wGet = await (await fetch(`${base}/v1/pilot`, { headers: { Authorization: `Bearer ${WRITE_CODE}` } })).json();
  assert.equal(wGet.mode, 'mydoc-test');
  assert.equal(wGet.status, 'ready');

  const wPostRes = await fetch(`${base}/v1/pilot/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WRITE_CODE}` },
  });
  assert.equal(wPostRes.status, 200);
  const wPost = await wPostRes.json();
  assert.equal(wPost.status, 'confirmed');
  const serializedPost = JSON.stringify(wPost);
  assert.ok(!serializedPost.includes('secret-appointment-token') && !serializedPost.includes('9001'));

  // Second POST attempt is blocked without calling POST /api/appointments again
  const postCountBeforeRetry = upstream.calls.filter(c => c.method === 'POST').length;
  assert.equal(postCountBeforeRetry, 1);
  const secondPost = await fetch(`${base}/v1/pilot/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WRITE_CODE}` },
  });
  assert.equal(secondPost.status, 409);
  assert.equal(upstream.calls.filter(c => c.method === 'POST').length, 1);

  // Lost receipt / timeout never retries POST and transitions to 503 uncertain
  const ledgerLost = mkdtempSync(join(tmpdir(), 'omn10pus-lost-ledger-'));
  chmodSync(ledgerLost, 0o700);
  t.after(() => rmSync(ledgerLost, { recursive: true, force: true }));
  const lostUpstream = makeUpstream({ losePost: true });
  const lostServer = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2],
    fetchImpl: lostUpstream.fetchImpl,
    pacer,
    controlledWrite: {
      enabled: true,
      accessCode: WRITE_CODE,
      slot: { branch: 'MD', service: 'Первичный приём терапевта', date: '2026-12-14', start: '10:00', end: '10:30' },
      ledgerDirectory: ledgerLost,
      bookingPermit: {
        id: 'permit-wave2a-lost-01',
        fixture: {
          branchId: 2,
          masterId: 701,
          serviceIds: [501],
          date: '2026-12-14',
          time: '10:00',
          countryId: 1,
          sourceId: 3,
          syntheticPatientId: 9001,
          expectedDurationSeconds: 1800,
        },
      },
      authorization: {
        freshBookingApproved: true,
        externalNotificationsCleared: true,
        scopedJournalReadApproved: true,
        permitId: 'permit-wave2a-lost-01',
        approvedAt,
        expiresAt: approvedAt + 10 * 60_000,
      },
    },
  });
  const lostBase = await listenLoopback(t, lostServer);
  const lostRes = await fetch(`${lostBase}/v1/pilot/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WRITE_CODE}` },
  });
  assert.equal(lostRes.status, 503);
  assert.equal((await lostRes.json()).status, 'uncertain');
  assert.equal(lostUpstream.calls.filter(c => c.method === 'POST').length, 1);
});

test('CLI builder requires explicit flags and MYDOC_ALLOW_PUBLIC_TEST_CATALOG=1', () => {
  assert.throws(() => buildServerFromEnv([], {}), /LIVE_READ_FLAG_REQUIRED/);
  assert.throws(
    () => buildServerFromEnv(['--live-read', '--public-test-catalog'], { MYDOC_SUBSCRIBER_TOKEN: SUB_TOKEN, MYDOC_ALLOWED_BRANCH_IDS: '2,19' }),
    /PUBLIC_TEST_CATALOG_OPT_IN_REQUIRED/,
  );
  const built = buildServerFromEnv(['--live-read', '--public-test-catalog'], {
    HOST: '0.0.0.0',
    PORT: '18874',
    MYDOC_SUBSCRIBER_TOKEN: SUB_TOKEN,
    MYDOC_ALLOWED_BRANCH_IDS: '2,19',
    MYDOC_ALLOW_PUBLIC_TEST_CATALOG: '1',
  });
  assert.equal(built.host, '0.0.0.0');
  assert.equal(built.port, 18874);
  assert.deepEqual(built.meta, {
    allowedBranchIds: [2, 19],
    publicTestCatalog: true,
    readbackEnabled: false,
    writeEnabled: false,
  });
});
