// Full HTTP integration tests for Championship v2 wired routes in
// backend/mydoc-live-read.mjs, backend/mydoc-live-read-cli.mjs,
// and ui/mydoc-championship-client.ts against loopback 127.0.0.1 mocks only.
// Zero external network calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createMyDocLiveReadServer } from './mydoc-live-read.mjs';
import { buildServerFromEnv } from './mydoc-live-read-cli.mjs';
import {
  ChampionshipApiError,
  createSyncVisit,
  fetchDoctorScope,
  fetchGatewayHealth,
  fetchLiveCashboxes,
  fetchLiveProtocols,
  fetchLiveTemplates,
  fetchSyncState,
  runAiExplainProtocol,
  runAiStructureNote,
  runAiTriage,
  runRbacAudit403,
  saveSyncProtocol,
} from '../ui/mydoc-championship-client.ts';

const execFileAsync = promisify(execFile);
const SUB_TOKEN = 'v2-http-test-subscriber-token-secret';

function phpStr(text) {
  return `s:${Buffer.byteLength(text, 'utf8')}:"${text}";`;
}

function phpTupleArray(rows) {
  const body = rows.map((row, idx) => {
    const elems = row.map((val, j) => `i:${j};${phpStr(val)}`).join('');
    return `i:${idx};a:${row.length}:{${elems}}`;
  }).join('');
  return `a:${rows.length}:{${body}}`;
}

function makeV2MockUpstream() {
  const calls = [];
  const kidneyRightData = phpTupleArray([
    ['Контуры', 'input', '', '', '1,1,0', 'Ровные, чёткие'],
    ['Заключение', 'textarea', '', '', '1,1,1', '<table><tr><td>Результат</td><td>Без конкрементов. Пациент Иванов Серик Маратович ИИН 900101300123</td></tr></table>'],
  ]);

  const fetchImpl = async (urlString, init = {}) => {
    const url = new URL(urlString);
    assert.equal(url.origin, 'https://api.my-doc.kz');
    assert.equal(init.headers?.Authorization, SUB_TOKEN);
    calls.push({ method: init.method ?? 'GET', path: url.pathname + url.search });

    const q = url.searchParams;
    if (url.pathname === '/api/branches') {
      const id = Number(q.get('id'));
      const data = id === 2
        ? [{ id: 2, name: 'Первый филиал', short_name: 'MD', bin: '123456789012', director: 'Скрыто' }]
        : id === 19
          ? [{ id: 19, name: 'Второй Филиал', short_name: 'MD-2', bin: '999888777666', director: 'Скрыто' }]
          : [];
      return Response.json({ IsSuccess: true, Error: null, Data: data });
    }
    if (url.pathname === '/api/bookingservices') {
      const branchId = Number(q.get('branch_id'));
      if (branchId === 2) {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: {
            categories: [{ id: 10, name: 'УЗИ-диагностика', branch_id: 2 }],
            services: [
              {
                id: 501, cat_id: 10, branch_id: 2, name: 'УЗИ почек и надпочечников',
                cost: 8500, minCost: 8500, maxCost: 8500, duration: 1800,
                isonline: 1, status: 1, slots_count: 3, max_window: 7200, first_date: '2026-12-14',
              },
            ],
          },
        });
      }
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: {
          categories: [{ id: 20, name: 'Консультации', branch_id: 19 }],
          services: [
            {
              id: 601, cat_id: 20, branch_id: 19, name: 'Приём кардиолога и ЭКГ',
              cost: 12000, minCost: 12000, maxCost: 12000, duration: 1800,
              isonline: 1, status: 1, slots_count: 2, max_window: 3600, first_date: '2026-12-15',
            },
          ],
        },
      });
    }
    if (url.pathname === '/api/patientseeing') {
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: [
          {
            id: 101,
            branch_id: 2,
            patient_id: 99991,
            user_id: 435,
            token: 'secret-seeing-token',
            status: 1,
            create_date: 1797150000,
            last_update_time: '2026-12-13 14:20:00',
            details: [
              { detail_id: 1, group_num: 1, group_name: 'Ультразвуковое исследование почек', data: 'a:0:{}' },
              { detail_id: 2, group_num: 2, group_name: 'Правая почка', data: kidneyRightData },
            ],
          },
          {
            id: 102,
            branch_id: 2,
            patient_id: 99992,
            user_id: 435,
            token: 'draft-secret-token',
            status: 0,
            create_date: 1797150500,
            last_update_time: '2026-12-13 15:00:00',
            details: [
              { detail_id: 3, group_num: 1, group_name: 'Секретный черновик', data: 'a:0:{}' },
            ],
          },
        ],
        Pagination: { Limit: 20, TotalCount: 2, HasMore: false },
      });
    }
    if (url.pathname === '/api/cashboxes') {
      const branchId = Number(q.get('branch_id'));
      const data = branchId === 2
        ? [
            { id: 1, branch_id: 2, name: 'Бонусы', cashtype: 'bonus', comment: 'internal' },
            { id: 122, branch_id: 2, name: 'Kaspi 123456789012', cashtype: 'cashless', comment: 'bin 123456789012' },
            { id: 121, branch_id: 2, name: 'Наличные', cashtype: 'cash', comment: '' },
          ]
        : [
            { id: 160, branch_id: 19, name: 'Наличные', cashtype: 'cash', comment: '' },
            { id: 161, branch_id: 19, name: 'Безналичный', cashtype: 'card', comment: '' },
          ];
      return Response.json({ IsSuccess: true, Error: null, Data: data });
    }
    if (url.pathname === '/api/bookingstaff') {
      const branchId = Number(q.get('branch_id'));
      const data = branchId === 2
        ? [
            { id: 435, fullname: 'Иванов Серик Маратович', position: 'Врач УЗИ', duration: 1800, cost: 8500, photo: 'https://secret.invalid/1.jpg' },
            { id: 437, fullname: 'Петрова Анна Сергеевна', position: 'Кардиолог', duration: 1800, cost: 12000, photo: 'https://secret.invalid/2.jpg' },
          ]
        : [
            { id: 437, fullname: 'Петрова Анна Сергеевна', position: 'Кардиолог', duration: 1800, cost: 12000, photo: 'https://secret.invalid/2.jpg' },
          ];
      return Response.json({ IsSuccess: true, Error: null, Data: data });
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

test('v2 HTTP integration: clinical routes, cross-device sync RBAC 403, AI routes, and TypeScript client E2E', async t => {
  const tempDir = mkdtempSync(join(tmpdir(), 'omn10pus-v2-http-'));
  const syncStatePath = join(tempDir, 'sync-state.json');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  const upstream = makeV2MockUpstream();
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2, 19],
    fetchImpl: upstream.fetchImpl,
    pacer: { run: fn => fn() },
    syncStatePath,
  });
  const base = await listenLoopback(t, server);

  // 1. /health reports v2 features and writeEnabled=false
  const health = await fetchGatewayHealth(base);
  assert.equal(health.ok, true);
  assert.equal(health.writeEnabled, false);
  assert.deepEqual(health.features, {
    clinicalRead: true,
    crossDeviceSync: true,
    clinicalAi: true,
  });

  // 2. Clinical read routes via TypeScript client
  const protocols = await fetchLiveProtocols(base);
  assert.equal(protocols.protocols.length, 1);
  assert.equal(protocols.protocols[0].status, 1);
  assert.equal(protocols.protocols[0].piiScrubbed, true);
  assert.equal(protocols.protocols[0].sections[0].title, 'Ультразвуковое исследование почек');
  assert.deepEqual(protocols.protocols[0].sections[0].fields, []);
  const serializedProtocols = JSON.stringify(protocols);
  assert.ok(!serializedProtocols.includes('Секретный черновик'));
  assert.ok(!serializedProtocols.includes('900101300123'));
  assert.ok(!serializedProtocols.includes('Иванов Серик Маратович'));

  const seeingCallsBeforeTemplates = upstream.calls.filter(c => c.path.startsWith('/api/patientseeing')).length;
  const templates = await fetchLiveTemplates(base);
  assert.equal(templates.templates.length, 1);
  assert.equal(
    upstream.calls.filter(c => c.path.startsWith('/api/patientseeing')).length,
    seeingCallsBeforeTemplates,
    'Templates must reuse cached patientseeing payload',
  );

  const cb2 = await fetchLiveCashboxes(base, 2);
  const cb19 = await fetchLiveCashboxes(base, 19);
  assert.ok(cb2.cashboxes.some(c => c.kind === 'kaspi'));
  assert.ok(cb2.cashboxes.some(c => c.kind === 'bonus'));
  assert.ok(!JSON.stringify(cb2).includes('123456789012'));
  assert.equal(cb19.cashboxes.length, 2);

  await assert.rejects(
    fetchLiveCashboxes(base, 999),
    err => err instanceof ChampionshipApiError && err.status === 403,
  );

  const scope = await fetchDoctorScope(base);
  assert.equal(scope.doctors.length, 2);
  assert.equal(scope.doctors.find(d => d.id === '435')?.roleKey, 'doctor-md-only');
  assert.equal(scope.doctors.find(d => d.id === '437')?.roleKey, 'doctor-all');
  assert.ok(!JSON.stringify(scope).includes('Иванов') && !JSON.stringify(scope).includes('Петрова'));

  // 3. Cross-device sync: patient create -> doctor draft hidden -> publish confirm -> Upcoming preserved + RBAC 403
  const created = await createSyncVisit(base, 'patient', {
    branchId: 2,
    serviceName: 'УЗИ почек и надпочечников',
    priceKzt: 8500,
    durationMin: 30,
    specialistLabel: 'Специалист #1',
    date: '2026-12-14',
    timeFrom: '11:00',
    timeTo: '11:30',
  });
  assert.equal(created.visit.appointmentStatus, 'upcoming');

  const structured = await runAiStructureNote(base, {
    rawNote: 'Жалобы на тянущую боль в пояснице, слово Маяк. Рекомендовано УЗИ почек.',
    templateTitle: 'Ультразвуковое исследование почек',
  });
  assert.equal(structured.targetStatus, 0);
  assert.equal(structured.requiresDoctorApproval, true);
  assert.ok(structured.summary.includes('Маяк'));
  assert.ok(structured.icd10?.code);

  // Doctor saves draft (status=0) -> invisible to patient!
  await saveSyncProtocol(base, 'doctor-all', created.visit.id, {
    templateId: templates.templates[0].id,
    templateTitle: templates.templates[0].title,
    summary: structured.summary,
    nextStep: structured.nextStep,
    icd10: structured.icd10,
    sections: structured.sections,
    publish: false,
  });

  const patientBeforePublish = await fetchSyncState(base, 'patient', 2);
  const patientVisitBefore = patientBeforePublish.visits.find(v => v.id === created.visit.id);
  assert.equal(patientVisitBefore?.protocol, null);

  // Publish without confirmPublish rejected with 400
  await assert.rejects(
    saveSyncProtocol(base, 'doctor-all', created.visit.id, {
      summary: structured.summary,
      publish: true,
    }),
    err => err instanceof ChampionshipApiError && err.status === 400 && err.code === 'CONFIRM_PUBLISH_REQUIRED',
  );

  // Publish with confirmPublish=true -> visible to patient, visit stays upcoming
  await saveSyncProtocol(base, 'doctor-all', created.visit.id, {
    templateId: templates.templates[0].id,
    templateTitle: templates.templates[0].title,
    summary: structured.summary,
    nextStep: structured.nextStep,
    icd10: structured.icd10,
    sections: structured.sections,
    publish: true,
    confirmPublish: true,
  });

  const patientAfterPublish = await fetchSyncState(base, 'patient', 2);
  const patientVisitAfter = patientAfterPublish.visits.find(v => v.id === created.visit.id);
  assert.equal(patientVisitAfter?.appointmentStatus, 'upcoming');
  assert.equal(patientVisitAfter?.protocol?.status, 1);
  assert.ok(patientVisitAfter?.protocol?.summary.includes('Маяк'));

  // Genuine HTTP 403 RBAC audit + state guard for doctor-md-only on branch 19
  const audit = await runRbacAudit403(base);
  assert.equal(audit.status, 403);
  assert.equal(audit.body.error, 'BRANCH_ACCESS_DENIED');

  await assert.rejects(
    fetchSyncState(base, 'doctor-md-only', 19),
    err => err instanceof ChampionshipApiError && err.status === 403 && err.code === 'BRANCH_ACCESS_DENIED',
  );

  // 4. AI Triage & Patient Protocol Explanation over HTTP
  const triage = await runAiTriage(base, 'Болит поясница и почки, хочу сделать УЗИ');
  assert.equal(triage.ok, true);
  assert.equal(triage.recommendations[0].name, 'УЗИ почек и надпочечников');
  assert.equal(triage.recommendations[0].branchId, 2);

  const urgentTriage = await runAiTriage(base, 'Острая давящая боль в груди, не хватает воздуха');
  assert.equal(urgentTriage.urgency, 'urgent');
  assert.ok(urgentTriage.summary.includes('103'));

  const explain = await runAiExplainProtocol(base, {
    title: 'УЗИ почек',
    summary: 'Пациент Иванов Сергей Петрович ИИН 900101300123 тел +7 701 555 44 33: без конкрементов.',
    nextStep: 'Повторный контроль через 6 месяцев.',
  });
  assert.equal(explain.anonymization.applied, true);
  assert.ok(explain.anonymization.strippedCount >= 3);
  assert.ok(!explain.plainSummary.includes('900101300123'));
  assert.ok(!explain.plainSummary.includes('Иванов Сергей Петрович'));
});

test('v2 HTTP CORS, negative guards, body limit, CLI syncStatePath, and verify-championship-v2 script pass on loopback', async t => {
  const tempDir = mkdtempSync(join(tmpdir(), 'omn10pus-v2-guard-'));
  const syncStatePath = join(tempDir, 'state.json');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  const upstream = makeV2MockUpstream();
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: SUB_TOKEN,
    allowedBranchIds: [2, 19],
    fetchImpl: upstream.fetchImpl,
    pacer: { run: fn => fn() },
    syncStatePath,
  });
  const base = await listenLoopback(t, server);

  // CORS preflight checks
  const preflightSync = await fetch(`${base}/v1/sync/visits/abc/protocol`, { method: 'OPTIONS' });
  assert.equal(preflightSync.status, 204);
  assert.equal(preflightSync.headers.get('access-control-allow-methods'), 'GET, POST, PUT, OPTIONS');
  assert.ok(preflightSync.headers.get('access-control-allow-headers')?.includes('X-Omn10pus-Role'));
  assert.ok(preflightSync.headers.get('access-control-allow-headers')?.includes('Authorization'));
  assert.ok(preflightSync.headers.get('access-control-allow-headers')?.includes('Content-Type'));

  const preflightLive = await fetch(`${base}/v1/live/protocols`, { method: 'OPTIONS' });
  assert.equal(preflightLive.status, 204);
  assert.equal(preflightLive.headers.get('access-control-allow-methods'), 'GET, OPTIONS');

  // Strict v1 & v2 negative guards
  assert.equal((await fetch(`${base}/v1/live/branches`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/v1/live/protocols`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/v1/live/cashboxes?branch_id=999`)).status, 403);
  assert.equal((await fetch(`${base}/v1/live/services?branch_id=999`)).status, 403);
  assert.equal((await fetch(`${base}/api/appointments`)).status, 404);
  assert.equal((await fetch(`${base}/api/appointments`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${base}/v1/ai/triage`, { method: 'GET' })).status, 405);
  assert.equal((await fetch(`${base}/v1/sync/state`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/v1/sync/visits`, { method: 'DELETE' })).status, 405);

  // Oversized JSON body rejected with 413
  const hugeRes = await fetch(`${base}/v1/ai/structure-note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawNote: 'А'.repeat(70_000) }),
  });
  assert.equal(hugeRes.status, 413);

  // CLI builder supports OMN10PUS_SYNC_STATE_PATH while keeping meta contract intact
  const built = buildServerFromEnv(['--live-read', '--public-test-catalog'], {
    HOST: '127.0.0.1',
    PORT: '18874',
    MYDOC_SUBSCRIBER_TOKEN: SUB_TOKEN,
    MYDOC_ALLOWED_BRANCH_IDS: '2,19',
    MYDOC_ALLOW_PUBLIC_TEST_CATALOG: '1',
    OMN10PUS_SYNC_STATE_PATH: syncStatePath,
  });
  assert.deepEqual(built.meta, {
    allowedBranchIds: [2, 19],
    publicTestCatalog: true,
    readbackEnabled: false,
    writeEnabled: false,
  });

  // Execute scripts/verify-championship-v2.mjs directly against our loopback server!
  const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-championship-v2.mjs', base]);
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.writeEnabled, false);
  assert.equal(report.clinical.protocolsCount, 1);
  assert.equal(report.clinical.allPublishedStatus1, true);
  assert.equal(report.clinical.allPiiScrubbed, true);
  assert.equal(report.sync.auditDoctorMdOnlyBranch19Status, 403);
  assert.equal(report.sync.auditError, 'BRANCH_ACCESS_DENIED');
  assert.equal(report.ai.explainAnonymized, true);
  assert.equal(report.ai.structureTargetStatus, 0);
  assert.equal(report.guards.postLiveBranches405, true);
  assert.equal(report.guards.getRawApiAppointments404, true);
  assert.equal(report.guards.foreignBranchServices403, true);
});
