// In-memory responses only. The transport below records requests; it cannot
// contact MyDoc. Exercise the real gateway and shared queue with virtual time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMyDocGateway, createMyDocPacer } from './mydoc-gateway.mjs';
import { readTwoBranchProof } from './mydoc-branch-proof.mjs';

const north = { branchId: 301, serviceId: 401, staffId: 501, date: '2030-08-22' };
const south = { branchId: 302, serviceId: 402, staffId: 502, date: '2030-08-23' };
const first = { onlineServices: 2, specialists: 1, fittingWindows: 1 };
const second = { onlineServices: 1, specialists: 2, fittingWindows: 2 };

function fixture(change = () => {}) {
  let now = 0;
  const calls = [];
  const pacer = createMyDocPacer({ now: () => now, wait: async ms => { now += ms; } });
  const directory = createMyDocGateway({
    enabled: true, allowedBranchIds: [north.branchId, south.branchId], pacer,
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      const path = url.pathname.slice('/api/'.length);
      const id = Number(url.searchParams.get(path === 'branches' ? 'id' : 'branch_id'));
      const site = [north, south].find(s => s.branchId === id);
      calls.push({ request: init.method + ' ' + path + url.search, now });
      assert.equal(init.body, undefined);
      assert.equal(url.origin, 'https://api.my-doc.kz');
      const service = { id: site.serviceId, cat_id: 7, branch_id: id, name: 'Консультация',
        cost: 0, minCost: 0, maxCost: 0, duration: 900, isonline: 1, status: 1,
        slots_count: 2, max_window: 1800, first_date: site.date };
      const staff = { id: site.staffId, fullname: 'Учебный врач', position: 'Демо',
        duration: site === north ? 1800 : 900, cost: 0 };
      const data = {
        branches: [{ id, name: 'Учебный филиал', short_name: 'Демо', director: 'private' }],
        bookingservices: {
          categories: [{ id: 7, name: 'Консультации', branch_id: id }],
          services: site === north ? [{ ...service, id: 499 }, service] : [service],
        },
        bookingstaff: site === north ? [staff] : [{ ...staff, id: 599 }, staff],
        bookingavailability: {
          date: site.date, date_ts: Date.parse(site.date + 'T00:00:00+05:00') / 1000,
          master_id: site.staffId, service_ids: [site.serviceId], min_duration: 900,
          slots: [
            { from: 32400, to: 34200, from_time: '09:00', to_time: '09:30' },
            { from: 36000, to: 36900, from_time: '10:00', to_time: '10:15' },
          ], available_dates: [site.date],
        },
      }[path];
      change(site, path, data);
      return Response.json({ IsSuccess: true, Error: null, Data: data });
    },
  });
  return { directory, calls };
}

test('one directory reads two full branches in order, with scoped IDs, no POST, no names or raw IDs out', async () => {
  const { directory, calls } = fixture();
  const plan = [{ ...north }, { ...south }];
  const pending = readTwoBranchProof(directory, plan);
  plan[1].staffId = north.staffId;
  assert.deepEqual(await pending, [first, second]);
  assert.deepEqual(calls.map(call => call.request), [
    'GET branches?id=301', 'GET branches?id=302',
    'GET bookingservices?branch_id=301',
    'GET bookingstaff?branch_id=301&service_ids=401',
    'GET bookingavailability?branch_id=301&staff_id=501&service_ids=401&datetime=2030-08-22',
    'GET bookingservices?branch_id=302',
    'GET bookingstaff?branch_id=302&service_ids=402',
    'GET bookingavailability?branch_id=302&staff_id=502&service_ids=402&datetime=2030-08-23',
  ]);
  assert.deepEqual(calls.map(call => call.now), [0, 2000, 4000, 6000, 8000, 10000, 12000, 14000]);
  assert.deepEqual(await readTwoBranchProof(directory, [south, north]), [second, first]);
});

test('duplicate branches, missing selections and invalid dates never start a read', async () => {
  const { directory, calls } = fixture();
  for (const plan of [[north], [north, north], new Array(2), [north, { ...south, date: '2030-02-29' }],
    [north, { ...south, patientId: 1 }], [north, { ...south, staffId: '502' }]]) {
    await assert.rejects(readTwoBranchProof(directory, plan), { code: 'request' });
  }
  assert.equal(calls.length, 0);
});

test('a missing branch stops before services; an inconsistent branch or selected clinician is rejected', async () => {
  for (const [route, mutate, code] of [
    ['branches', data => data.pop(), 'scope'],
    ['bookingservices', data => { data.services[0].branch_id = north.branchId; }, 'invalid'],
    ['bookingstaff', data => { data[0].branch_id = north.branchId; }, 'invalid'],
    ['bookingavailability', data => { data.master_id = north.staffId; }, 'invalid'],
    ['bookingavailability', data => { data.service_ids = [north.serviceId]; }, 'invalid'],
  ]) {
    const { directory, calls } = fixture((site, path, data) => {
      if (site === south && path === route) mutate(data);
    });
    await assert.rejects(readTwoBranchProof(directory, [north, south]), { code });
    if (route === 'branches') assert.equal(calls.length, 2);
  }
});

test('no cross-site fallback for unavailable services, staff or windows', async () => {
  for (const [override, expected, requestCount] of [
    [{ serviceId: north.serviceId }, { onlineServices: 1, specialists: null, fittingWindows: null }, 6],
    [{ staffId: north.staffId }, { ...second, fittingWindows: null }, 7],
    [{}, { ...second, fittingWindows: 0 }, 8],
  ]) {
    const { directory, calls } = fixture((site, route, data) => {
      if (site === south && route === 'bookingavailability') {
        data.slots = [];
        data.available_dates = [];
      }
    });
    assert.deepEqual(await readTwoBranchProof(directory, [north, { ...south, ...override }]), [first, expected]);
    assert.equal(calls.length, requestCount);
  }
});
