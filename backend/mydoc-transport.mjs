// Node-only authenticated transport. No browser entry point; no default fetch.
const ROOT = 'https://api.my-doc.kz';
const ALLOWED = new Map([
  ['/api/branches', 'GET'], ['/api/bookingservices', 'GET'],
  ['/api/bookingstaff', 'GET'], ['/api/bookingavailability', 'GET'],
  ['/api/patientseeing', 'GET'], ['/api/cashboxes', 'GET'],
  ['/api/appointments', 'POST'], ['/api/journal', 'GET'],
]);

export function createServerMyDocTransport({ subscriberToken, fetchImpl, allowApprovedProof = false } = {}) {
  if (typeof fetchImpl !== 'function' ||
      typeof subscriberToken !== 'string' || !/^[!-~]{8,1024}$/.test(subscriberToken)) {
    throw new Error('MYDOC_SERVER_TRANSPORT_NOT_CONFIGURED');
  }
  return async (target, options = {}) => {
    const url = target instanceof URL ? new URL(target.href) : new URL(target);
    const method = options.method ?? 'GET';
    const proof = url.pathname === '/api/appointments' || url.pathname === '/api/journal';
    if (url.origin !== ROOT || url.username || url.password || url.hash ||
        ALLOWED.get(url.pathname) !== method || (proof && allowApprovedProof !== true)) {
      throw new Error('MYDOC_OPERATION_NOT_ENABLED');
    }
    if (url.pathname === '/api/journal' &&
        (!['id','patient_id','branch_id','master_id'].every(k=>/^\d{1,16}$/.test(url.searchParams.get(k)??'')) ||
         url.searchParams.get('rec_status') !== '1' || !/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day')??'') ||
         [...url.searchParams].length !== 6)) {
      throw new Error('MYDOC_JOURNAL_SCOPE_REQUIRED');
    }
    if (method === 'POST' && (url.search || typeof options.body !== 'string')) {
      throw new Error('MYDOC_OPERATION_NOT_ENABLED');
    }
    try {
      return await fetchImpl(url.href,{
        method, redirect:'error', signal:options.signal ?? AbortSignal.timeout(10_000),
        headers:{Accept:'application/json',Authorization:subscriberToken,
          ...(method==='POST'?{'Content-Type':'application/json'}:{})},
        ...(method==='POST'?{body:options.body}:{}),
      });
    } catch { throw new Error('MYDOC_TRANSPORT_FAILED'); }
  };
}
