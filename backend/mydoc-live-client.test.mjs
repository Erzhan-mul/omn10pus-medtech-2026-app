// End-to-end tests for ui/mydoc-live-client.ts against backend/mydoc-live-read.mjs
// and CLI argument validation for scripts/iphone-release.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  fetchLiveAvailability, fetchLiveBranches, fetchLiveServices, fetchLiveStaff,
  formatDurationMinutes, formatRuDate, formatTenge, LiveGatewayClientError,
  suggestAlternativeDates, trustedPilotOrigin,
} from '../ui/mydoc-live-client.ts';
import { createMyDocLiveReadServer } from './mydoc-live-read.mjs';
import { parseCliArgs, validateOutDir, validatePilotOrigin } from '../scripts/iphone-release.mjs';

const TOKEN = 'client-test-subscriber-token-secret';

test('trustedPilotOrigin and formatters validate origins, tenge, minutes and availableDates hints', () => {
  assert.equal(trustedPilotOrigin('https://pilot-omn10pus.onrender.com'), 'https://pilot-omn10pus.onrender.com');
  assert.equal(trustedPilotOrigin('http://127.0.0.1:18874'), 'http://127.0.0.1:18874');
  for (const rejected of [
    '',
    'http://pilot-omn10pus.onrender.com',
    'https://api.my-doc.kz',
    'https://sub.mydoc.kz',
    'https://pilot.example.com/',
    'https://pilot.example.com/v1',
    'https://user:pass@pilot.example.com',
  ]) {
    assert.equal(trustedPilotOrigin(rejected), null);
  }
  assert.equal(formatTenge(7500), '7 500 ₸');
  assert.equal(formatTenge(5000, 5000, 12000), '5 000 ₸ – 12 000 ₸');
  assert.equal(formatDurationMinutes(1800), '30 мин');
  assert.equal(formatRuDate('2026-12-14'), '14.12.2026');
  assert.deepEqual(suggestAlternativeDates('2026-12-14', ['2026-12-14', '2026-12-15', '2026-12-16']), ['2026-12-15', '2026-12-16']);
});

test('mobile live client fetches full catalog chain over HTTP and throws explicit error without mock fallback when offline', async t => {
  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken: TOKEN,
    allowedBranchIds: [2, 19],
    pacer: { run: fn => fn() },
    fetchImpl: async urlStr => {
      const u = new URL(urlStr);
      if (u.pathname === '/api/branches') {
        const id = Number(u.searchParams.get('id'));
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: [{ id, name: id === 2 ? 'Первый филиал' : 'Второй Филиал', short_name: id === 2 ? 'MD' : 'MD-2', bin: '111111111111', director: 'Скрыто' }],
        });
      }
      if (u.pathname === '/api/bookingservices') {
        const b = Number(u.searchParams.get('branch_id'));
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: {
            categories: [{ id: 1, name: 'Приём', branch_id: b }],
            services: [{
              id: 101, cat_id: 1, branch_id: b, name: 'Консультация врача',
              cost: 6000, minCost: 6000, maxCost: 6000, duration: 1800,
              isonline: 1, status: 1, slots_count: 2, max_window: 3600, first_date: '2026-12-14',
            }],
          },
        });
      }
      if (u.pathname === '/api/bookingstaff') {
        return Response.json({
          IsSuccess: true,
          Error: null,
          Data: [{ id: 201, fullname: 'Ахметов Марат Серикович', position: 'Терапевт', duration: 1800, cost: 6000 }],
        });
      }
      return Response.json({
        IsSuccess: true,
        Error: null,
        Data: {
          date: '2026-12-14',
          master_id: 201,
          service_ids: [101],
          min_duration: 1800,
          slots: [{ from: 32400, to: 36000, from_time: '09:00', to_time: '10:00' }],
          available_dates: ['2026-12-14', '2026-12-15'],
        },
      });
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const branches = await fetchLiveBranches(origin);
  assert.equal(branches.branches.length, 2);
  const services = await fetchLiveServices(origin, 2);
  assert.equal(services.services[0].durationMinutes, 30);
  const staff = await fetchLiveStaff(origin, 2, 101);
  assert.equal(staff.staff[0].displayName, 'Специалист #1');
  assert.ok(!JSON.stringify(staff).includes('Ахметов'));
  const avail = await fetchLiveAvailability(origin, { branchId: 2, serviceId: 101, staffId: 201, date: '2026-12-14', durationSeconds: 1800 });
  assert.equal(avail.fittingSlots.length, 1);

  // Offline / airplane mode simulation: throws LiveGatewayClientError, never returns synthetic records
  await assert.rejects(
    fetchLiveBranches('https://pilot-offline.example.org', undefined, async () => { throw new TypeError('Network request failed'); }),
    err => err instanceof LiveGatewayClientError && err.message.includes('Нет соединения'),
  );
});

test('iphone-release CLI parser supports --pilot-origin and --out-dir while rejecting unsafe values', () => {
  const parsed = parseCliArgs([
    'build',
    '--pilot-origin', 'https://omn10pus-gateway.onrender.com',
    '--out-dir', 'dist-iphone-pilot',
    'https://omn10pus-medtech-demo.vercel.app/ios/',
  ]);
  assert.deepEqual(parsed, {
    action: 'build',
    pilotOrigin: 'https://omn10pus-gateway.onrender.com',
    outDir: 'dist-iphone-pilot',
    address: 'https://omn10pus-medtech-demo.vercel.app/ios/',
  });

  const defaults = parseCliArgs(['check']);
  assert.deepEqual(defaults, { action: 'check', pilotOrigin: '', outDir: 'dist-iphone', address: undefined });

  assert.throws(() => validatePilotOrigin('https://api.my-doc.kz'));
  assert.throws(() => validatePilotOrigin('http://example.com'));
  assert.throws(() => validateOutDir('../outside'));
  assert.throws(() => validateOutDir('backend'));
});
