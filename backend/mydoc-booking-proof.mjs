// Server-only proof harness for one organizer-designated synthetic visit.
// Intentionally has no CLI, environment loading, or default network transport.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const BASE = 'https://api.my-doc.kz/api/';
const isId = x => Number.isSafeInteger(x) && x > 0;
const integerField = x => {
  const v=typeof x==='string' && /^\d{1,16}$/.test(x) ? Number(x) : x;
  return Number.isSafeInteger(v) ? v : null;
};
const journalTimeMatches = (v, epoch, dateStart) => {
  const value = integerField(v);
  return value === epoch || value === epoch-dateStart;
};
const FIELDS = ['branchId','masterId','serviceIds','date','time','countryId','sourceId','syntheticPatientId','expectedDurationSeconds'];
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
const validTime = s => typeof s === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);

export class BookingProofError extends Error {
  constructor(code) {
    super(code);
    this.name = 'BookingProofError';
    this.code = code;
  }
}
const fail = code => { throw new BookingProofError(code); };

// Use the same private persistent directory across restarts and backend processes.
// A claim is consumed even if the request was interrupted; never release automatically.
export function createLocalBookingClaims(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) fail('PRIVATE_LEDGER_REQUIRED');
  return Object.freeze({
    async take(key) {
      if (!/^[a-f0-9]{64}$/.test(key)) fail('INVALID_CLAIM_KEY');
      let file;
      try {
        file = await open(join(directory, key), 'wx', 0o600);
        await file.close();
        return true;
      } catch (error) {
        if (error?.code === 'EEXIST') return false;
        fail('LEDGER_NOT_WRITABLE');
      }
    },
  });
}

export function createMyDocBookingProof({ permit, fetchImpl, pace, claims, readAvailability } = {}) {
  // The operator must explicitly confirm that this fixture and this operation were approved.
  if (!permit || typeof permit.id !== 'string' || !/^[a-zA-Z0-9_-]{12,128}$/.test(permit.id)) {
    fail('TEST_BOOKING_NOT_APPROVED');
  }
  const { fixture } = permit;
  if (!fixture || Object.keys(fixture).length !== FIELDS.length || FIELDS.some(k => !Object.hasOwn(fixture,k)) ||
    !['branchId','masterId','countryId','sourceId','syntheticPatientId'].every(k => isId(fixture[k])) ||
    !Array.isArray(fixture.serviceIds) || !fixture.serviceIds.length || fixture.serviceIds.length > 20 ||
    !fixture.serviceIds.every(isId) || new Set(fixture.serviceIds).size !== fixture.serviceIds.length ||
    !validDate(fixture.date) || !validTime(fixture.time) ||
    !isId(fixture.expectedDurationSeconds) || fixture.expectedDurationSeconds > 86400) fail('INVALID_SYNTHETIC_FIXTURE');
  if (typeof fetchImpl !== 'function' || typeof pace?.run !== 'function' || typeof claims?.take !== 'function' ||
      typeof readAvailability !== 'function') fail('SERVER_DEPENDENCY_REQUIRED');
  const f = { ...fixture, serviceIds:[...fixture.serviceIds] };
  const key = createHash('sha256').update(JSON.stringify(['mydoc-booking-permit-v1',permit.id])).digest('hex');
  // MyDoc booking day and local time are UTC+05:00 according to v1.1.0.
  const startSeconds = Date.parse(f.date+'T'+f.time+':00+05:00') / 1000;
  const daySeconds = Date.parse(f.date+'T00:00:00+05:00') / 1000;
  const slotSeconds = startSeconds - daySeconds;
  const endSeconds = startSeconds+f.expectedDurationSeconds;
  if (slotSeconds+f.expectedDurationSeconds > 86400) fail('INVALID_SYNTHETIC_FIXTURE');
  const endClock = Math.floor((endSeconds-daySeconds)/3600).toString().padStart(2,'0')+':'+
    (Math.floor((endSeconds-daySeconds)/60)%60).toString().padStart(2,'0');
  const payload = {
    branch_id:f.branchId, master_id:f.masterId, service_ids:f.serviceIds.join(','), day:f.date,
    time_from:f.time, country_id:f.countryId, source:f.sourceId, cl_id:f.syntheticPatientId,
  };
  const sameServices = list => Array.isArray(list) && list.length === f.serviceIds.length &&
    new Set(list).size === list.length && list.every(id => f.serviceIds.includes(id));
  async function request(url, init) {
    return pace.run(async () => {
      try {
        const response = await fetchImpl(url, {...init, redirect:'error', signal:AbortSignal.timeout(10_000)});
        if (response.status !== 200 || response.redirected === true || !response.body ||
            response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return {};
        let bytes = 0; const chunks = [];
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 512*1024) return {};
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return {}; }
    });
  }
  return Object.freeze({
    // No client payload is accepted; only the server-approved fixture can be used.
    async run() {
      const available = await readAvailability({
        branchId:f.branchId, staffId:f.masterId, serviceIds:[...f.serviceIds], date:f.date
      });
      // Windows describe ranges, not a list of exact starts. Require the designated
      // fixture at the start of a returned window rather than deriving unapproved steps.
      if (available?.date !== f.date || available.master_id !== f.masterId ||
          !sameServices(available.service_ids) ||
          !Number.isSafeInteger(available.min_duration) || available.min_duration < 1 ||
          f.expectedDurationSeconds < available.min_duration ||
          !Array.isArray(available.slots) || !available.slots.some(s =>
            s?.from_time === f.time && s.from === slotSeconds && s.to <= 86400 && s.to >= slotSeconds + f.expectedDurationSeconds)) {
        fail('APPROVED_SLOT_NOT_AVAILABLE');
      }
      if (!(await claims.take(key))) fail('ATTEMPT_ALREADY_CLAIMED');
      const receipt = await request(BASE+'appointments', {
        method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(payload),
      });
      if (receipt?.IsSuccess === false) fail('MYDOC_BOOKING_REJECTED');
      const r = receipt?.Data;
      if (receipt?.IsSuccess !== true || !isId(integerField(r?.id)) || r.day !== f.date || r.time_from !== f.time ||
          integerField(r.master_id) !== f.masterId || integerField(r.patient_id) !== f.syntheticPatientId ||
          !(r.is_new_patient === false || integerField(r.is_new_patient) === 0) ||
          integerField(r.duration) !== f.expectedDurationSeconds || r.time_to !== endClock || receipt.Error != null) {
        fail('BOOKING_OUTCOME_UNCONFIRMED');
      }
      // Fully scoped readback; never request the entire journal. Discard any
      // unexpected records instead of searching through a broad response.
      const bookingId = integerField(r.id);
    const query = new URLSearchParams({
        id:String(bookingId), patient_id:String(f.syntheticPatientId), branch_id:String(f.branchId),
        master_id:String(f.masterId), day:f.date, rec_status:'1',
      });
      const journal = await request(BASE+'journal?'+query, {method:'GET',headers:{Accept:'application/json'}});
      const rows = journal?.Data;
      const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
      if (journal?.IsSuccess !== true || journal.Error != null ||
          (journal.Pagination != null && (journal.Pagination.HasMore !== false || integerField(journal.Pagination.TotalCount) !== 1)) ||
          !row || integerField(row.id) !== bookingId || integerField(row.patient_id) !== f.syntheticPatientId ||
          integerField(row.branch_id) !== f.branchId || integerField(row.master_id) !== f.masterId || integerField(row.rec_status) !== 1 ||
          integerField(row.day) !== daySeconds || !journalTimeMatches(row.timefrom,startSeconds,daySeconds) ||
          !journalTimeMatches(row.timeto,endSeconds,daySeconds) ||
          !sameServices(Array.isArray(row.details) ? row.details.filter(d=>integerField(d?.detail_status)===1).map(d=>integerField(d.service_id)) : null)) {
        fail('JOURNAL_READBACK_UNCONFIRMED');
      }
      // No patient number, token, notes or original response in any returned value or error.
      return Object.freeze({status:'verified', bookingId, date:f.date, time:f.time});
    },
  });
}
