// Tests never contact MyDoc. The only HTTP listener/target is a synthetic 127.0.0.1 fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMyDocGateway, createMyDocPacer, MyDocReadError } from './mydoc-gateway.mjs';

const valid = { branchId: 41, staffId: 73, serviceIds: [55, 56], date: '2026-12-17' };
const branch = { id: 41, name: 'Филиал Тест', short_name: 'Тест' };
const category = { id: 22, name: 'Тест', branch_id: 41 };
const service = { id: 55, cat_id: 22, branch_id: 41, name: 'Тестовая услуга',
  cost: 6500, minCost: 5000, maxCost: 6500, duration: 900, isonline: 1, status: 1,
  slots_count: 1, max_window: 9000, first_date: valid.date };
const staff = { id: 73, fullname: 'Учебный специалист', position: 'Тест', duration: 1200, cost: 5000 };
const window = { from: 30600, to: 39600, from_time: '08:30', to_time: '11:00' };
const available = { date: valid.date, master_id: 73, service_ids: [55, 56], min_duration: 1200,
  slots: [window], available_dates: [valid.date] };
const envelope = Data => ({ IsSuccess: true, Error: null, Data, Pagination: null });
const fails = code => e => e instanceof MyDocReadError && e.code === code && !e.message.includes('private');
const immediate = { run: async fn => fn() };
const reader = (fetchImpl, options = {}) => createMyDocGateway({
  enabled: true, allowedBranchIds: [41], pacer: immediate, fetchImpl, ...options,
});

test('default disabled, strict allowlist and no arbitrary write path', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; };
  const off = createMyDocGateway({ fetchImpl, allowedBranchIds: [41] });
  assert.deepEqual(Object.keys(off), ['branches', 'services', 'staff', 'availability']);
  await assert.rejects(off.branches(), fails('disabled'));
  await assert.rejects(off.services(valid), fails('disabled'));
  assert.throws(() => createMyDocGateway({ enabled: true, fetchImpl }), fails('config'));
  assert.throws(() => createMyDocGateway({ enabled: true, allowedBranchIds: [41] }), fails('config'));
  for (const a of [[41, 41], ['41'], [-1], []]) assert.throws(() => reader(fetchImpl, { allowedBranchIds: a }), fails('config'));
  const list = [41], gateway = reader(fetchImpl, { allowedBranchIds: list });
  list[0] = 42;
  for (const branchId of [42, '41', '41&patient_id=1', 0, 1.25, NaN]) {
    await assert.rejects(gateway.services({ branchId }), fails('scope'));
  }
  for (const serviceIds of [[0], ['55'], [55, 55], [], ['55&other=3'], new Array(2)]) {
    await assert.rejects(gateway.staff({ ...valid, serviceIds }), fails('request'));
  }
  for (const date of ['2026-11-31', '2026-12-17T00:00:00Z', '']) {
    await assert.rejects(gateway.availability({ ...valid, date }), fails('request'));
  }
  assert.equal(calls, 0);
});

test('four reviewed GETs through loopback only; filters in, allowlisted fields out', async t => {
  const received = [];
  const app = createServer((req, res) => {
    received.push([req.method, req.url]);
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const data = {
      '/api/branches': [{ ...branch, id: Number(searchParams.get('id')), director: 'private', bin: 'private' }],
      '/api/bookingservices': { categories: [{ ...category, internal: 'private' }], services: [{ ...service, description: 'private' }] },
      '/api/bookingstaff': [{ ...staff, photo: 'private', notes: 'private' }],
      '/api/bookingavailability': { ...available, token: 'private', slots: [{ ...window, internal: 'private' }] },
    }[pathname];
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(envelope(data)));
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise(resolve => { app.close(resolve); app.closeAllConnections(); }));
  const gateway = reader((target, opt) => {
    const url = new URL(target);
    assert.equal(url.origin, 'https://api.my-doc.kz');
    assert.equal(opt.method, 'GET');
    assert.equal(opt.redirect, 'error');
    assert.equal(opt.cache, 'no-store');
    assert.equal(opt.credentials, 'omit');
    assert.deepEqual(opt.headers, { Accept: 'application/json' });
    assert.equal(opt.body, undefined);
    return fetch('http://127.0.0.1:' + app.address().port + url.pathname + url.search, opt);
  }, { allowedBranchIds: [41, 42] });
  assert.deepEqual(await gateway.branches(), [branch, { ...branch, id: 42 }]);
  assert.deepEqual(await gateway.services(valid), { categories: [category], services: [service] });
  assert.deepEqual(await gateway.staff(valid), [staff]);
  assert.deepEqual(await gateway.availability(valid), available);
  assert.deepEqual(await gateway.availability({ ...valid, date: undefined }), available);
  assert.deepEqual(received, [
    ['GET', '/api/branches?id=41'], ['GET', '/api/branches?id=42'],
    ['GET', '/api/bookingservices?branch_id=41'],
    ['GET', '/api/bookingstaff?branch_id=41&service_ids=55%2C56'],
    ['GET', '/api/bookingavailability?branch_id=41&staff_id=73&service_ids=55%2C56&datetime=2026-12-17'],
    ['GET', '/api/bookingavailability?branch_id=41&staff_id=73&service_ids=55%2C56'],
  ]);
});

test('no slots and no available dates are valid; mismatched identity or window fails closed', async () => {
  const read = data => reader(async () => Response.json(envelope(data)));
  const empty = { ...available, slots: [], available_dates: ['2026-12-18'] };
  assert.deepEqual(await read(empty).availability(valid), empty);
  const none = { ...empty, date: null, min_duration: null, available_dates: [] };
  assert.deepEqual(await read(none).availability(valid), none);
  for (const override of [
    { master_id: 85 }, { branch_id: 42 }, { date: '2026-12-18' }, { service_ids: [55, 55] },
    { service_ids: [55, 84] }, { slots: [{ ...window, from_time: '09:00' }] },
    { slots: [{ ...window, to: 30600, to_time: '08:30' }] }, { min_duration: 9200 },
    { available_dates: ['2026-12-32'] }, { date: null },
  ]) await assert.rejects(read({ ...available, ...override }).availability(valid), fails('invalid'));
  await assert.rejects(read([{ ...branch, id: 42 }]).branches(), fails('invalid'));
  await assert.rejects(read([branch, branch]).branches(), fails('invalid'));
  await assert.rejects(read([{ ...staff, branch_id: 42 }]).staff(valid), fails('invalid'));
  for (const override of [{ branch_id: 42 }, { cat_id: 44 }, { isonline: 0 }, { minCost: 10000 }]) {
    await assert.rejects(read({ categories: [category], services: [{ ...service, ...override }] }).services(valid), fails('invalid'));
  }
});

test('selected date and optional date_ts agree at UTC+5 midnight even without datetime', async () => {
  const read = data => reader(async () => Response.json(envelope(data)));
  const midnight = 1797447600; // 2026-12-16T19:00:00Z = 2026-12-17T00:00:00+05:00
  const auto = { ...valid, date: undefined };
  for (const query of [valid, auto]) {
    assert.deepEqual(await read({ ...available, date_ts: midnight }).availability(query), available);
    for (const date_ts of [midnight - 86400, midnight + 86400, midnight + 1, midnight + 18000,
      midnight * 1000, String(midnight), midnight + 0.5, false, null]) {
      await assert.rejects(read({ ...available, date_ts }).availability(query), fails('invalid'));
    }
  }
  // §21.1 examples contradict the field definition: in UTC+5 the Oct 27
  // sample points to Oct 29 00:00; the Dec 31 sample points to 02:00.
  for (const [date, date_ts] of [['2026-10-27', 1793214000], ['2026-12-31', 1798664400]]) {
    const sample = { ...available, date, date_ts, available_dates: [date] };
    await assert.rejects(read(sample).availability({ ...valid, date }), fails('invalid'));
  }
  const none = { ...available, slots: [], date: null, min_duration: null, available_dates: [] };
  assert.deepEqual(await read({ ...none, date_ts: null }).availability(auto), none);
  await assert.rejects(read({ ...none, date_ts: midnight }).availability(auto), fails('invalid'));
  const empty = { ...available, slots: [], available_dates: ['2026-12-18'] };
  assert.deepEqual(await read({ ...empty, date_ts: midnight }).availability(valid), empty);
  await assert.rejects(read({ ...empty, date_ts: midnight + 86400 }).availability(valid), fails('invalid'));
});

test('never forwards upstream messages; malformed envelopes, wrong media, huge bodies and redirects rejected once', async () => {
  for (const [factory, code] of [
    [() => Response.json({ IsSuccess: false, Error: 'private', Data: [] }), 'rejected'],
    [() => Response.json({ IsSuccess: 1, Data: [] }), 'rejected'],
    [() => Response.json({ ...envelope([]), Error: 'private' }), 'rejected'],
    [() => Response.json(envelope([]), { status: 401 }), 'rejected'],
    [() => Response.redirect('https://example.invalid/'), 'rejected'],
    [() => new Response('private'), 'invalid'],
    [() => new Response('private', { headers: { 'Content-Type': 'application/json' } }), 'invalid'],
    [() => Response.json(envelope('x'.repeat(524289))), 'invalid'],
    [() => { throw new Error('private'); }, 'unavailable'],
  ]) {
    let calls = 0;
    await assert.rejects(reader(async () => { calls++; return factory(); }).branches(), fails(code));
    assert.equal(calls, 1);
  }
});

test('timeouts abort both fetch and body; no retries or fallback', async () => {
  for (const stall of [() => new Promise(() => {}), () => new Response(new ReadableStream(), { headers: { 'Content-Type': 'application/json' } })]) {
    let signal, calls = 0;
    const gateway = reader((_, init) => { calls++; signal = init.signal; return stall(); }, { timeoutMs: 15 });
    await assert.rejects(gateway.branches(), fails('timeout'));
    assert.equal(calls, 1);
    assert.equal(signal.aborted, true);
  }
});

test('one global FIFO keeps a 2s start interval across readers and on failure', async () => {
  let clock = 0;
  const pacer = createMyDocPacer({ now: () => clock, wait: async ms => { clock += ms; } });
  const starts = [];
  const a = reader(async () => { starts.push(clock); throw new Error('private'); }, { pacer });
  const b = reader(async () => { starts.push(clock); clock += 2200; return Response.json(envelope([branch])); }, { pacer });
  await Promise.all([assert.rejects(a.branches(), fails('unavailable')), b.branches(), pacer.run(() => starts.push(clock))]);
  assert.deepEqual(starts, [0, 2000, 4200]);
});
