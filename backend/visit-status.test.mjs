import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createSchedule, profiles } from './schedule.mjs';

async function load(name) {
  const source = await readFile(new URL('../' + name, import.meta.url), 'utf8');
  const js = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: name });
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}
const { awaitingRead, visitsWithReceipts, groupVisits, timingText, publishedNote, matchesSelection, unresolvedSelections } = await load('visit-status.ts');

const now = Date.parse('2026-12-12T12:00:00+05:00');
const tomorrow = '2026-12-13T09:00:00+05:00';

test('publication and passing the scheduled time are not evidence of attendance', () => {
  const visit = { id: 'n', startsAt: tomorrow };
  for (const status of ['booked', 'draft', 'published']) {
    const row = { ...visit, status, note: 'QA-DEMO' };
    assert.deepEqual(groupVisits([row], now), { upcoming: [row], past: [], undated: [] });
    assert.equal(publishedNote(row), status === 'published' ? 'QA-DEMO' : null);
    assert.equal(groupVisits([row], Date.parse(tomorrow)).past[0], row);
  }
  for (const note of ['  ', 1, null, undefined]) {
    assert.equal(publishedNote({ ...visit, status: 'published', note }), null);
  }
  assert.match(timingText.upcoming, /запланирован/);
  assert.match(timingText.past, /не подтверждено/);
  assert.match(timingText.undated, /уточнить/);
});

test('use exact instants and clinic offsets; unknown times stay separate; do not mutate input', () => {
  const rows = Object.freeze([
    { id: 'later', startsAt: tomorrow },
    { id: 'bad', startsAt: 'invalid' },
    { id: 'missing' },
    { id: 'naive', startsAt: '2026-12-12T13:00:00' },
    { id: 'before', startsAt: '2026-12-12T06:59:59.999Z' },
    { id: 'exact', startsAt: '2026-12-12T12:00:00+05:00' },
    { id: 'sooner', startsAt: '2026-12-12T07:00:00.001Z' },
    { id: 'older', startsAt: '2026-12-12T10:00:00+05:00' },
  ]);
  const result = groupVisits(rows, now);
  assert.deepEqual(result.upcoming.map(x => x.id), ['sooner', 'later']);
  assert.deepEqual(result.past.map(x => x.id), ['exact', 'before', 'older']);
  assert.deepEqual(result.undated.map(x => x.id), ['bad', 'missing', 'naive']);
});

test('shared demo: yesterday’s seeded history stays separate from tomorrow’s published appointment', () => {
  const demo = createSchedule(() => now);
  const slot = demo.catalog(profiles.patient).slots.find(s => s.clinicId === 'north' && s.available);
  const booked = demo.book(profiles.patient, slot.id);
  const groups = () => groupVisits(demo.list(profiles.patient), now);
  demo.update(profiles.doctor, booked.id, 'QA-FUTURE', false);
  assert.equal(groups().upcoming[0].status, 'booked');
  assert.equal(publishedNote(groups().upcoming[0]), null);
  assert.equal('note' in groups().upcoming[0], false);
  demo.update(profiles.doctor, booked.id, 'QA-FUTURE', true);
  const result = groups();
  assert.deepEqual(result.upcoming.map(v => v.id), [booked.id]);
  assert.equal(publishedNote(result.upcoming[0]), 'QA-FUTURE');
  assert.deepEqual(result.past.map(v => v.id), ['history-north']);
  assert.ok(publishedNote(result.past[0]));
});

test('offline: switching roles preserves the same future card and reveals only its published note', async () => {
  const { login } = await load('api.ts');
  const p = (await login('patient', '')).api;
  const slot = (await p.catalog()).slots.find(s => s.clinicId === 'north' && s.available);
  const visit = (await p.book(slot.id)).appointment;
  const d = (await login('doctor', '')).api;
  async function read() {
    const patient = (await login('patient', '')).api;
    const { appointments } = await patient.appointments();
    return groupVisits(appointments, Date.now());
  }
  await d.update(visit.id, 'QA-OFFLINE', false);
  const draft = await read();
  assert.equal(draft.upcoming[0].id, visit.id);
  assert.equal(publishedNote(draft.upcoming[0]), null);
  assert.equal('note' in draft.upcoming[0], false);
  await d.update(visit.id, 'QA-OFFLINE', true);
  const final = await read();
  assert.equal(final.upcoming[0].id, visit.id);
  assert.equal(publishedNote(final.upcoming[0]), 'QA-OFFLINE');
  assert.deepEqual(final.past.map(v => v.id), ['history-north']);
});

test('only a matching receipt is valid; a stale or mismatched read cannot reopen an ambiguous slot', () => {
  const demo = createSchedule(() => now);
  const { clinics, slots, services } = demo.catalog(profiles.patient);
  const slot = slots[0];
  const choice = { slot, site: clinics.find(c => c.id === slot.clinicId),
    service: services.find(s => s.id === slot.serviceId) };
  const booked = demo.book(profiles.patient, slot.id);
  assert.equal(matchesSelection(booked, choice), true);
  assert.equal(matchesSelection({ ...booked, startsAt: new Date(booked.startsAt).toISOString() }, choice), true);
  assert.deepEqual(unresolvedSelections([choice], []), [choice]);
  for (const mismatch of [
    { id: ' ' }, { slotId: 'different' }, { clinicId: 'south' }, { clinicId: undefined },
    { startsAt: undefined }, { startsAt: slots[1].startsAt }, { slotLabel: slots[1].label },
    { clinicName: 'wrong' }, { doctorName: 'wrong' }, { serviceName: 'wrong' },
  ]) {
    const invalid = { ...booked, ...mismatch };
    assert.equal(matchesSelection(invalid, choice), false);
    assert.deepEqual(unresolvedSelections([choice], [invalid]), [choice]);
  }
  assert.deepEqual(unresolvedSelections([choice], [booked]), []);
});

test('a stale first read cannot drop an acknowledged booking or offer it a second time', () => {
  const demo = createSchedule(() => now);
  const { clinics, slots, services } = demo.catalog(profiles.patient);
  const slot = slots[0];
  const choice = { slot, site: clinics.find(c => c.id === slot.clinicId),
    service: services.find(s => s.id === slot.serviceId) };
  const before = demo.list(profiles.patient);
  const appointment = demo.book(profiles.patient, slot.id);
  const receipt = { choice, appointment };
  for (const stale of [before, [], [{ ...appointment, id: 'other' }], [{ ...appointment, doctorName: 'wrong' }]]) {
    const held = awaitingRead([receipt], stale);
    assert.equal(held.length, 1);
    const visible = visitsWithReceipts(stale, held).filter(v => v.slotId === slot.id);
    assert.deepEqual(visible, [appointment]);
  }
  const fresh = demo.list(profiles.patient);
  assert.deepEqual(awaitingRead([receipt], fresh), []);
  assert.deepEqual(visitsWithReceipts(fresh, []), fresh);
});
