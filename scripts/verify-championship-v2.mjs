// Automated sequential end-to-end smoke verifier for Championship v2 PILOT_ORIGIN gateway.
// Usage: node scripts/verify-championship-v2.mjs https://<pilot-domain>
// Strictly sequential GET/POST checks against Omn10pus BFF: zero MyDoc POSTs, zero PII printed.
import assert from 'node:assert/strict';

const rawOrigin = process.argv[2]?.trim();
if (!rawOrigin || rawOrigin.endsWith('/')) {
  throw new Error('Usage: node scripts/verify-championship-v2.mjs https://<domain> (no trailing slash)');
}
const origin = new URL(rawOrigin).origin;
assert.equal(origin, rawOrigin, 'Pass canonical origin without trailing slash');
assert.doesNotMatch(origin, /my-?doc\.kz/i, 'Origin must be the Omn10pus gateway, not MyDoc directly');

const TIMEOUT_MS = 25_000;

async function checkJson(path, expectedStatus = 200, init = {}) {
  const res = await fetch(origin + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...init,
  });
  const text = await res.text();
  assert.equal(
    res.status,
    expectedStatus,
    `${init.method ?? 'GET'} ${path}: expected ${expectedStatus}, got ${res.status}`,
  );
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${init.method ?? 'GET'} ${path}: response is not valid JSON`);
  }
  return { status: res.status, body, raw: text };
}

function postJson(path, payload, expectedStatus = 200, extraHeaders = {}) {
  return checkJson(path, expectedStatus, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...extraHeaders },
    body: JSON.stringify(payload),
  });
}

// 1. /health (v2 features + writeEnabled=false)
const health = await checkJson('/health', 200);
assert.equal(health.body.ok, true, '/health ok must be true');
assert.equal(health.body.writeEnabled, false, 'Expected writeEnabled=false on public v2 gateway');
assert.equal(health.body.features?.clinicalRead, true, 'Expected features.clinicalRead=true');
assert.equal(health.body.features?.crossDeviceSync, true, 'Expected features.crossDeviceSync=true');
assert.equal(health.body.features?.clinicalAi, true, 'Expected features.clinicalAi=true');

// 2. /v1/live/protocols (status=1 only, piiScrubbed=true, no PII/secrets)
const protocols = await checkJson('/v1/live/protocols', 200);
assert.equal(protocols.body.ok, true, '/v1/live/protocols ok must be true');
assert.ok(Array.isArray(protocols.body.protocols), 'protocols must be an array');
for (const item of protocols.body.protocols) {
  assert.equal(item.status, 1, 'Only published protocols (status=1) may be returned');
  assert.equal(item.piiScrubbed, true, 'Every protocol must report piiScrubbed=true');
}
assert.doesNotMatch(
  protocols.raw,
  /"(?:patient_id|user_id|token|fullname|photo|director|bin)"|\b\d{12}\b/,
  'Protocols response leaked prohibited key or 12-digit identifier',
);

// 3. /v1/live/templates
const templates = await checkJson('/v1/live/templates', 200);
assert.equal(templates.body.ok, true, '/v1/live/templates ok must be true');
assert.ok(Array.isArray(templates.body.templates), 'templates must be an array');
if (protocols.body.protocols.length > 0) {
  assert.ok(templates.body.templates.length >= 1, 'Expected >=1 template derived from live protocols');
}

// 4. /v1/live/cashboxes (branch 2 & 19 -> 200, branch 999 -> 403)
const cb2 = await checkJson('/v1/live/cashboxes?branch_id=2', 200);
assert.equal(cb2.body.ok, true);
assert.ok(Array.isArray(cb2.body.cashboxes) && cb2.body.cashboxes.length >= 1, 'Expected cashboxes for branch 2');
assert.doesNotMatch(cb2.raw, /"bin"|\b\d{12}\b/, 'Cashboxes branch 2 leaked BIN/12-digit ID');

const cb19 = await checkJson('/v1/live/cashboxes?branch_id=19', 200);
assert.equal(cb19.body.ok, true);
assert.ok(Array.isArray(cb19.body.cashboxes) && cb19.body.cashboxes.length >= 1, 'Expected cashboxes for branch 19');
assert.doesNotMatch(cb19.raw, /"bin"|\b\d{12}\b/, 'Cashboxes branch 19 leaked BIN/12-digit ID');

await checkJson('/v1/live/cashboxes?branch_id=999', 403);

// 5. /v1/live/doctor-scope (anonymized branch-access matrix, zero fullname/photo)
const scope = await checkJson('/v1/live/doctor-scope', 200);
assert.equal(scope.body.ok, true);
assert.ok(Array.isArray(scope.body.doctors) && scope.body.doctors.length >= 1, 'Expected anonymized doctor scope');
assert.doesNotMatch(scope.raw, /"(?:fullname|photo)"/, 'Doctor scope leaked fullname or photo');

// 6. /v1/sync/audit-access -> genuine 403 BRANCH_ACCESS_DENIED
const audit403 = await checkJson('/v1/sync/audit-access?role=doctor-md-only&branch_id=19', 403);
assert.equal(audit403.body.ok, false);
assert.equal(audit403.body.error, 'BRANCH_ACCESS_DENIED');

// 7. /v1/sync/state?branch_id=2 for patient & doctor-all (plus 403 guard for doctor-md-only on 19)
const syncPatient = await checkJson('/v1/sync/state?branch_id=2', 200, {
  headers: { 'X-Omn10pus-Role': 'patient' },
});
assert.equal(syncPatient.body.ok, true);
assert.equal(syncPatient.body.mydocWriteEnabled, false);
assert.ok(Array.isArray(syncPatient.body.visits), 'patient sync visits must be an array');
for (const visit of syncPatient.body.visits) {
  assert.notEqual(visit.protocol?.status, 0, 'Unpublished draft (status=0) must never be returned to patient');
}

const syncDoctor = await checkJson('/v1/sync/state?branch_id=2', 200, {
  headers: { 'X-Omn10pus-Role': 'doctor-all' },
});
assert.equal(syncDoctor.body.ok, true);
assert.equal(syncDoctor.body.mydocWriteEnabled, false);
assert.ok(Array.isArray(syncDoctor.body.visits), 'doctor-all sync visits must be an array');

const syncForbidden = await checkJson('/v1/sync/state?branch_id=19', 403, {
  headers: { 'X-Omn10pus-Role': 'doctor-md-only' },
});
assert.equal(syncForbidden.body.error, 'BRANCH_ACCESS_DENIED');

// 8. /v1/ai/triage (symptom matching against live services)
const triage = await postJson('/v1/ai/triage', {
  query: 'Тянущая боль в пояснице и почках, хочу проверить на УЗИ',
});
assert.equal(triage.body.ok, true);
assert.ok(Array.isArray(triage.body.recommendations) && triage.body.recommendations.length >= 1, 'Expected >=1 AI triage recommendation');
assert.ok(typeof triage.body.disclaimer === 'string' && triage.body.disclaimer.length > 0, 'Missing medical disclaimer in triage');

// 9. /v1/ai/explain-protocol (synthetic PII -> anonymization.applied=true & zero PII echoed)
const explain = await postJson('/v1/ai/explain-protocol', {
  title: 'Ультразвуковое исследование почек',
  summary: 'Пациент Иванов Сергей Петрович ИИН 900101300123 тел +7 701 555 44 33: без острых изменений.',
  nextStep: 'Плановый контроль у терапевта через 6 месяцев.',
  sections: [{ title: 'Заключение', fields: [{ label: 'Результат', value: 'Без конкрементов, питьевой режим.' }] }],
});
assert.equal(explain.body.ok, true);
assert.equal(explain.body.anonymization?.applied, true, 'Expected anonymization.applied=true');
assert.ok((explain.body.anonymization?.strippedCount ?? 0) >= 1, 'Expected synthetic PII strippedCount >= 1');
assert.ok(!explain.raw.includes('900101300123'), 'Synthetic IIN leaked in AI explanation');
assert.ok(!explain.raw.includes('701 555 44 33'), 'Synthetic phone leaked in AI explanation');
assert.ok(!explain.raw.includes('Иванов Сергей Петрович'), 'Synthetic full name leaked in AI explanation');
assert.ok(typeof explain.body.disclaimer === 'string' && explain.body.disclaimer.length > 0, 'Missing medical disclaimer in explain');

// 10. /v1/ai/structure-note (draft targetStatus=0, ICD-10 code, preserves clinical text)
const structured = await postJson('/v1/ai/structure-note', {
  rawNote: 'Жалобы на тянущую боль в пояснице справа, контрольное слово Маяк. Рекомендовано УЗИ почек и контроль через 14 дней.',
  templateTitle: 'Ультразвуковое исследование почек',
});
assert.equal(structured.body.ok, true);
assert.equal(structured.body.targetStatus, 0, 'AI note structuring must strictly target Draft (status=0)');
assert.equal(structured.body.requiresDoctorApproval, true, 'Expected requiresDoctorApproval=true');
assert.ok(typeof structured.body.icd10?.code === 'string' && structured.body.icd10.code.length > 0, 'Expected icd10.code');
assert.ok(structured.raw.includes('Маяк'), 'Structured note must preserve clinical marker');

// 11. v1 negative guards (POST /v1/live/branches -> 405, GET & POST /api/appointments -> 404, foreign branch -> 403)
await checkJson('/v1/live/branches', 405, { method: 'POST' });
await checkJson('/api/appointments', 404, { method: 'GET' });
await checkJson('/api/appointments', 404, { method: 'POST' });
await checkJson('/v1/live/services?branch_id=999', 403);

console.log(JSON.stringify({
  ok: true,
  origin,
  writeEnabled: health.body.writeEnabled,
  features: health.body.features,
  clinical: {
    protocolsCount: protocols.body.protocols.length,
    allPublishedStatus1: protocols.body.protocols.every(p => p.status === 1),
    allPiiScrubbed: protocols.body.protocols.every(p => p.piiScrubbed === true),
    templatesCount: templates.body.templates.length,
    cashboxesBranch2: cb2.body.cashboxes.length,
    cashboxesBranch19: cb19.body.cashboxes.length,
    cashboxesForeign403: true,
    doctorScopeCount: scope.body.doctors.length,
  },
  sync: {
    auditDoctorMdOnlyBranch19Status: audit403.status,
    auditError: audit403.body.error,
    stateDoctorMdOnlyBranch19Status: syncForbidden.status,
    patientVisitsCount: syncPatient.body.visits.length,
    doctorAllVisitsCount: syncDoctor.body.visits.length,
  },
  ai: {
    triageRecommendations: triage.body.recommendations.length,
    triageUrgency: triage.body.urgency ?? null,
    explainAnonymized: explain.body.anonymization?.applied === true,
    explainStrippedCount: explain.body.anonymization?.strippedCount ?? 0,
    structureTargetStatus: structured.body.targetStatus,
    structureIcd10Code: structured.body.icd10.code,
  },
  guards: {
    postLiveBranches405: true,
    getRawApiAppointments404: true,
    postRawApiAppointments404: true,
    foreignBranchServices403: true,
  },
}, null, 2));
