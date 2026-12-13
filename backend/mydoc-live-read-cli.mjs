// Production CLI entrypoint for the single-instance MyDoc live-read gateway.
// Usage: node backend/mydoc-live-read-cli.mjs --live-read --public-test-catalog
import { fileURLToPath } from 'node:url';
import { createMyDocLiveReadServer, parseAllowedBranchIds } from './mydoc-live-read.mjs';

function parseJsonEnv(name) {
  const raw = process.env[name];
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`INVALID_JSON_ENV_${name}`);
  }
}

export function buildServerFromEnv(argv = process.argv.slice(2), env = process.env) {
  const flags = new Set(argv);
  const unknown = argv.filter(arg => !['--live-read', '--public-test-catalog', '--enable-controlled-write'].includes(arg));
  if (unknown.length > 0) {
    throw new Error('UNSUPPORTED_CLI_FLAGS');
  }
  if (!flags.has('--live-read')) {
    throw new Error('LIVE_READ_FLAG_REQUIRED');
  }
  const publicCatalog = flags.has('--public-test-catalog') && env.MYDOC_ALLOW_PUBLIC_TEST_CATALOG === '1';
  if (!publicCatalog) {
    throw new Error('PUBLIC_TEST_CATALOG_OPT_IN_REQUIRED');
  }

  const host = env.HOST?.trim() || '127.0.0.1';
  const port = Number(env.PORT ?? 18874);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('INVALID_PORT');
  }

  const allowedBranchIds = parseAllowedBranchIds(env.MYDOC_ALLOWED_BRANCH_IDS ?? '');
  const subscriberToken = env.MYDOC_SUBSCRIBER_TOKEN ?? '';
  const corsOrigin = env.MYDOC_CORS_ORIGIN?.trim() || '*';
  const webOrigin = env.MYDOC_PILOT_WEB_ORIGIN?.trim() || undefined;
  const syncStatePath = env.OMN10PUS_SYNC_STATE_PATH?.trim() || null;

  let readback = null;
  if (env.MYDOC_ENABLE_READBACK === '1') {
    const slot = parseJsonEnv('MYDOC_READBACK_SLOT_JSON');
    const record = parseJsonEnv('MYDOC_READBACK_RECORD_JSON');
    readback = {
      enabled: true,
      accessCode: env.MYDOC_READBACK_ACCESS_CODE ?? '',
      webOrigin,
      slot,
      record,
    };
  }

  let controlledWrite = null;
  if (flags.has('--enable-controlled-write') && env.MYDOC_ENABLE_CONTROLLED_WRITE === '1') {
    const slot = parseJsonEnv('MYDOC_WRITE_SLOT_JSON');
    const bookingPermit = parseJsonEnv('MYDOC_WRITE_PERMIT_JSON');
    const authorization = parseJsonEnv('MYDOC_WRITE_AUTH_JSON');
    controlledWrite = {
      enabled: true,
      accessCode: env.MYDOC_WRITE_ACCESS_CODE ?? '',
      webOrigin,
      slot,
      bookingPermit,
      authorization,
      ledgerDirectory: env.MYDOC_WRITE_LEDGER_DIR ?? '',
    };
  }

  const server = createMyDocLiveReadServer({
    liveRead: true,
    publicTestCatalog: true,
    subscriberToken,
    allowedBranchIds,
    corsOrigin,
    readback,
    controlledWrite,
    syncStatePath,
  });

  return {
    server,
    host,
    port,
    meta: {
      allowedBranchIds,
      publicTestCatalog: true,
      readbackEnabled: Boolean(readback),
      writeEnabled: Boolean(controlledWrite),
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server, host, port, meta } = buildServerFromEnv();
  server.listen(port, host, () => {
    console.info(JSON.stringify({
      event: 'mydoc_live_gateway_listening',
      host,
      port,
      branches: meta.allowedBranchIds,
      publicTestCatalog: meta.publicTestCatalog,
      readbackEnabled: meta.readbackEnabled,
      writeEnabled: meta.writeEnabled,
    }));
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
