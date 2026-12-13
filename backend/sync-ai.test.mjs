// Comprehensive unit tests for backend/sync-store.mjs and backend/clinical-ai.mjs.
// Strictly zero external network calls (local mocks & temp dirs only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSyncStore, MAX_VISITS } from './sync-store.mjs';
import {
  anonymizeClinicalText,
  ENGINE_HYBRID,
  ENGINE_LOCAL,
  explainProtocolForPatient,
  explainProtocolForPatientAsync,
  runSmartTriage,
  runSmartTriageAsync,
  structureDoctorNote,
  structureDoctorNoteAsync,
} from './clinical-ai.mjs';

const FIXED_NOW = Date.parse('2026-12-13T10:00:00Z'); // 15:00 UTC+5

const LIVE_SERVICES_FIXTURE = [
  { branchId: 2, branchName: 'Первый филиал (MD)', id: 101, name: 'УЗИ почек и надпочечников', cost: 8500, durationMin: 30 },
  { branchId: 2, branchName: 'Первый филиал (MD)', id: 102, name: 'Скрининг при беременности 1 триместр + допплерометрия', cost: 16000, durationMin: 40 },
  { branchId: 2, branchName: 'Первый филиал (MD)', id: 103, name: 'Приём кардиолога + ЭКГ с расшифровкой', cost: 12000, durationMin: 30 },
  { branchId: 2, branchName: 'Первый филиал (MD)', id: 104, name: 'УЗДГ сосудов шеи и головы (БЦА)', cost: 11500, durationMin: 30 },
  { branchId: 2, branchName: 'Первый филиал (MD)', id: 105, name: 'УЗИ органов брюшной полости (печень, желчный пузырь)', cost: 9500, durationMin: 30 },
  { branchId: 19, branchName: 'Второй Филиал (MD-2)', id: 201, name: 'УЗИ щитовидной железы', cost: 7500, durationMin: 20 },
  { branchId: 19, branchName: 'Второй Филиал (MD-2)', id: 202, name: 'Первичный приём педиатра', cost: 8000, durationMin: 30 },
  { branchId: 19, branchName: 'Второй Филиал (MD-2)', id: 203, name: 'Первичная консультация терапевта', cost: 7000, durationMin: 30 },
];

// =====================================================================
// Part 1: Cross-Device Sync Store & RBAC 403 Enforcement
// =====================================================================

test('sync-store: seeded state isolates balances & visits across branch 2 (MD) and branch 19 (MD-2)', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });

  const md = store.getState({ role: 'patient', branchId: 2 });
  assert.equal(md.status, 200);
  assert.equal(md.body.ok, true);
  assert.equal(md.body.mode, 'server-sync');
  assert.equal(md.body.mydocWriteEnabled, false);
  assert.equal(md.body.branchId, 2);
  assert.equal(md.body.branchName, 'Первый филиал (MD)');
  assert.equal(md.body.balanceKzt, 15000);
  assert.equal(md.body.bonusPoints, 1250);
  assert.equal(md.body.visits.length, 2);

  const upcomingMd = md.body.visits.find(v => v.appointmentStatus === 'upcoming');
  const pastMd = md.body.visits.find(v => v.appointmentStatus === 'past');
  assert.ok(upcomingMd);
  assert.equal(upcomingMd.protocol, null);
  assert.ok(pastMd);
  assert.equal(pastMd.protocol?.status, 1);

  const md2 = store.getState({ role: 'patient', branchId: 19 });
  assert.equal(md2.status, 200);
  assert.equal(md2.body.mode, 'server-sync');
  assert.equal(md2.body.mydocWriteEnabled, false);
  assert.equal(md2.body.branchId, 19);
  assert.equal(md2.body.branchName, 'Второй Филиал (MD-2)');
  assert.equal(md2.body.balanceKzt, 0);
  assert.equal(md2.body.bonusPoints, 0);
  assert.equal(md2.body.visits.length, 1);
  assert.equal(md2.body.visits[0].appointmentStatus, 'upcoming');
});

test('sync-store: patient creates visits with MD-XXXX and MD2-XXXX numbers synced to doctor-all', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });

  const createdMd = store.createVisit({
    role: 'patient',
    branchId: 2,
    serviceName: 'УЗИ почек и надпочечников',
    priceKzt: 8500,
    durationMin: 30,
    specialistLabel: 'Специалист #1',
    date: '2026-12-14',
    timeFrom: '11:00',
    timeTo: '11:30',
  });
  assert.equal(createdMd.status, 201);
  assert.equal(createdMd.body.ok, true);
  assert.equal(createdMd.body.mode, 'server-sync');
  assert.equal(createdMd.body.mydocWriteEnabled, false);
  assert.match(createdMd.body.visit.number, /^MD-\d{4}$/);
  assert.equal(createdMd.body.visit.appointmentStatus, 'upcoming');
  assert.equal(createdMd.body.visit.protocol, null);

  const createdMd2 = store.createVisit({
    role: 'patient',
    branchId: 19,
    serviceName: 'УЗИ щитовидной железы',
    priceKzt: 7500,
    durationMin: 20,
    specialistLabel: 'Специалист #2',
    date: '2026-12-15',
    timeFrom: '15:00',
  });
  assert.equal(createdMd2.status, 201);
  assert.match(createdMd2.body.visit.number, /^MD2-\d{4}$/);
  assert.equal(createdMd2.body.visit.timeTo, '15:20');

  const docMd = store.getState({ role: 'doctor-all', branchId: 2 });
  assert.ok(docMd.body.visits.some(v => v.id === createdMd.body.visit.id));
  assert.ok(!docMd.body.visits.some(v => v.id === createdMd2.body.visit.id));

  const docMd2 = store.getState({ role: 'doctor-all', branchId: 19 });
  assert.ok(docMd2.body.visits.some(v => v.id === createdMd2.body.visit.id));
});

test('sync-store: draft protocol (status=0) is strictly invisible to patient across the wire', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const visit = store.createVisit({
    role: 'patient',
    branchId: 2,
    serviceName: 'Консультация терапевта',
    priceKzt: 7000,
    durationMin: 30,
  }).body.visit;

  const savedDraft = store.saveProtocol({
    role: 'doctor-all',
    visitId: visit.id,
    templateId: 'tpl-1',
    templateTitle: 'Первичный осмотр',
    summary: 'Черновик врача — контрольное слово Маяк, не показывать пациенту.',
    nextStep: 'Уточнить анализы перед публикацией.',
    icd10: { code: 'R51', label: 'Головная боль' },
    sections: [{ title: 'Заключение', value: 'Скрытый черновик Маяк' }],
    publish: false,
  });
  assert.equal(savedDraft.status, 200);
  assert.equal(savedDraft.body.visit.protocol.status, 0);
  assert.equal(savedDraft.body.visit.appointmentStatus, 'upcoming');

  // Doctor sees the draft
  const doctorState = store.getState({ role: 'doctor-all', branchId: 2 });
  const doctorVisit = doctorState.body.visits.find(v => v.id === visit.id);
  assert.equal(doctorVisit.protocol.status, 0);
  assert.match(doctorVisit.protocol.summary, /Маяк/);

  // Patient NEVER receives draft across the wire (protocol === null, zero leak in JSON!)
  const patientState = store.getState({ role: 'patient', branchId: 2 });
  const patientVisit = patientState.body.visits.find(v => v.id === visit.id);
  assert.equal(patientVisit.protocol, null);
  assert.ok(!JSON.stringify(patientState.body).includes('Маяк'));
});

test('sync-store: publish requires explicit confirmPublish=true and preserves appointmentStatus=upcoming', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const visit = store.createVisit({
    role: 'patient',
    branchId: 2,
    serviceName: 'УЗИ почек',
    priceKzt: 8500,
    durationMin: 30,
  }).body.visit;

  // Attempt publish without confirmPublish -> 400 CONFIRM_PUBLISH_REQUIRED
  const rejected = store.saveProtocol({
    role: 'doctor-all',
    visitId: visit.id,
    summary: 'Заключение Маяк',
    publish: true,
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.ok, false);
  assert.equal(rejected.body.error, 'CONFIRM_PUBLISH_REQUIRED');
  assert.equal(rejected.body.mydocWriteEnabled, false);

  // Patient still sees protocol: null
  const beforePublish = store.getState({ role: 'patient', branchId: 2 });
  assert.equal(beforePublish.body.visits.find(v => v.id === visit.id).protocol, null);

  // Explicit confirmPublish: true -> 200 published AND appointmentStatus remains "upcoming"!
  const published = store.saveProtocol({
    role: 'doctor-all',
    visitId: visit.id,
    templateId: 'tpl-renal',
    templateTitle: 'УЗИ почек',
    summary: 'Контрольное слово Маяк. Конкрементов не выявлено.',
    nextStep: 'Повторное УЗИ через 6 месяцев.',
    icd10: { code: 'Z00.0', label: 'Общий медицинский осмотр' },
    sections: [{ title: 'Заключение', value: 'Маяк — норма.' }],
    publish: true,
    confirmPublish: true,
  });
  assert.equal(published.status, 200);
  assert.equal(published.body.visit.protocol.status, 1);
  assert.equal(published.body.visit.appointmentStatus, 'upcoming');

  // Patient immediately sees published protocol while visit stays upcoming
  const afterPublish = store.getState({ role: 'patient', branchId: 2 });
  const patientVisit = afterPublish.body.visits.find(v => v.id === visit.id);
  assert.equal(patientVisit.appointmentStatus, 'upcoming');
  assert.equal(patientVisit.protocol.status, 1);
  assert.match(patientVisit.protocol.summary, /Маяк/);
});

test('sync-store: patient cannot edit or publish protocols (403 ROLE_FORBIDDEN)', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const visitId = store.getState({ role: 'patient', branchId: 2 }).body.visits[0].id;

  const res = store.saveProtocol({
    role: 'patient',
    visitId,
    summary: 'Попытка подделки протокола пациентом',
    publish: true,
    confirmPublish: true,
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, 'ROLE_FORBIDDEN');
  assert.equal(res.body.mydocWriteEnabled, false);
});

test('sync-store: doctor-md-only receives genuine 403 BRANCH_ACCESS_DENIED on branch 19 across all actions', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const expectedProof = 'Сервер заблокировал доступ врача филиала MD к данным филиала MD-2 (HTTP 403).';

  // 1. getState on branch 19 -> 403
  const readRes = store.getState({ role: 'doctor-md-only', branchId: 19 });
  assert.equal(readRes.status, 403);
  assert.equal(readRes.body.ok, false);
  assert.equal(readRes.body.error, 'BRANCH_ACCESS_DENIED');
  assert.equal(readRes.body.role, 'doctor-md-only');
  assert.equal(readRes.body.requestedBranchId, 19);
  assert.deepEqual(readRes.body.allowedBranchIds, [2]);
  assert.equal(readRes.body.proof, expectedProof);
  assert.equal(readRes.body.mydocWriteEnabled, false);

  // 2. createVisit on branch 19 -> 403
  const createRes = store.createVisit({
    role: 'doctor-md-only',
    branchId: 19,
    serviceName: 'Попытка записи в MD-2',
  });
  assert.equal(createRes.status, 403);
  assert.equal(createRes.body.error, 'BRANCH_ACCESS_DENIED');
  assert.equal(createRes.body.proof, expectedProof);

  // 3. saveProtocol targeting a visit in branch 19 -> 403
  const md2VisitId = store.getState({ role: 'doctor-all', branchId: 19 }).body.visits[0].id;
  const writeRes = store.saveProtocol({
    role: 'doctor-md-only',
    visitId: md2VisitId,
    summary: 'Несанкционированное редактирование MD-2',
    publish: false,
  });
  assert.equal(writeRes.status, 403);
  assert.equal(writeRes.body.error, 'BRANCH_ACCESS_DENIED');
  assert.equal(writeRes.body.requestedBranchId, 19);
  assert.deepEqual(writeRes.body.allowedBranchIds, [2]);
  assert.equal(writeRes.body.proof, expectedProof);

  // 4. auditAccess on branch 19 -> 403
  const auditRes = store.auditAccess({ role: 'doctor-md-only', branchId: 19 });
  assert.equal(auditRes.status, 403);
  assert.equal(auditRes.body.error, 'BRANCH_ACCESS_DENIED');
  assert.equal(auditRes.body.proof, expectedProof);

  // 5. Same doctor-md-only CAN read, audit, and edit protocols in branch 2!
  const allowedRead = store.getState({ role: 'doctor-md-only', branchId: 2 });
  assert.equal(allowedRead.status, 200);
  const allowedAudit = store.auditAccess({ role: 'doctor-md-only', branchId: 2 });
  assert.equal(allowedAudit.status, 200);
  assert.equal(allowedAudit.body.ok, true);
  assert.deepEqual(allowedAudit.body.allowedBranchIds, [2]);

  const mdVisitId = allowedRead.body.visits.find(v => v.appointmentStatus === 'upcoming').id;
  const allowedWrite = store.saveProtocol({
    role: 'doctor-md-only',
    visitId: mdVisitId,
    summary: 'Легитимный черновик врача филиала MD',
    publish: false,
  });
  assert.equal(allowedWrite.status, 200);
  assert.equal(allowedWrite.body.visit.protocol.status, 0);
});

test('sync-store: unknown roles and foreign branch 999 fail closed cleanly', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });

  const badRole = store.getState({ role: 'superadmin', branchId: 2 });
  assert.equal(badRole.status, 403);
  assert.equal(badRole.body.error, 'ROLE_FORBIDDEN');

  const foreignBranch = store.auditAccess({ role: 'doctor-all', branchId: 999 });
  assert.equal(foreignBranch.status, 403);
  assert.equal(foreignBranch.body.error, 'BRANCH_ACCESS_DENIED');

  const missingVisit = store.saveProtocol({
    role: 'doctor-all',
    visitId: 'does-not-exist',
    summary: 'Тест',
    publish: false,
  });
  assert.equal(missingVisit.status, 404);
  assert.equal(missingVisit.body.error, 'VISIT_NOT_FOUND');

  const emptyProto = store.saveProtocol({
    role: 'doctor-all',
    visitId: 'seed-md-upcoming-1',
    summary: '   ',
    sections: [],
    publish: false,
  });
  assert.equal(emptyProto.status, 400);
  assert.equal(emptyProto.body.error, 'EMPTY_PROTOCOL');
});

test('sync-store: atomic file persistence survives restart without leftover temp files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omn10pus-sync-test-'));
  const statePath = join(dir, 'sync-state.json');
  try {
    let clock = FIXED_NOW;
    const storeA = createSyncStore({ statePath, now: () => clock });
    clock += 1000;
    const created = storeA.createVisit({
      role: 'patient',
      branchId: 2,
      serviceName: 'УЗДГ сосудов шеи (БЦА)',
      priceKzt: 11500,
      durationMin: 30,
    }).body.visit;

    clock += 1000;
    storeA.saveProtocol({
      role: 'doctor-all',
      visitId: created.id,
      summary: 'Персистентный протокол Маяк',
      nextStep: 'Контроль через 10 дней',
      publish: true,
      confirmPublish: true,
    });

    // Verify no leftover .tmp files in directory
    const files = readdirSync(dir);
    assert.deepEqual(files, ['sync-state.json']);

    // Reload from disk in a brand-new store instance
    const storeB = createSyncStore({ statePath, now: () => clock + 5000 });
    const reloaded = storeB.getState({ role: 'patient', branchId: 2 });
    assert.equal(reloaded.status, 200);
    const found = reloaded.body.visits.find(v => v.id === created.id);
    assert.ok(found);
    assert.equal(found.number, created.number);
    assert.equal(found.protocol.status, 1);
    assert.match(found.protocol.summary, /Маяк/);
    assert.equal(found.appointmentStatus, 'upcoming');

    // Verify next visit number continues monotonically without collision
    const nextVisit = storeB.createVisit({
      role: 'patient',
      branchId: 2,
      serviceName: 'Повторный приём',
    }).body.visit;
    assert.notEqual(nextVisit.number, created.number);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sync-store: caps total stored visits at 80 by evicting oldest non-seed visits', () => {
  let clock = FIXED_NOW;
  const store = createSyncStore({ now: () => (clock += 1000) });
  const numbers = new Set();

  for (let i = 0; i < 95; i++) {
    const branchId = i % 2 === 0 ? 2 : 19;
    const res = store.createVisit({
      role: 'patient',
      branchId,
      serviceName: `Тестовая услуга #${i + 1}`,
      priceKzt: 5000,
      durationMin: 15,
    });
    assert.equal(res.status, 201);
    numbers.add(res.body.visit.number);
  }

  assert.equal(numbers.size, 95); // Every generated visit number is strictly unique
  const mdCount = store.getState({ role: 'doctor-all', branchId: 2 }).body.visits.length;
  const md2Count = store.getState({ role: 'doctor-all', branchId: 19 }).body.visits.length;
  assert.equal(mdCount + md2Count, MAX_VISITS);

  // Seed visits are preserved during non-seed eviction
  const mdVisits = store.getState({ role: 'doctor-all', branchId: 2 }).body.visits;
  const md2Visits = store.getState({ role: 'doctor-all', branchId: 19 }).body.visits;
  assert.ok(mdVisits.some(v => v.id === 'seed-md-upcoming-1'));
  assert.ok(mdVisits.some(v => v.id === 'seed-md-past-1'));
  assert.ok(md2Visits.some(v => v.id === 'seed-md2-upcoming-1'));
});

test('sync-store: returned DTOs are detached clones and cannot mutate internal state', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const state1 = store.getState({ role: 'doctor-all', branchId: 2 });
  state1.body.visits[0].serviceName = 'ВЗЛОМ';
  const state2 = store.getState({ role: 'doctor-all', branchId: 2 });
  assert.notEqual(state2.body.visits[0].serviceName, 'ВЗЛОМ');
});

// =====================================================================
// Part 2: Zero-Fail Clinical AI & PII Anonymization Engine
// =====================================================================

test('clinical-ai: anonymizeClinicalText strips IIN/BIN, KZ/RU phones, emails, and 3-word Cyrillic FIO while preserving «Маяк»', () => {
  const raw =
    'Пациент Иванов Серик Маратович (ИИН 880514300123), тел. +7 (701) 555-44-33, запасной 87771234567, ' +
    'email patient@example.kz. Осмотрел врач Қасымов Ерлан Болатұлы (БИН 123456789012). ' +
    'АД 120/80, температура 36.6, контрольное слово Маяк.';
  const res = anonymizeClinicalText(raw);

  assert.equal(res.strippedCount, 7);
  assert.equal(res.details.fio, 2);
  assert.equal(res.details.iinBin, 2);
  assert.equal(res.details.phones, 2);
  assert.equal(res.details.emails, 1);
  assert.deepEqual(res.badges.slice(0, 3), ['0 ФИО', '0 ИИН/БИН', '0 телефонов']);

  assert.ok(!res.cleanText.includes('Иванов'));
  assert.ok(!res.cleanText.includes('Қасымов'));
  assert.ok(!res.cleanText.includes('880514300123'));
  assert.ok(!res.cleanText.includes('123456789012'));
  assert.ok(!res.cleanText.includes('701'));
  assert.ok(!res.cleanText.includes('87771234567'));
  assert.ok(!res.cleanText.includes('patient@example.kz'));

  // Preserves clinical numbers & jury word
  assert.ok(res.cleanText.includes('120/80'));
  assert.ok(res.cleanText.includes('36.6'));
  assert.ok(res.cleanText.includes('Маяк'));
  assert.ok(res.cleanText.includes('Пациент [ФИО скрыто]'));
});

test('clinical-ai: runSmartTriage matches renal symptoms (RU & KZ) to real live УЗИ почек service', () => {
  const ru = runSmartTriage({
    query: 'Тянет поясницу справа и дискомфорт при мочеиспускании, хочу проверить почки',
    services: LIVE_SERVICES_FIXTURE,
  });
  assert.equal(ru.ok, true);
  assert.equal(ru.engine, ENGINE_LOCAL);
  assert.equal(ru.urgency, 'routine');
  assert.equal(ru.anonymization.applied, true);
  assert.ok(ru.disclaimer.length > 20);
  assert.ok(ru.recommendations.length >= 1 && ru.recommendations.length <= 3);
  assert.equal(ru.recommendations[0].id, 101);
  assert.equal(ru.recommendations[0].branchId, 2);
  assert.equal(ru.recommendations[0].cost, 8500);

  const kz = runSmartTriage({
    query: 'Бүйрек және бел ауырады',
    services: LIVE_SERVICES_FIXTURE,
  });
  assert.equal(kz.recommendations[0].id, 101);
});

test('clinical-ai: runSmartTriage accurately routes obstetrics, cardiology, vascular, abdominal, thyroid, and pediatrics', () => {
  const cases = [
    ['Беременность 12 недель, нужен скрининг плода', 102],
    ['Скачет давление и перебои в сердце, нужна ЭКГ у кардиолога', 103],
    ['Кружится голова и болит шея, проверить сонные сосуды БЦА', 104],
    ['Тяжесть в животе после еды, проверить печень и желчный пузырь', 105],
    ['Ком в горле, хочу проверить щитовидную железу', 201],
    ['У ребёнка поднялась температура, нужен педиатр', 202],
  ];

  for (const [query, expectedServiceId] of cases) {
    const res = runSmartTriage({ query, services: LIVE_SERVICES_FIXTURE });
    assert.equal(res.ok, true);
    assert.ok(res.recommendations.length >= 1, `Expected recommendation for: ${query}`);
    assert.equal(res.recommendations[0].id, expectedServiceId, `Expected service ${expectedServiceId} for "${query}", got ${res.recommendations[0].id} (${res.recommendations[0].name})`);
  }
});

test('clinical-ai: runSmartTriage detects red-flag urgent symptoms and warns to call 103', () => {
  for (const urgentQuery of [
    'Сильная боль в груди и не хватает воздуха',
    'Внезапная потеря сознания и обморок',
    'Сильное кровотечение не останавливается',
  ]) {
    const res = runSmartTriage({ query: urgentQuery, services: LIVE_SERVICES_FIXTURE });
    assert.equal(res.ok, true);
    assert.equal(res.urgency, 'urgent');
    assert.match(res.urgentWarning, /103/);
    assert.match(res.summary, /103/);
  }
});

test('clinical-ai: runSmartTriage gracefully falls back on broad queries and empty service list', () => {
  const broad = runSmartTriage({
    query: 'Общая усталость уже неделю, не знаю с чего начать',
    services: LIVE_SERVICES_FIXTURE,
  });
  assert.equal(broad.ok, true);
  assert.ok(broad.recommendations.length >= 1 && broad.recommendations.length <= 3);
  const validIds = new Set(LIVE_SERVICES_FIXTURE.map(s => s.id));
  for (const rec of broad.recommendations) {
    assert.ok(validIds.has(rec.id));
  }

  const empty = runSmartTriage({ query: 'Болит голова', services: [] });
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.recommendations, []);
});

test('clinical-ai: explainProtocolForPatient scrubs ALL PII before processing and builds checklist + red flags', () => {
  const res = explainProtocolForPatient({
    title: 'УЗИ почек — Иванов Серик Маратович',
    summary: 'Пациент Ахметова Айгуль Нурлановна, ИИН 900101400123, тел +7 (705) 321-00-99, test@clinic.kz. Выявлен микролит 3 мм в правой почке, паренхима и ЧЛС без расширения.',
    nextStep: 'Питьевой режим 2 л/сут; контроль анализа мочи через 7 дней; повторное УЗИ почек через 3 месяца.',
    sections: [
      { title: 'Заключение', value: 'Микролит правой почки, без признаков острой обструкции.' },
    ],
  });

  assert.equal(res.ok, true);
  assert.equal(res.engine, ENGINE_LOCAL);
  assert.equal(res.piiScrubbed, true);
  assert.equal(res.anonymization.applied, true);
  assert.ok(res.strippedCount >= 5);
  assert.deepEqual(res.piiBadges.slice(0, 3), ['0 ФИО', '0 ИИН/БИН', '0 телефонов']);

  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('Иванов'));
  assert.ok(!serialized.includes('Ахметова'));
  assert.ok(!serialized.includes('900101400123'));
  assert.ok(!serialized.includes('321-00-99'));
  assert.ok(!serialized.includes('test@clinic.kz'));

  assert.ok(res.glossary.some(g => /микролит|конкремент/i.test(g.term)));
  assert.ok(res.glossary.some(g => /паренхим/i.test(g.term)));
  assert.ok(res.checklist.length >= 3);
  assert.ok(res.checklist.every(item => item.id && item.text && item.tag));
  assert.ok(res.redFlags.length >= 2);
  assert.match(res.redFlags.join(' '), /103/);
  assert.ok(res.disclaimer.length > 20);
});

test('clinical-ai: explainProtocolForPatient handles live MyDoc nested fields[] and HTML markup cleanly', () => {
  const res = explainProtocolForPatient({
    title: 'Протокол ультразвукового скринингового исследования при беременности',
    sections: [
      {
        title: 'Фетометрия',
        fields: [
          { label: 'ЧСС плода', value: '<table><tr><td>148 уд/мин</td></tr></table>' },
          { label: 'Локализация хориона', value: 'По передней стенке<br>без особенностей' },
        ],
      },
      {
        title: 'Рекомендации',
        fields: [
          { label: 'План', value: 'Плановый повторный осмотр акушера-гинеколога через 14 дней' },
        ],
      },
    ],
  });

  assert.equal(res.ok, true);
  assert.ok(!res.plainSummary.includes('<table>'));
  assert.ok(!res.plainSummary.includes('<br>'));
  assert.ok(res.glossary.some(g => /фетометр/i.test(g.term)));
  assert.ok(res.glossary.some(g => /хорион/i.test(g.term)));
  assert.ok(res.checklist.some(c => c.tag === 'visit'));
  assert.ok(res.redFlags.some(f => /шевелен|выделен|живот/i.test(f)));
});

test('clinical-ai: structureDoctorNote preserves jury word «Маяк», structures 4 exact sections, infers N20.0, and enforces Draft', () => {
  const rawNote =
    'Контрольное слово Маяк. Жалобы на тянущую боль в пояснице справа 3 дня. ' +
    'АД 125/80 мм рт. ст., температура 36.7, на УЗИ почек выявлен конкремент 4 мм в правой почке. ' +
    'Рекомендую питьевой режим 2 л/сут и повторное УЗИ через 14 дней.';

  const res = structureDoctorNote({
    rawNote,
    templateTitle: 'Ультразвуковое исследование почек',
  });

  assert.equal(res.ok, true);
  assert.equal(res.engine, ENGINE_LOCAL);
  assert.equal(res.targetStatus, 0);
  assert.equal(res.requiresDoctorApproval, true);
  assert.equal(res.piiScrubbed, true);
  assert.equal(res.anonymization.applied, true);
  assert.ok(res.disclaimer.length > 20);

  // Jury test word preserved in summary AND structured sections
  assert.ok(res.summary.includes('Маяк'));
  assert.ok(res.sections.some(s => s.value.includes('Маяк')));

  // Exact 4 required sections in exact order
  assert.deepEqual(
    res.sections.map(s => s.title),
    ['Жалобы и повод', 'Объективно и осмотр', 'Заключение', 'План и рекомендации'],
  );
  assert.match(res.sections[1].value, /125\/80/);
  assert.match(res.sections[3].value, /повторное УЗИ/i);

  // ICD-10 inferred accurately
  assert.equal(res.icd10.code, 'N20.0');
  assert.ok(res.icd10.label.length > 3);
});

test('clinical-ai: structureDoctorNote infers I10, O28.9, G45.9, K29.7, R51, Z00.0 and scrubs embedded PII', () => {
  const cases = [
    ['Повышенное давление АД 160/95 мм рт. ст., гипертензия 2 степени', 'Осмотр кардиолога', 'I10'],
    ['Беременность 13 недель, фетометрия и хорион в норме', 'Скрининг при беременности', 'O28.9'],
    ['Головокружение, УЗДГ сосудов шеи и сонных артерий БЦА', 'УЗДГ БЦА', 'G45.9'],
    ['Изжога и боли в эпигастрии, обострение гастрита', 'Приём гастроэнтеролога', 'K29.7'],
    ['Пациент Петров Иван Сергеевич ИИН 910202300123, жалобы на сильную головную боль и мигрень', 'Осмотр невролога', 'R51'],
    ['Плановый профилактический осмотр, жалоб не предъявляет', 'Общий осмотр', 'Z00.0'],
  ];

  for (const [rawNote, templateTitle, expectedCode] of cases) {
    const res = structureDoctorNote({ rawNote, templateTitle });
    assert.equal(res.icd10.code, expectedCode, `Expected ${expectedCode} for "${rawNote}", got ${res.icd10.code}`);
    assert.equal(res.targetStatus, 0);
    assert.equal(res.requiresDoctorApproval, true);
  }

  // Verify PII was scrubbed from the R51 note
  const scrubbed = structureDoctorNote({
    rawNote: 'Пациент Петров Иван Сергеевич ИИН 910202300123, головная боль, слово Маяк',
    templateTitle: 'Осмотр',
  });
  assert.ok(!JSON.stringify(scrubbed).includes('Петров'));
  assert.ok(!JSON.stringify(scrubbed).includes('910202300123'));
  assert.ok(scrubbed.summary.includes('Маяк'));
  assert.ok(scrubbed.anonymization.strippedCount >= 2);
});

test('clinical-ai: deterministic execution runs well under 50ms latency budget', () => {
  const t0 = performance.now();
  runSmartTriage({ query: 'Болят почки и поясница', services: LIVE_SERVICES_FIXTURE });
  explainProtocolForPatient({
    title: 'УЗИ почек',
    summary: 'Паренхима в норме, микролит 2 мм.',
    nextStep: 'Контроль через 3 месяца.',
    sections: [{ title: 'Заключение', value: 'Без острой патологии.' }],
  });
  structureDoctorNote({
    rawNote: 'Жалобы на головную боль, АД 130/80, слово Маяк. Рекомендую отдых.',
    templateTitle: 'Приём терапевта',
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `Expected all 3 AI engines combined <50ms, took ${elapsedMs.toFixed(2)}ms`);
});

test('clinical-ai: optional LLM async wrappers make 0 network calls by default and fall back cleanly on failure', async () => {
  let fetchCalled = 0;
  const trackingFetch = async () => {
    fetchCalled += 1;
    throw new Error('Should not be called without env');
  };

  // 1. No LLM env configured -> 0 network calls, deterministic local engine
  const localRes = await runSmartTriageAsync({
    query: 'Нужно УЗИ почек',
    services: LIVE_SERVICES_FIXTURE,
    env: {},
    fetchImpl: trackingFetch,
  });
  assert.equal(fetchCalled, 0);
  assert.equal(localRes.engine, ENGINE_LOCAL);
  assert.equal(localRes.recommendations[0].id, 101);

  // 2. Configured LLM env with failing upstream -> zero-fail clean fallback to local engine
  const failingFetch = async () => {
    fetchCalled += 1;
    throw new Error('Simulated upstream outage');
  };
  const fallbackRes = await explainProtocolForPatientAsync({
    title: 'Протокол',
    summary: 'Пациент Смирнов Олег Петрович, ИИН 850101300456, гипертензия.',
    nextStep: 'Дневник АД 7 дней.',
    env: { OMN10PUS_AI_API_URL: 'http://127.0.0.1:9/v1/chat/completions', OMN10PUS_AI_API_KEY: 'mock-key' },
    fetchImpl: failingFetch,
  });
  assert.equal(fetchCalled, 1);
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.engine, ENGINE_LOCAL);
  assert.ok(!JSON.stringify(fallbackRes).includes('Смирнов'));
  assert.ok(!JSON.stringify(fallbackRes).includes('850101300456'));

  // 3. Configured LLM env with mock success -> sends ONLY anonymized text & keeps safety invariants
  let sentPayload = '';
  const okFetch = async (_url, init) => {
    sentPayload = String(init.body);
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ nextStep: 'Повторный приём через 7 дней и контроль АД.' }) } }],
    });
  };
  const hybridRes = await structureDoctorNoteAsync({
    rawNote: 'Пациент Смирнов Олег Петрович, ИИН 850101300456, давление 160/95, контрольное слово Маяк.',
    templateTitle: 'Осмотр кардиолога',
    env: { OMN10PUS_AI_API_URL: 'http://127.0.0.1:9/v1/chat/completions', OMN10PUS_AI_API_KEY: 'mock-key' },
    fetchImpl: okFetch,
  });
  assert.equal(hybridRes.ok, true);
  assert.equal(hybridRes.engine, ENGINE_HYBRID);
  assert.equal(hybridRes.targetStatus, 0);
  assert.equal(hybridRes.requiresDoctorApproval, true);
  assert.ok(hybridRes.summary.includes('Маяк'));
  // CRITICAL: raw PII must NEVER appear in outbound LLM payload!
  assert.ok(!sentPayload.includes('Смирнов'));
  assert.ok(!sentPayload.includes('850101300456'));
});

test('sync-store: accepts numeric string branchId from HTTP query params and supports draft-to-published transition', () => {
  const store = createSyncStore({ now: () => FIXED_NOW });
  const mdState = store.getState({ role: 'doctor-md-only', branchId: '2' });
  assert.equal(mdState.status, 200);
  assert.equal(mdState.body.branchId, 2);

  const denied = store.auditAccess({ role: 'doctor-md-only', branchId: '19' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'BRANCH_ACCESS_DENIED');
  assert.equal(denied.body.requestedBranchId, 19);

  const visit = store.createVisit({
    role: 'patient',
    branchId: '2',
    serviceName: 'Первичный осмотр',
    priceKzt: 7500,
    durationMin: 30,
  }).body.visit;

  const draft = store.saveProtocol({
    role: 'doctor-md-only',
    visitId: visit.id,
    sections: [{ title: 'Жалобы и повод', value: 'Черновик секциями без summary' }],
    publish: false,
  });
  assert.equal(draft.status, 200);
  assert.equal(draft.body.visit.protocol.status, 0);
  assert.equal(draft.body.visit.protocol.publishedAt, null);

  const published = store.saveProtocol({
    role: 'doctor-md-only',
    visitId: visit.id,
    summary: 'Итоговый протокол опубликован врачом.',
    sections: [{ title: 'Заключение', value: 'Опубликовано.' }],
    publish: true,
    confirmPublish: true,
  });
  assert.equal(published.status, 200);
  assert.equal(published.body.visit.protocol.status, 1);
  assert.ok(typeof published.body.visit.protocol.publishedAt === 'string');
  assert.equal(published.body.visit.appointmentStatus, 'upcoming');
});

test('clinical-ai: matches verify-championship-v2 synthetic PII explain & structure-note contracts exactly', () => {
  const explain = explainProtocolForPatient({
    title: 'Ультразвуковое исследование почек',
    summary: 'Пациент Иванов Сергей Петрович ИИН 900101300123 тел +7 701 555 44 33: без острых изменений.',
    nextStep: 'Плановый контроль у терапевта через 6 месяцев.',
    sections: [{ title: 'Заключение', fields: [{ label: 'Результат', value: 'Без конкрементов, питьевой режим.' }] }],
  });
  const explainRaw = JSON.stringify(explain);
  assert.equal(explain.ok, true);
  assert.equal(explain.anonymization.applied, true);
  assert.equal(explain.anonymization.strippedCount, 3);
  assert.ok(!explainRaw.includes('900101300123'));
  assert.ok(!explainRaw.includes('701 555 44 33'));
  assert.ok(!explainRaw.includes('Иванов Сергей Петрович'));

  const structured = structureDoctorNote({
    rawNote: 'Жалобы на тянущую боль в пояснице справа, контрольное слово Маяк. Рекомендовано УЗИ почек и контроль через 14 дней.',
    templateTitle: 'Ультразвуковое исследование почек',
  });
  assert.equal(structured.ok, true);
  assert.equal(structured.targetStatus, 0);
  assert.equal(structured.requiresDoctorApproval, true);
  assert.equal(structured.icd10.code, 'N20.0');
  assert.ok(JSON.stringify(structured).includes('Маяк'));
});

test('clinical-ai: handles initials FIO, formatted IIN, city phones, null input, and raw snake_case live services', () => {
  assert.equal(anonymizeClinicalText(null).cleanText, '');
  assert.equal(anonymizeClinicalText('').strippedCount, 0);

  const edgePii = anonymizeClinicalText('Врач Петрова А.М., ИИН: 990101-300456, гор. (727) 250-12-34.');
  assert.equal(edgePii.strippedCount, 3);
  assert.ok(!edgePii.cleanText.includes('Петрова'));
  assert.ok(!edgePii.cleanText.includes('990101'));
  assert.ok(!edgePii.cleanText.includes('250-12-34'));

  const snakeServices = [
    { branch_id: 2, id: 501, name: 'УЗИ почек', cost: 8500, duration: 1800 },
    { branch_id: 19, id: 601, name: 'Приём терапевта', cost: 7000, duration: 1200 },
  ];
  const triage = runSmartTriage({ query: 'Болит поясница и почки', services: snakeServices });
  assert.equal(triage.recommendations[0].id, 501);
  assert.equal(triage.recommendations[0].branchId, 2);
  assert.equal(triage.recommendations[0].durationMin, 30);
});

