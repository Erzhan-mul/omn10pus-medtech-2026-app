// Not mounted by the demo server. Instantiate only in an approved pilot envelope.
// No credential defaults, no reading process.env, no automatic upstream requests.
import { createMyDocGateway, sharedMyDocPacer } from './mydoc-gateway.mjs';
import { createServerMyDocTransport } from './mydoc-transport.mjs';
import { createMyDocBookingProof, BookingProofError } from './mydoc-booking-proof.mjs';

export function createMyDocPilot({
  approveTestRead = false, bookingPermit, bookingClaims,
  allowedBranchIds, subscriberToken, fetchImpl, pacer = sharedMyDocPacer,
} = {}) {
  if (approveTestRead !== true) throw new BookingProofError('TEST_READ_NOT_APPROVED');
  const permit = bookingPermit === undefined ? undefined : structuredClone(bookingPermit);
  const transport = createServerMyDocTransport({
    subscriberToken, fetchImpl, allowApprovedProof:permit !== undefined,
  });
  const directory = createMyDocGateway({ enabled:true, allowedBranchIds, fetchImpl:transport, pacer });
  return Object.freeze({
    directory,
    async confirmOne() {
      // Validate the entire fixture before making even read-only requests.
      const operation = createMyDocBookingProof({
        permit, claims:bookingClaims, fetchImpl:transport, pace:pacer,
        readAvailability:directory.availability,
      });
      // Snapshot to avoid mutating the scoped identifiers across awaits.
      const {branchId,masterId,serviceIds:ids,expectedDurationSeconds} = permit.fixture;
      const serviceIds = [...ids];
      const {services} = await directory.services({branchId});
      const selected = serviceIds.map(id => services.find(s => s.id === id));
      if (!selected.every(Boolean)) throw new BookingProofError('APPROVED_SERVICE_NOT_AVAILABLE');
      const staff = await directory.staff({branchId,serviceIds});
      const clinician = staff.find(s => s.id === masterId);
      if (!clinician || clinician.duration !== expectedDurationSeconds) {
        throw new BookingProofError('APPROVED_STAFF_OR_DURATION_MISMATCH');
      }
      return operation.run();
    },
  });
}
