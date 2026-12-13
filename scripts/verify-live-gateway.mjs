// Automated end-to-end smoke verifier for a deployed PILOT_ORIGIN gateway.
// Usage: node scripts/verify-live-gateway.mjs https://<pilot-domain>
import assert from 'node:assert/strict';

const rawOrigin = process.argv[2]?.trim();
if (!rawOrigin || rawOrigin.endsWith('/')) {
  throw new Error('Usage: node scripts/verify-live-gateway.mjs https://<domain> (no trailing slash)');
}
const origin = new URL(rawOrigin).origin;
assert.equal(origin, rawOrigin, 'Pass canonical origin without trailing slash');
assert.doesNotMatch(origin, /my-?doc\.kz/i, 'Origin must be the Omn10pus gateway, not MyDoc directly');

async function checkJson(path, expectedStatus = 200, init = {}) {
  const res = await fetch(origin + path, { redirect: 'error', ...init });
  assert.equal(res.status, expectedStatus, `${init.method ?? 'GET'} ${path}: expected ${expectedStatus}, got ${res.status}`);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), raw: text };
}

// 1. /health (writeEnabled=false)
const health = await checkJson('/health', 200);
assert.equal(health.body.ok, true);
assert.equal(health.body.writeEnabled, false, 'Expected writeEnabled=false on public live-read gateway');

// 2. /v1/live/branches (both branches, cached=true on 2nd request, no bin/director)
const b1 = await checkJson('/v1/live/branches', 200);
assert.ok(Array.isArray(b1.body.branches) && b1.body.branches.length >= 2, 'Expected >=2 branches');
assert.ok(!b1.raw.includes('"bin"') && !b1.raw.includes('"director"'), 'Leaked bin or director');
const b2 = await checkJson('/v1/live/branches', 200);
assert.equal(b2.body.cached, true, 'Expected 60s cache hit on 2nd /v1/live/branches call');

// 3. /v1/live/services -> staff (anonymized) -> availability across allowed branches
const chainSummary = [];
for (const branch of b1.body.branches) {
  const svc = await checkJson(`/v1/live/services?branch_id=${branch.id}`, 200);
  assert.ok(Array.isArray(svc.body.services) && svc.body.services.length >= 1, `Expected services for branch ${branch.id}`);
  const firstSvc = svc.body.services[0];
  const staff = await checkJson(`/v1/live/staff?branch_id=${branch.id}&service_ids=${firstSvc.id}`, 200);
  assert.ok(!staff.raw.includes('"fullname"') && !staff.raw.includes('"photo"'), 'Doctor PII must be stripped');
  assert.ok(Array.isArray(staff.body.staff) && staff.body.staff.length >= 1, `Expected staff for branch ${branch.id}`);
  const firstStaff = staff.body.staff[0];
  assert.match(firstStaff.displayName, /^Специалист #\d+$/);
  const avail = await checkJson(
    `/v1/live/availability?branch_id=${branch.id}&service_ids=${firstSvc.id}&staff_id=${firstStaff.id}&duration=${firstStaff.duration ?? firstSvc.duration}`,
    200,
  );
  chainSummary.push({
    branchId: branch.id,
    shortName: branch.short_name,
    services: svc.body.services.length,
    staff: staff.body.staff.length,
    date: avail.body.date,
    fittingSlots: avail.body.fittingSlots.length,
    availableDatesCount: avail.body.availableDates.length,
  });
}

// 4. Negative guards: POST -> 405, /api/appointments -> 404, foreign branch_id=999 -> 403
await checkJson('/v1/live/branches', 405, { method: 'POST' });
await checkJson('/api/appointments', 404, { method: 'POST' });
await checkJson('/v1/live/services?branch_id=999', 403);

console.log(JSON.stringify({
  ok: true,
  origin,
  writeEnabled: health.body.writeEnabled,
  secondBranchesCached: b2.body.cached,
  chains: chainSummary,
  guards: { post405: true, rawApi404: true, foreignBranch403: true },
}, null, 2));
