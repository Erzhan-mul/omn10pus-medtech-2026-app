import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDemoServer } from './server.mjs';
import { createSchedule, profiles } from './schedule.mjs';

const BASE = Date.parse('2026-12-12T11:00:00Z');
const SESSION = '/v1/session';
const CATALOG = '/v1/catalog';
const VISITS = '/v1/appointments';

async function fixture(t) {
  let time = BASE;
  const server = createDemoServer({ clock: () => time, origin: 'http://demo.local:8081' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  async function request(method, path, token, body, headers = {}) {
    const response = await fetch(url + path, {
      method,
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-Data-Mode'), 'synthetic');
    const data = response.status === 204 ? undefined : await response.json();
    if (!response.ok) {
      assert.deepEqual(Object.keys(data), ['message']);
      assert.ok(data.message.length > 0);
    }
    return { status: response.status, data, headers: response.headers };
  }
  async function login(role) {
    const { data, status } = await request('POST', SESSION, null, { role });
    assert.equal(status, 200);
    assert.equal(data.role, role);
    assert.match(data.name, /демо/u);
    assert.ok(data.token.length >= 32);
    return data.token;
  }
  const catalog = async token => (await request('GET', CATALOG, token)).data;
  const list = async token => (await request('GET', VISITS, token)).data.appointments;
  const book = (token, slotId) => request('POST', VISITS, token, { slotId });
  const patch = (token, id, note, publish) => request('PATCH', VISITS + '/' + id, token, { note, publish });
  return { request, login, catalog, list, book, patch, setTime: ms => { time = ms; } };
}

test('health explicitly reports demo; CORS restricted to development origins', async t => {
  const { request } = await fixture(t);
  const health = await request('GET', '/health');
  assert.deepEqual(health.data, { ok: true, mode: 'demo' });
  for (const origin of ['http://demo.local:8081', 'http://localhost:8081']) {
    const res = await request('OPTIONS', VISITS, null, undefined, { origin });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
  }
  const other = await request('OPTIONS', VISITS, null, undefined, { origin: 'https://other.invalid' });
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
});

test('role selection accepts only fixed synthetic accounts; protected calls require a live token', async t => {
  const { request, login, setTime } = await fixture(t);
  for (const body of [{ role: 'owner' }, { role: 'doctor', patientId: 'test' }, {}, [], null]) {
    assert.equal((await request('POST', SESSION, null, body)).status, 400);
  }
  for (const path of [CATALOG, VISITS]) {
    assert.equal((await request('GET', path)).status, 401);
    assert.equal((await request('GET', path, 'invalid')).status, 401);
  }
  const p = await login('patient');
  assert.equal((await request('GET', VISITS, p)).status, 200);
  setTime(BASE + 8 * 3_600_000);
  assert.equal((await request('GET', VISITS, p)).status, 401);
});

test('two sites: shared consultation, distinct services, doctors and balances', async t => {
  const { login, catalog } = await fixture(t);
  const { clinics, services, slots } = await catalog(await login('patient'));
  assert.deepEqual(clinics.map(c => [c.id, c.bonusPoints, c.balanceDueKzt]), [['north',320,0], ['south',0,4500]]);
  assert.equal(services.length, 3);
  assert.equal(slots.length, 24);
  assert.equal(new Set(slots.map(s => s.id)).size, 24);
  assert.ok(slots.every(s => s.available && Date.parse(s.startsAt) > BASE));
  assert.equal(slots[0].startsAt, '2026-12-13T09:00:00+05:00');
  assert.equal(slots[0].label, '13 дек · 09:00');
  const forSite = id => slots.filter(s => s.clinicId === id);
  assert.deepEqual([...new Set(forSite('north').map(s => s.serviceId))], ['consult', 'followup']);
  assert.deepEqual([...new Set(forSite('south').map(s => s.serviceId))], ['consult', 'ultrasound']);
  assert.notEqual(forSite('north')[0].doctorName, forSite('south')[0].doctorName);
  const asDoctor = await catalog(await login('doctor'));
  assert.deepEqual(asDoctor.clinics.map(c => c.id), ['north']);
  assert.deepEqual(asDoctor.services.map(s => s.id), ['consult', 'followup']);
  assert.equal(asDoctor.slots.length, 12);
  assert.ok(asDoctor.slots.every(s => s.clinicId === 'north'));
  assert.ok(asDoctor.clinics.every(c => !('bonusPoints' in c) && !('balanceDueKzt' in c)));
});

test('existing card contains an explicitly fictional document from yesterday', async t => {
  const { list, login } = await fixture(t);
  const rows = await list(await login('patient'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'published');
  assert.equal(rows[0].startsAt, '2026-12-11T09:00:00+05:00');
  assert.equal(rows[0].note, 'Учебный документ. Не медицинское заключение.');
  assert.ok(!('doctorId' in rows[0]) && !('patientId' in rows[0]));
});

test('two clients: booking → private draft → publication → same patient on re-login', async t => {
  const { login, catalog, list, book, patch } = await fixture(t);
  const patient = await login('patient');
  const doctor = await login('doctor');
  const slot = (await catalog(patient)).slots[0];
  const booked = await book(patient, slot.id);
  assert.equal(booked.status, 201);
  const row = booked.data.appointment;
  assert.equal(row.status, 'booked');
  assert.equal(row.startsAt, slot.startsAt);
  assert.equal(row.clinicId, slot.clinicId);
  assert.deepEqual((await list(doctor))[0], { ...row, patientId: 'demo-patient' });
  assert.equal((await catalog(patient)).slots[0].available, false);
  const draft = await patch(doctor, row.id, 'Черновик · демо', false);
  assert.equal(draft.data.appointment.status, 'draft');
  assert.equal((await list(doctor))[0].note, 'Черновик · демо');
  assert.deepEqual((await list(patient))[0], row);
  assert.deepEqual((await list(await login('patient')))[0], row);
  const published = await patch(doctor, row.id, '  Демо-заключение.  ', true);
  assert.equal(published.status, 200);
  assert.equal(published.data.appointment.status, 'published');
  assert.equal((await list(patient))[0].note, 'Демо-заключение.');
  const { patientId, ...visible } = published.data.appointment;
  assert.equal(patientId, 'demo-patient');
  assert.deepEqual((await list(await login('patient')))[0], visible);
});

test('concurrent taps from separate sessions book a single slot only once', async t => {
  const { login, catalog, list, book } = await fixture(t);
  const tokens = await Promise.all([login('patient'), login('patient')]);
  const slot = (await catalog(tokens[0])).slots[0];
  const results = await Promise.all(Array.from({length: 12}, (_, i) => book(tokens[i % 2], slot.id)));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.equal(results.filter(r => r.status === 409).length, 11);
  assert.equal((await list(tokens[0])).filter(a => a.slotId === slot.id).length, 1);
});

test('patient cannot assign status, pass another identity or update; doctor cannot book', async t => {
  const { request, login, catalog, list, book, patch } = await fixture(t);
  const patient = await login('patient');
  const doctor = await login('doctor');
  const slotId = (await catalog(patient)).slots[0].id;
  for (const extra of [{ patientId: 'other' }, { doctorId: 'other' }, { role: 'doctor' }, { status: 'published' }]) {
    assert.equal((await request('POST', VISITS, patient, { slotId, ...extra })).status, 400);
  }
  assert.equal((await book(doctor, slotId)).status, 403);
  const row = (await book(patient, slotId)).data.appointment;
  assert.equal((await patch(patient, row.id, 'Тест', true)).status, 403);
  assert.deepEqual((await list(doctor))[0], { ...row, patientId: 'demo-patient' });
});

test('North doctor cannot list or edit a South appointment', async t => {
  const { login, catalog, list, book, patch } = await fixture(t);
  const patient = await login('patient');
  const doctor = await login('doctor');
  const slot = (await catalog(patient)).slots.find(s => s.clinicId === 'south');
  const row = (await book(patient, slot.id)).data.appointment;
  assert.equal((await list(patient))[0].id, row.id);
  assert.ok(!(await list(doctor)).some(a => a.id === row.id));
  assert.equal((await patch(doctor, row.id, 'Тест', true)).status, 404);
});

test('domain ownership is per identity, not just per role', () => {
  const model = createSchedule(() => BASE);
  const other = { ...profiles.patient, id: 'other-synthetic-patient' };
  assert.deepEqual(model.list(other), []);
  const id = model.catalog(other).slots[0].id;
  const row = model.book(other, id);
  model.update(profiles.doctor, row.id, 'Другой демопрофиль', true);
  assert.equal(model.list(other)[0].id, row.id);
  assert.ok(!model.list(profiles.patient).some(a => a.id === row.id));
});

test('publication permits exact retry only; no overwrites or reverting to draft', async t => {
  const { login, patch } = await fixture(t);
  const doctor = await login('doctor');
  assert.equal((await patch(doctor, 'history-north', 'Учебный документ. Не медицинское заключение.', true)).status, 200);
  assert.equal((await patch(doctor, 'history-north', 'Замена', true)).status, 409);
  assert.equal((await patch(doctor, 'history-north', 'Отмена', false)).status, 409);
});

test('invalid requests are rejected with localized messages; 2000-character note is accepted', async t => {
  const { request, login, book, catalog, patch } = await fixture(t);
  const patient = await login('patient');
  const doctor = await login('doctor');
  assert.equal((await book(patient, 'missing')).status, 404);
  assert.equal((await book(patient, '')).status, 400);
  assert.equal((await request('POST', VISITS, patient, '{')).status, 400);
  assert.equal((await request('POST', VISITS, patient, 'x'.repeat(13000))).status, 413);
  assert.equal((await request('POST', VISITS, patient, '{}', {'Content-Type': 'text/plain'})).status, 415);
  assert.equal((await request('GET', '/missing')).status, 404);
  const slot = (await catalog(patient)).slots[0];
  const row = (await book(patient, slot.id)).data.appointment;
  for (const text of [null, 0, true, ' ', 'x\u0000', 'л'.repeat(2001)]) {
    assert.equal((await patch(doctor, row.id, text, true)).status, 400);
  }
  assert.equal((await patch(doctor, row.id, 'Демо', 'false')).status, 400);
  assert.equal((await patch(doctor, row.id, 'я'.repeat(2000), false)).status, 200);
});

test('date rolls at midnight UTC+05, reserved overlapping slots stay occupied', () => {
  let time = Date.parse('2026-12-31T18:59:00Z');
  const model = createSchedule(() => time);
  const { patient } = profiles;
  const days = model.catalog(patient).slots;
  assert.equal(days[0].label, '1 янв · 09:00');
  model.book(patient, days[8].id);
  time += 60_000;
  const [first] = model.catalog(patient).slots;
  assert.equal(first.label, '2 янв · 09:00');
  assert.equal(first.id, days[8].id);
  assert.equal(first.available, false);
});

test('domain finance belongs to a patient AND a clinic; no default debt for a second patient', () => {
  const model = createSchedule(() => BASE);
  const other = { ...profiles.patient, id: 'second-synthetic-patient' };
  const finance = c => [c.id, c.bonusPoints, c.balanceDueKzt];
  assert.deepEqual(model.catalog(profiles.patient).clinics.map(finance), [
    ['north', 320, 0], ['south', 0, 4500],
  ]);
  const sites = model.catalog(other).clinics;
  assert.deepEqual(sites.map(c => c.id), ['north', 'south']);
  assert.ok(sites.every(c => !('bonusPoints' in c) && !('balanceDueKzt' in c)));
  const row = model.book(other, model.catalog(other).slots[0].id);
  model.update(profiles.doctor, row.id, 'Другой учебный пациент', true);
  assert.ok(!model.list(profiles.patient).some(r => r.id === row.id));
  assert.ok(model.catalog(other).clinics.every(c => !('balanceDueKzt' in c)));
});

test('domain catalog responses are detached across roles, patients and server instances', () => {
  const model = createSchedule(() => BASE);
  const ref = structuredClone(model.catalog(profiles.patient));
  const patientView = model.catalog(profiles.patient);
  const doctorView = model.catalog(profiles.doctor);
  patientView.clinics[0].bonusPoints = 999;
  patientView.clinics[1].balanceDueKzt = 123;
  patientView.clinics[0].name = 'Изменено на устройстве';
  patientView.slots[0].available = false;
  doctorView.services[0].name = 'Изменено врачом';
  assert.deepEqual(model.catalog(profiles.patient), ref);
  assert.deepEqual(createSchedule(() => BASE).catalog(profiles.patient), ref);
});

test('unsupported domain roles are never treated as a patient or doctor', () => {
  const model = createSchedule(() => BASE);
  for (const actor of [null, {}, { role: 'patient' }, { ...profiles.patient, role: 'other' },
    { ...profiles.doctor, role: 'other' }]) {
    assert.throws(() => model.list(actor), { status: 403 });
    assert.throws(() => model.catalog(actor), { status: 403 });
  }
});

test('one session: switching branches scopes services, balances, availability and history together', async t => {
  const { login, catalog, book, request } = await fixture(t);
  const patient = await login('patient');
  const doctor = await login('doctor');
  const all = await catalog(patient);
  for (const clinic of all.clinics) {
    const slot = all.slots.find(s => s.clinicId === clinic.id && s.serviceId === 'consult');
    assert.equal((await book(patient, slot.id)).status, 201);
  }
  const read = (roleToken, path, id) => request('GET', path + '?clinicId=' + id, roleToken);
  for (const id of ['north', 'south', 'north']) {
    const { data, status } = await read(patient, CATALOG, id);
    assert.equal(status, 200);
    assert.deepEqual(data.clinics, all.clinics.filter(c => c.id === id));
    assert.deepEqual(data.services.map(s => s.id), ['consult', id === 'north' ? 'followup' : 'ultrasound']);
    assert.equal(data.slots.length, 12);
    assert.ok(data.slots.every(s => s.clinicId === id));
    assert.equal(data.slots.filter(s => !s.available).length, 1);
    const rows = (await read(patient, VISITS, id)).data.appointments;
    assert.equal(rows.length, id === 'north' ? 2 : 1); // Includes yesterday's North history.
    assert.ok(rows.every(r => r.clinicId === id && !('patientId' in r)));
  }
  const own = (await read(doctor, CATALOG, 'north')).data;
  assert.deepEqual(own, await catalog(doctor));
  assert.ok(!('bonusPoints' in own.clinics[0]) && !('balanceDueKzt' in own.clinics[0]));
  for (const path of [CATALOG, VISITS]) {
    const hidden = await read(doctor, path, 'south');
    const missing = await read(doctor, path, 'missing');
    assert.equal(hidden.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(hidden.data, missing.data);
    assert.equal((await read(patient, path, 'missing')).status, 404);
  }
});

test('a malformed or ambiguous clinic filter cannot broaden a read or change a booking', async t => {
  const { login, request, catalog, list } = await fixture(t);
  const patient = await login('patient');
  for (const query of ['clinicId=', 'clinicId=north&clinicId=south', 'clinicId=north&patientId=other', 'branch_id=2']) {
    for (const path of [CATALOG, VISITS]) {
      assert.equal((await request('GET', path + '?' + query, patient)).status, 400);
    }
  }
  const slot = (await catalog(patient)).slots.find(s => s.clinicId === 'south');
  const res = await request('POST', VISITS + '?clinicId=north', patient, { slotId: slot.id });
  assert.equal(res.status, 400);
  assert.equal((await list(patient)).length, 1);
  assert.ok((await catalog(patient)).slots.find(s => s.id === slot.id).available);
});
