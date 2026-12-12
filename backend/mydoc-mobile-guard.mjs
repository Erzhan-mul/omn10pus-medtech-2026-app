// This module never chooses a patient, fetches a credential or opens a listener.
// The host must supply a NEW, short-lived grant, its protected persistent
// directory, the exact synthetic fixture and a server-side transport.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { BookingProofError, createMyDocBookingProof } from './mydoc-booking-proof.mjs';
import { sharedMyDocPacer } from './mydoc-gateway.mjs';
import { createMyDocPilot } from './mydoc-pilot.mjs';
import { coherentJournalWindow, readMobileEnvelope, withMobileDeadline } from './mydoc-mobile-response.mjs';

const fail = code => { throw new BookingProofError(code); };
const ledgerError = () => fail('PRIVATE_LEDGER_REQUIRED');
const badGrant = () => fail('FRESH_AUTHORIZED_TEST_PERMIT_REQUIRED');

function directoryIdentity(dir) {
  try {
    if (typeof dir !== 'string' || !isAbsolute(dir) || resolve(dir) !== realpathSync(dir)) ledgerError();
    const d = lstatSync(dir);
    if (!d.isDirectory() || d.uid !== process.getuid() || (d.mode & 0o777) !== 0o700) ledgerError();
    return d.dev + ':' + d.ino;
  } catch { ledgerError(); }
}

// Exclusive creation, synced before dispatch. Never remove a claim on failure.
// All names are opaque. No card, service, timestamp, URL or token in the ledger.
function createOnce(dir, name, bytes) {
  let file;
  try {
    try { file = openSync(join(dir, name), 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    if (bytes) writeFileSync(file, bytes);
    fsyncSync(file);
  } finally {
    if (file !== undefined) closeSync(file);
  }
  const directory = openSync(dir, 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
  return true;
}

function ledger(dir, permit) {
  const identity = directoryIdentity(dir);
  const ensureDirectory = () => { if (directoryIdentity(dir) !== identity) ledgerError(); };
  const saltName = '.mobile-slot-key-v1';
  const saltPath = join(dir, saltName);
  const saltIdentity = () => {
    const stat = lstatSync(saltPath);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size !== 32) ledgerError();
    return stat.dev + ':' + stat.ino + ':' + stat.ctimeMs;
  };
  let slotKey, saltId;
  try {
    // Never invent a replacement salt in an existing ledger.
    if (!lstatSync(saltPath, { throwIfNoEntry: false })) {
      const files = readdirSync(dir);
      if (files.length && !files.includes(saltName)) ledgerError();
      createOnce(dir, saltName, randomBytes(32));
    }
    saltId = saltIdentity();
    const f = permit.fixture;
    // Block a second grant ID accidentally assigned to the same appointment.
    slotKey = createHmac('sha256', readFileSync(saltPath))
      .update(JSON.stringify(['mobile-v1', f.syntheticPatientId, f.branchId, f.masterId, f.date, f.time]))
      .digest('hex');
  } catch { ledgerError(); }
  // Same key as mydoc-booking-proof so earlier attempts in this ledger count.
  const permitKey = createHash('sha256').update(JSON.stringify(['mydoc-booking-permit-v1', permit.id])).digest('hex');
  const used = () => {
    ensureDirectory();
    if (saltIdentity() !== saltId) ledgerError();
    return [permitKey, slotKey].some(k => !!lstatSync(join(dir, k), { throwIfNoEntry: false }));
  };
  return {
    used,
    async take(key) {
      if (key !== permitKey) fail('INVALID_CLAIM_KEY');
      try {
        return !used() && createOnce(dir, permitKey) && createOnce(dir, slotKey);
      } catch { fail('LEDGER_NOT_WRITABLE'); }
    },
  };
}

export function createMobilePermitGuard({ authorization, config, accessCode, slot }) {
  const { approvedAt, expiresAt, permitId, scopedJournalReadApproved } = authorization ?? {};
  const { subscriberToken, fetchImpl, ledgerDirectory, pacer = sharedMyDocPacer } = config ?? {};
  const permit = structuredClone(config?.bookingPermit);
  const f = permit?.fixture;
  const startsAt = Date.parse(f?.date + 'T' + f?.time + ':00+05:00');
  const inWindow = () => {
    const now = Date.now();
    return now >= approvedAt && now < expiresAt && now < startsAt;
  };
  if (authorization?.freshBookingApproved !== true || authorization.externalNotificationsCleared !== true ||
      scopedJournalReadApproved !== true || !permit || permitId !== permit.id || config.bookingClaims !== undefined ||
      !Number.isSafeInteger(approvedAt) || !Number.isSafeInteger(expiresAt) ||
      expiresAt - approvedAt > 15 * 60_000 || !inWindow() || f.expectedDurationSeconds % 60 !== 0 ||
      typeof fetchImpl !== 'function' || typeof subscriberToken !== 'string' || subscriberToken === accessCode ||
      [slot?.branch, slot?.service].some(v => typeof v !== 'string' || v.includes(subscriberToken)) ||
      !Array.isArray(config.allowedBranchIds) || !config.allowedBranchIds.includes(f.branchId)) badGrant();

  const window = { date: slot.date, start: slot.start, end: slot.end };
  let active;
  const guardedFetch = async (url, init) => {
    if (!active || active.aborted || !inWindow()) badGrant();
    const envelope = await readMobileEnvelope(fetchImpl, url, { ...init, signal: AbortSignal.any([active, init.signal]) });
    if (init.method === 'POST' && envelope?.IsSuccess === false && envelope.Data != null) {
      fail('BOOKING_OUTCOME_UNCONFIRMED');
    }
    if (new URL(url).pathname === '/api/journal' && !coherentJournalWindow(envelope?.Data?.[0], window)) {
      fail('JOURNAL_READBACK_UNCONFIRMED');
    }
    return Response.json(envelope);
  };
  // Validate the full fixture before the first remote read or local claim.
  const bookingClaims = { take: key => {
    if (!active || active.aborted || !inWindow()) badGrant();
    return claims.take(key);
  } };
  const pilot = createMyDocPilot({ approveTestRead: true, allowedBranchIds: [f.branchId],
    bookingPermit: permit, bookingClaims, fetchImpl: guardedFetch, subscriberToken, pacer });
  createMyDocBookingProof({ permit, fetchImpl: guardedFetch, pace: pacer, claims: bookingClaims,
    readAvailability: pilot.directory.availability });
  const claims = ledger(ledgerDirectory, permit);

  return {
    readiness() {
      // A claim is an attempt, NOT evidence of success. Never offer a retry
      // after a crash, a misconfigured ledger or a concurrent process.
      if (claims.used()) return 'uncertain';
      return inWindow() ? 'ready' : 'blocked';
    },
    confirmOne: () => withMobileDeadline(58_000, async signal => {
      if (active || claims.used()) fail('ATTEMPT_ALREADY_CLAIMED');
      active = signal;
      return pilot.confirmOne();
    }),
  };
}
