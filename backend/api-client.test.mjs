// node --test backend/api-client.test.mjs (Node >=22.13). No Expo runtime, keys or external APIs.
// Strip the same source Metro consumes, including on Node 22 releases without default .ts support.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createDemoServer } from './server.mjs';

const source = await readFile(new URL('../api.ts', import.meta.url), 'utf8');
const js = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: 'api.ts' });
const { login, visitReference, demoBookingReceipt } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));

async function loopback(t) {
  const server = createDemoServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

for (const mode of ['offline', 'loopback']) {
  test(mode + ': same visit in two roles, no duplicate booking, no draft disclosure', async t => {
    const origin = mode === 'offline' ? '' : await loopback(t);
    const fetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (input, init) => {
      assert.ok(origin && String(input).startsWith(origin + '/v1/'), 'only the synthetic loopback server is permitted');
      return fetch(input, init);
    });
    const p = (await login('patient', origin)).api;
    const d = (await login('doctor', origin)).api;
    const cp = await p.catalog();
    const cd = await d.catalog();
    assert.deepEqual(cp.clinics.map(c => [c.id, c.bonusPoints, c.balanceDueKzt]), [
      ['north', 320, 0], ['south', 0, 4500],
    ]);
    assert.deepEqual(cd.clinics.map(c => c.id), ['north']);
    assert.ok(!('bonusPoints' in cd.clinics[0]) && !('balanceDueKzt' in cd.clinics[0]));
    assert.deepEqual(cd.services.map(s => s.id), ['consult', 'followup']);
    assert.equal(cp.slots.length, 24);
    assert.equal(cd.slots.length, 12);
    assert.ok(cd.slots.every(slot => slot.clinicId === 'north'));
    const [past] = (await p.appointments()).appointments;
    assert.equal(past.status, 'published');
    assert.ok(past.note && !('patientId' in past));
    assert.equal(visitReference(past.id), 'ДЕМО-001');

    const north = cp.slots.find(s => s.clinicId === 'north' && s.available);
    const south = cp.slots.find(s => s.clinicId === 'south' && s.available);
    await assert.rejects(d.book(north.id), /роли/);
    const race = await Promise.allSettled([p.book(north.id), p.book(north.id)]);
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
    assert.match(race.find(r => r.status === 'rejected').reason.message, /занято/);
    const a = race.find(r => r.status === 'fulfilled').value.appointment;
    const b = (await p.book(south.id)).appointment;
    const where = mode === 'offline' ? 'только на этом устройстве' : 'на общем демостенде';
    assert.equal(demoBookingReceipt(p.demoMode, a),
      'Учебная запись № ' + visitReference(a.id) + ' · ' + north.label +
      '\nСохранена ' + where + '. В МИС MyDoc не отправлена.');
    assert.equal((await p.catalog()).slots.find(s => s.id === north.id).available, false);
    assert.equal((await d.appointments()).appointments.some(r => r.id === b.id), false);
    await assert.rejects(d.update(b.id, 'Демо', false), /не найден/);
    await assert.rejects(p.update(a.id, 'Демо', false), /роли/);
    const own = (await d.appointments()).appointments.find(r => r.id === a.id);
    assert.equal(own.patientId, 'demo-patient');
    assert.equal(visitReference(own.id), visitReference(a.id));
    assert.notEqual(visitReference(a.id), visitReference(b.id));

    for (const bad of ['', '  ', 'а'.repeat(2001), 'текс\x00т']) {
      await assert.rejects(d.update(a.id, bad, false), /2000/);
    }
    const draft = await d.update(a.id, '  Черновик\nдемо  ', false);
    assert.equal(draft.appointment.note, 'Черновик\nдемо');
    const reload = (await login('patient', origin)).api;
    const before = (await reload.appointments()).appointments.find(r => r.id === a.id);
    assert.equal(before.status, 'booked');
    assert.ok(!('note' in before) && !('patientId' in before));
    // Snapshots are detached from the in-process state, including after a role switch.
    before.note = 'изменено только на экране';
    cp.clinics[0].bonusPoints = 9999;
    assert.equal((await p.catalog()).clinics[0].bonusPoints, 320);
    assert.equal((await d.appointments()).appointments.find(r => r.id === a.id).note, 'Черновик\nдемо');
    const published = await d.update(a.id, 'Учебный документ', true);
    assert.equal(published.appointment.status, 'published');
    assert.deepEqual(await d.update(a.id, 'Учебный документ', true), published);
    await assert.rejects(d.update(a.id, 'Изменения', true), /нельзя/);
    const final = (await p.appointments()).appointments.find(r => r.id === a.id);
    assert.equal(final.status, 'published');
    assert.equal(final.note, 'Учебный документ');
    assert.ok(!('patientId' in final));
  });
}

test('invalid origin or role stops before any request, failed remote login never falls back', async t => {
  const spy = t.mock.method(globalThis, 'fetch', async () => { throw new Error('private-detail'); });
  for (const url of ['https://api.my-doc.kz/', 'https://MY-DOC.KZ.:443', 'https://mydoc.kz',
    'https://example.invalid/?bad=1', 'http://example.invalid', 'not-a-url']) {
    await assert.rejects(login('patient', url), /демо|адрес/);
  }
  await assert.rejects(login('other', ''), /роли/);
  assert.equal(spy.mock.callCount(), 0);
  await assert.rejects(login('patient', 'https://example.invalid'), /Нет связи/);
  assert.equal(spy.mock.callCount(), 1);
});

test('errors and timeouts never expose response details; no automatic retry of a write', async t => {
  const fakeRow = {
    id: 'demo', slotId: 'test', clinicId: 'north', clinicName: 'Север · демо', serviceName: 'Услуга',
    patientId: 'hidden', doctorName: 'Врач · демо', patientName: 'Демо', slotLabel: 'Учебный слот',
    status: 'draft', note: 'private-detail', internalTag: 'do-not-expose',
  };
  const responses = [
    () => Response.json({ role: 'patient', name: 'Демо', token: 'synthetic' }),
    () => Response.json({ appointments: [fakeRow] }),
    () => Response.json({ appointments: [{ ...fakeRow, status: 'unsupported' }] }),
    () => Response.json({ message: 'private-detail' }, { status: 401 }),
    () => Response.json({ message: 'private-detail' }, { status: 429 }),
    () => Response.json({ message: 'private-detail' }, { status: 503 }),
    () => Response.json({ appointments: {} }),
    () => new Promise(() => {}),
  ];
  const spy = t.mock.method(globalThis, 'fetch', async () => responses.shift()());
  const p = (await login('patient', 'https://example.invalid')).api;
  // Even an incorrectly exposed raw draft must not become a patient's document.
  const [safe] = (await p.appointments()).appointments;
  assert.equal(safe.status, 'booked');
  for (const privateField of ['patientId', 'internalTag', 'note']) assert.ok(!(privateField in safe));
  await assert.rejects(p.appointments(), /Неверный ответ/);
  await assert.rejects(p.catalog(), /Сессия истекла/);
  await assert.rejects(p.appointments(), /Слишком много/);
  await assert.rejects(p.book('synthetic-slot'), /перед повтором/);
  await assert.rejects(p.appointments(), /Неверный ответ/);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timeout = assert.rejects(p.book('synthetic-slot'), /перед повтором/);
  t.mock.timers.tick(10001);
  await timeout;
  assert.equal(spy.mock.callCount(), 8);
  assert.equal(spy.mock.calls.at(-1).arguments[1].signal.aborted, true);
});

test('all active offline references are distinct and shared across role screens', async () => {
  const slots = (await (await login('patient', '')).api.catalog()).slots;
  const keys = slots.map(s => visitReference('local-' + s.id));
  assert.equal(new Set(keys).size, slots.length);
  assert.equal(visitReference('a2bc34ef-1234'), 'A2BC34EF');
});


test('doctor PATCH requires the exact submitted text, without replaying ambiguous writes', async t => {
  const row = {
    id: 'visit', slotId: 'slot', clinicId: 'north', clinicName: 'Север · демо',
    doctorName: 'Врач · демо', patientName: 'Демо', slotLabel: '09:00', serviceName: 'Услуга',
  };
  const input = '  QA\nСогласовано  ';
  const writes = [];
  let reply;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    if (init.method === 'POST') return Response.json({ role: 'doctor', name: 'Демо', token: 'synthetic' });
    writes.push({ method: init.method, body: JSON.parse(init.body) });
    return Response.json({ appointment: reply });
  });
  const doctor = (await login('doctor', 'http://127.0.0.1')).api;
  for (const publish of [false, true]) {
    const status = publish ? 'published' : 'draft';
    for (const note of [undefined, 'Устаревшая заметка', input.trim()]) {
      reply = { ...row, status, note };
      const before = writes.length;
      const save = doctor.update(row.id, input, publish);
      if (note === input.trim()) assert.equal((await save).appointment.note, input.trim());
      else await assert.rejects(save, /Нет подтверждения/);
      assert.deepEqual(writes.slice(before), [{ method: 'PATCH', body: { note: input.trim(), publish } }]);
    }
  }
});

