// Bound the whole operation, including pacing and response consumption. The
// caller must check the signal again before starting a queued operation.
export async function withMobileDeadline(ms, work) {
  const controller = new AbortController();
  let timer;
  try {
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('MOBILE_DEADLINE'));
      }, ms);
    });
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

const maxBytes = 512 * 1024;
const invalid = () => { throw new Error('INVALID_MOBILE_RESPONSE'); };

// Release the shared subscriber queue even if an injected fetch ignores abort.
// Never forward original headers, response URLs or low-level errors to a client.
export async function readMobileEnvelope(fetchImpl, url, init) {
  const { signal } = init;
  signal.throwIfAborted();
  const load = async () => {
    const response = await fetchImpl(url, { ...init, cache: 'no-store', credentials: 'omit' });
    if (signal.aborted || response.status !== 200 || response.redirected || !response.body ||
        (response.url && response.url !== url) ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        Number(response.headers.get('content-length')) > maxBytes) {
      response.body?.cancel().catch(() => {});
      invalid();
    }
    const reader = response.body.getReader();
    const cancel = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      let size = 0;
      const chunks = [];
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { cancel(); invalid(); }
        chunks.push(value);
      }
      signal.throwIfAborted();
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  };
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(new Error('MOBILE_DEADLINE'));
  signal.addEventListener('abort', onAbort, { once: true });
  try { return await Promise.race([load(), aborted.promise]); }
  catch { invalid(); }
  finally { signal.removeEventListener('abort', onAbort); }
}

export const int = value => {
  const v = typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(v) ? v : null;
};

// In both operator modes reject mixed epoch/seconds pairs or service rows
// whose state is missing. The caller still must match the appointment IDs.
export function coherentJournalWindow(row, { date, start, end }) {
  const epoch = time => Date.parse(date + 'T' + time + ':00+05:00') / 1000;
  const d0 = epoch('00:00'), s = epoch(start), e = epoch(end);
  const from = int(row?.timefrom), to = int(row?.timeto);
  return int(row?.day) === d0 && ((from === s && to === e) || (from === s - d0 && to === e - d0)) &&
    Array.isArray(row?.details) && row.details.every(d => [0, 1].includes(int(d?.detail_status)));
}
