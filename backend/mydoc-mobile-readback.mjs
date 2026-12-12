// Separate, explicit read-only entitlement for one already verified test visit.
import { createMyDocMobileServer } from './mydoc-mobile-server.mjs';
import { sharedMyDocPacer } from './mydoc-gateway.mjs';
import { coherentJournalWindow, int, readMobileEnvelope, withMobileDeadline } from './mydoc-mobile-response.mjs';

const pos = x => Number.isSafeInteger(x) && x > 0;
const clock = x => typeof x === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);

function exactJournal(data, f, display) {
  if (data?.IsSuccess !== true || data.Error != null || !Array.isArray(data.Data) || data.Data.length !== 1 ||
      (data.Pagination != null && (data.Pagination.HasMore !== false || int(data.Pagination.TotalCount) !== 1))) return false;
  const row = data.Data[0];
  if (!row || int(row.id) !== f.id || int(row.patient_id) !== f.patientId || int(row.branch_id) !== f.branchId ||
      int(row.master_id) !== f.staffId || int(row.rec_status) !== 1 || !coherentJournalWindow(row, display)) return false;
  const services = row.details.filter(d => int(d.detail_status) === 1);
  return services.length === 1 && int(services[0].service_id) === f.serviceId;
}

export function createReadOnlyMyDocMobileProof({
  authorized = false, accessCode, webOrigin, slot, record, subscriberToken,
  fetchImpl, pacer = sharedMyDocPacer, timeoutMs = 10_000,
} = {}) {
  if (authorized !== true || typeof fetchImpl !== 'function' || typeof subscriberToken !== 'string' ||
      !/^[!-~]{8,1024}$/.test(subscriberToken) || subscriberToken === accessCode || !record || !slot ||
      [slot.branch, slot.service].some(v => typeof v !== 'string' || v.includes(subscriberToken)) ||
      !clock(slot.start) || (!clock(slot.end) && slot.end !== '24:00') || typeof pacer?.run !== 'function' ||
      !pos(timeoutMs) || timeoutMs > 12_000 || !['id', 'patientId', 'branchId', 'staffId', 'serviceId'].every(k => pos(record[k]))) {
    throw Error('READBACK_APPROVAL_AND_EXACT_FIXTURE_REQUIRED');
  }
  const { id, patientId, branchId, staffId, serviceId } = record;
  const f = { id, patientId, branchId, staffId, serviceId };
  const { branch, service, date, start, end } = slot;
  const display = { branch, service, date, start, end };
  const q = new URLSearchParams({ id: String(id), patient_id: String(patientId), branch_id: String(branchId),
    master_id: String(staffId), day: date, rec_status: '1' });
  const url = 'https://api.my-doc.kz/api/journal?' + q;

  return createMyDocMobileServer({ enabled: true, mode: 'mydoc-readback', accessCode, webOrigin, slot: display,
    readback: () => withMobileDeadline(timeoutMs, signal => pacer.run(async () => {
      signal.throwIfAborted(); // A queue delay must never cause a late read.
      const envelope = await readMobileEnvelope(fetchImpl, url, {
        method: 'GET', redirect: 'error', signal,
        headers: { Authorization: subscriberToken, Accept: 'application/json' },
      });
      return exactJournal(envelope, f, display);
    })),
  });
}
