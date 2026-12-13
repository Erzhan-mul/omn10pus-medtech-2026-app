// Build an iOS-only, static Expo Updates endpoint, not a dev server or an IPA.
// Node >=22.13. Supports opt-in --pilot-origin and --out-dir flags without mutating defaults.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { readFileSync as read, writeFileSync, existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const defaultOut = 'dist-iphone';
const defaultBase = 'https://omn10pus-medtech-demo.vercel.app/ios/';
const sdk = '58.0.0';
const mime = { ttf: 'font/ttf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', js: 'application/javascript', webp: 'image/webp', otf: 'font/otf' };
const hash = (input, algo = 'sha256', encoding = 'hex') => createHash(algo).update(input).digest(encoding);
const jsonFile = file => JSON.parse(read(file, 'utf8'));
const stringify = obj => JSON.stringify(obj, null, 2) + '\n';
const digest = bytes => hash(bytes, 'sha256', 'base64url');
const scriptDir = 'scripts/';
const pageFile = scriptDir + 'iphone-page.html';

export function validatePilotOrigin(value) {
  if (value === undefined || value === '') return '';
  assert.equal(typeof value, 'string', 'Pilot origin must be a string.');
  assert(value.length <= 270 && value === value.trim(), 'Invalid pilot origin length or whitespace.');
  const parts = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/.exec(value.toLowerCase());
  assert(parts, 'Pilot origin must be a canonical origin without path, query or trailing slash.');
  const [, scheme, host, port] = parts;
  assert(host.length <= 253 && (!port || Number(port) <= 65535), 'Invalid pilot origin host or port.');
  assert(!/(^|\.)(my-doc|mydoc)\.kz$/.test(host), 'Never pass a direct MyDoc domain as pilot origin.');
  if (scheme === 'http') {
    assert(host === 'localhost' || host === '127.0.0.1', 'Public pilot origin must use HTTPS.');
  }
  assert(host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)), 'Invalid hostname label.');
  const parsed = new URL(value.toLowerCase());
  assert.equal(parsed.origin, value.toLowerCase(), 'Pilot origin must be canonical lowercase origin.');
  assert.equal(parsed.origin, value, 'Pass canonical lowercase pilot origin.');
  return parsed.origin;
}

export function validateOutDir(value) {
  const dir = value || defaultOut;
  assert.equal(typeof dir, 'string');
  assert(!isAbsolute(dir) && /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(dir), 'Invalid --out-dir path.');
  assert(!dir.split('/').includes('..') && !dir.split('/').includes('.'), 'Unsafe --out-dir path.');
  assert(!['ui', 'assets', 'src', 'backend', 'scripts', 'docs', 'node_modules', '.git'].includes(dir.split('/')[0]),
    'Refusing to use a source directory as --out-dir.');
  return dir;
}

export function parseCliArgs(argv) {
  if (!argv.length) {
    throw new Error('Usage: node scripts/iphone-release.mjs build|check|check-public|fingerprint [--pilot-origin https://...] [--out-dir dir] [https://host/ios/]');
  }
  const action = argv[0];
  let pilotOrigin = '';
  let outDir = defaultOut;
  const positional = [];
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--pilot-origin') {
      assert(i + 1 < argv.length, 'Missing value after --pilot-origin');
      pilotOrigin = validatePilotOrigin(argv[++i]);
    } else if (arg.startsWith('--pilot-origin=')) {
      pilotOrigin = validatePilotOrigin(arg.slice('--pilot-origin='.length));
    } else if (arg === '--out-dir') {
      assert(i + 1 < argv.length, 'Missing value after --out-dir');
      outDir = validateOutDir(argv[++i]);
    } else if (arg.startsWith('--out-dir=')) {
      outDir = validateOutDir(arg.slice('--out-dir='.length));
    } else if (arg.startsWith('-')) {
      throw new Error('Unknown flag: ' + arg);
    } else {
      positional.push(arg);
    }
  }
  assert(positional.length <= 1, 'Too many positional arguments.');
  return { action, address: positional[0], pilotOrigin, outDir };
}

function endpoint(input) {
  const base = new URL(input || defaultBase);
  assert.match(base.href, /^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/[a-zA-Z0-9_-]+)+\/$/, 'Use a public HTTPS prefix ending with /, without a key or query.');
  assert.equal(base.href, input || defaultBase, 'Pass a canonical HTTPS prefix.');
  return base;
}

// Match the Android release fingerprint. All bytes included, no line-ending conversion.
export function snapshot() {
  const files = ['App.tsx','index.ts','api.ts','visit-status.ts','app.json','package.json','package-lock.json','tsconfig.json'];
  function collect(rel) {
    const stat = lstatSync(rel);
    assert(!stat.isSymbolicLink(), 'Unexpected symlink: ' + rel);
    if (stat.isDirectory()) {
      for (const name of readdirSync(rel)) collect(rel + '/' + name);
    } else {
      assert(stat.isFile() && !/[\r\n\\]/.test(rel));
      files.push(rel);
    }
  }
  for (const directory of ['ui','assets','src']) if (existsSync(directory)) collect(directory);
  files.sort((a,b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const name of files) assert(lstatSync(name).isFile());
  const mobile = hash(files.map(name => hash(read(name)) + '  ' + name + '\n').join(''));
  return { mobile, files };
}

function gitCommit(files) {
  if (!existsSync('.git')) return null; // Source ZIP: never claim an unrelated checkout.
  const git = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  const head = git(['rev-parse','HEAD']);
  assert.match(head, /^[0-9a-f]{40}$/);
  const names = git(['-c','core.quotepath=false','ls-files','--',...files]).split('\n');
  assert.deepEqual(names.sort(), [...files].sort(), 'Untracked mobile files: commit or build a source ZIP snapshot.');
  assert.equal(git(['status','--porcelain','--untracked-files=all','--',...files,'ui','assets','src']), '', 'Commit the candidate before assigning a Git SHA.');
  return head;
}

function stableID(input) {
  const bytes = Buffer.from(hash(input).slice(0,32), 'hex');
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
}

function config(base) {
  const prefix = base.pathname.slice(0,-1);
  const entry = (source, values) => ({
    source: prefix + source,
    headers: Object.entries(values).map(([key, value]) => ({ key, value })),
  });
  return { headers: [
    entry('/:path*', { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }),
    entry('/:revision/manifest.json', {
      'Expo-Protocol-Version': '1', 'Expo-SFV-Version': '0',
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=0, must-revalidate',
    }),
    entry('/:revision/files/:path*', { 'Cache-Control': 'public, max-age=31536000, immutable' }),
    entry('/release.json', { 'Cache-Control': 'private, max-age=0, must-revalidate' }),
  ]};
}

function checkJS(bytes, pilotOrigin = '') {
  const js = new TextDecoder('utf8', { fatal: true }).decode(bytes);
  assert.match(js.slice(0,1024), /__DEV__\s*=\s*false/);
  assert.doesNotMatch(js, /sourceMappingURL=|https?:\/\/(?:[a-z\d-]+\.)*my-?doc\.kz\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i);
  if (pilotOrigin) {
    assert(js.includes(pilotOrigin), 'Expected pilotOrigin to be embedded in iOS JS bundle.');
  }
  new Script(js, { filename: 'ios-bundle.js' }); // Parse only, no evaluation.
  return js;
}

function qrSvg(toQR, content) {
  const qr = toQR(content, 0);
  const side = Math.sqrt(qr.length);
  assert(Number.isInteger(side));
  const pixels = Array.from(qr, (on,i) => on ? 'M' + (i % side) + ' ' + Math.floor(i/side) + 'h1v1h-1z' : '').join('');
  return '<svg role="img" aria-label="QR-код этой страницы на iPhone" viewBox="-4 -4 ' + (side+8) + ' ' + (side+8) + '" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect x="-4" y="-4" width="100%" height="100%" fill="white"/><path fill="#111d32" d="' + pixels + '"/></svg>';
}

async function build(base, { outDir = defaultOut, pilotOrigin = '' } = {}) {
  assert(!existsSync(outDir), 'Output exists (' + outDir + '). Keep pinned files unchanged; build in a clean output dir.');
  const {mobile,files} = snapshot();
  const git = gitCommit(files);
  const pkg = jsonFile('package.json');
  const installed = jsonFile('node_modules/expo/package.json').version;
  assert.equal(installed, pkg.dependencies.expo);
  assert.match(installed, /^58\./);
  assert.equal(installed, jsonFile('package-lock.json').packages['node_modules/expo'].version);
  assert.equal(pkg.main, 'index.ts');
  const app = jsonFile('app.json').expo;
  assert(app.platforms.includes('ios'));
  if (app.sdkVersion) assert.equal(app.sdkVersion, sdk);
  const {toQR} = await import('toqr'); // Pinned Expo CLI dependency in package-lock.
  const temp = mkdtempSync('dist-iphone-work-');
  const metro = join(temp,'metro');
  const site = join(temp,'site');
  function put(path, contents) {
    const target = join(site, path.replace(/^\//,''));
    assert(!relative(site,target).startsWith('..'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents, { flag: 'wx' });
  }
  const env = { ...process.env, EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', CI: '1', NODE_ENV: 'production' };
  for (const key of Object.keys(env)) if (/^(EXPO_PUBLIC_|MYDOC_|EXPO_TOKEN$|EXPO_NO_CLIENT_ENV_VARS$)/.test(key)) delete env[key];
  env.EXPO_PUBLIC_DEMO_URL = '';
  env.EXPO_PUBLIC_MYDOC_PILOT_ORIGIN = pilotOrigin;
  execFileSync(process.execPath, ['node_modules/expo/bin/cli', 'export', '--platform','ios','--no-bytecode','--max-workers','2','--output-dir',metro], { env, stdio: 'inherit' });
  assert.equal(snapshot().mobile, mobile, 'Source changed while bundling.');
  const { bundle, assets } = jsonFile(join(metro,'metadata.json')).fileMetadata.ios;
  assert.match(bundle, /^_expo\/static\/js\/ios\/[\w.-]+\.js$/);
  const bytes = read(join(metro,bundle));
  const js = checkJS(bytes, pilotOrigin);
  const template = read(pageFile, 'utf8');
  const sourceTime = git ? Number(execFileSync('git',['show','-s','--format=%ct','HEAD'],{encoding:'utf8'}).trim()) : Math.floor(Math.max(...files.map(f => lstatSync(f).mtimeMs))/1000);
  const createdAt = new Date(Number(process.env.SOURCE_DATE_EPOCH || sourceTime) * 1000).toISOString();
  const revisionInput = pilotOrigin
    ? [base.href, mobile, git, createdAt, hash(bytes), hash(template), hash(read(scriptDir+'iphone-release.mjs')), pilotOrigin]
    : [base.href, mobile, git, createdAt, hash(bytes), hash(template), hash(read(scriptDir+'iphone-release.mjs'))];
  const revision = hash(JSON.stringify(revisionInput)).slice(0,20);
  const pin = new URL(revision + '/',base);
  const deep = new URL('manifest.json',pin).href.replace(/^https:/,'exps:');
  const publicFile = (data,ext,isLaunch = false) => {
    assert(Object.hasOwn(mime,ext), 'Unknown asset: ' + ext);
    const key = hash(data,'md5');
    const file = 'files/' + key + '.' + ext;
    put(pin.pathname + file, data);
    const info = { key, hash: digest(data), contentType: mime[ext], url: new URL(file,pin).href };
    return isLaunch ? info : { ...info, fileExtension: '.' + ext };
  };
  const launchAsset = publicFile(bytes, 'js', true);
  const resources = assets.map(({path,ext}) => {
    assert.match(path, /^assets\/[a-f0-9]{32}$/);
    const resource = publicFile(read(join(metro,path)),ext);
    assert.equal('assets/' + resource.key,path);
    assert(js.includes(resource.key), 'Asset not in Metro bundle: ' + path);
    return resource;
  });
  const prefix = base.pathname;

  const info = {
    mobile, git, revision, sdk, createdAt,
    page: pin.href, launch: deep, bundle: hash(bytes),
    pilotOrigin: pilotOrigin || null,
    lock: hash(read('package-lock.json')), status: 'experimental-device-proof-required',
  };
  const manifest = {
    id: stableID(pin.href), createdAt, runtimeVersion:'exposdk:' + sdk,
    launchAsset, assets: resources, metadata: { mobile },
    extra: {
      scopeKey:pin.href,
      expoClient: { name: app.name, slug: app.slug, version: app.version, sdkVersion: sdk,
        platforms:['ios'], userInterfaceStyle:'light', orientation:app.orientation },
      release: { mobile, git, revision },
    },
  };
  const artwork = resources.find(a => a.key === hash(read('assets/studio-glass.jpg'),'md5'));
  assert(artwork);
  let page = template.replaceAll('@@OPEN@@',deep).replaceAll('@@PIN@@',pin.pathname)
    .replaceAll('@@IMAGE@@',new URL(artwork.url).pathname)
    .replaceAll('@@SOURCE@@',mobile.slice(0,12)).replaceAll('@@QR@@',qrSvg(toQR,pin.href));
  if (pilotOrigin) {
    page = page.replace(
      'Только учебные данные. В клинику ничего не отправляется.',
      'Учебные роли на устройстве + чтение живого тестового каталога MyDoc API через защищённый шлюз.',
    );
  }
  put(prefix+'index.html',page);
  put(pin.pathname + 'index.html',page);
  put(prefix + 'release.json',stringify(info));
  put(pin.pathname + 'release.json',stringify(info));
  put(pin.pathname + 'manifest.json',stringify(manifest));
  put(pin.pathname + 'Inter-OFL.txt',read('node_modules/@expo-google-fonts/inter/LICENSE_FONT'));
  put('vercel.json',stringify(config(base)));
  renameSync(site,outDir);
  console.log('Prepared locally (not deployed, not on-device verified):', stringify(info));
}

function fixture(base, outDir) {
  const rules = jsonFile(join(outDir,'vercel.json'));
  assert.deepEqual(rules,config(base),'Unexpected deployment headers.');
  const hostBase = resolve(outDir);
  return createServer((req,res) => {
    try {
      let path = new URL(req.url,'http://127.0.0.1').pathname;
      assert(path.startsWith(base.pathname));
      assert(/^\/[a-z\d._/-]+$/i.test(path));
      if (path.endsWith('/')) path += 'index.html';
      const target = resolve(hostBase,'.'+path);
      assert(!relative(hostBase,target).startsWith('..') && lstatSync(target).isFile());
      const ext = path.split('.').pop();
      res.setHeader('content-type', mime[ext] || ({ html:'text/html; charset=utf-8',json:'application/json',txt:'text/plain' })[ext] || 'application/octet-stream');
      for (const {source,headers} of rules.headers) {
        const pattern = source.replaceAll('.','\\.').replace(':revision','[^/]+').replace(':path*','.*');
        if (new RegExp('^'+pattern+'$').test(path)) for (const {key,value} of headers) res.setHeader(key,value);
      }
      res.end(read(target));
    } catch { res.writeHead(404).end(); }
  });
}

async function verify(base, published, { outDir = defaultOut, pilotOrigin = '' } = {}) {
  const info = jsonFile(join(outDir, base.pathname, 'release.json'));
  assert.match(info.revision,/^[0-9a-f]{20}$/);
  const pin = new URL(info.revision + '/',base);
  const manifestURL = new URL('manifest.json',pin);
  assert.equal(info.page,pin.href);
  assert.equal(info.launch,manifestURL.href.replace(/^https:/,'exps:'));
  assert.equal(info.mobile,snapshot().mobile,'The iOS package has different mobile sources. Rebuild before shipping.');
  assert.equal(info.lock,hash(read('package-lock.json')));
  assert.equal(info.pilotOrigin ?? null, pilotOrigin || null, 'Pilot origin mismatch in release.json.');
  if (info.git) assert.equal(info.git,gitCommit(snapshot().files));
  const server = published ? null : fixture(base, outDir);
  const results = [];
  try {
    if (server) {
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
    }
    async function get(url, options = {}) {
      assert.equal(url.origin,base.origin);
      assert.equal(url.pathname.startsWith(base.pathname), true);
      assert(!url.search && !url.hash && !url.username && !url.password);
      const target = server ? 'http://127.0.0.1:' + server.address().port + url.pathname : url.href;
      const response = await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(20000),headers:options.headers || {}});
      if (options.index && [301,302,307,308].includes(response.status) && url.pathname.endsWith('/')) {
        const next = new URL(response.headers.get('location'),url);
        assert.equal(next.href, url.href.slice(0,-1), 'Only a canonical slash redirect is expected.');
        return get(next,{...options,index:false});
      }
      assert.equal(response.status,200,'HTTP ' + response.status + ': ' + url.pathname);
      const headers = response.headers;
      assert.equal(headers.get('access-control-allow-origin'),'*','CORS header missing: ' + url.pathname);
      const body = Buffer.from(await response.arrayBuffer());
      const type = headers.get('content-type')?.split(';')[0];
      if (options.type === mime.js) assert([mime.js,'text/javascript'].includes(type), 'Wrong JS MIME');
      else assert.equal(type,options.type,'MIME mismatch: '+url.pathname);
      let local = url.pathname;
      if (options.type === 'text/html') local = local.replace(/\/?$/,'/index.html');
      assert.equal(hash(body),hash(read(join(outDir,local))), 'Host bytes changed: ' + local);
      results.push({path:url.pathname,status:response.status,bytes:body.length,type});
      return {headers,body};
    }
    const page = (await get(pin,{type:'text/html',index:true})).body.toString();
    assert(page.includes('href="' + info.launch + '"') && page.includes(info.mobile.slice(0,12)) && !page.includes('@@'));
    assert(!/<script\b|<iframe\b|<form\b/i.test(page));
    await get(new URL('release.json',pin),{type:'application/json'});
    await get(new URL('Inter-OFL.txt',pin),{type:'text/plain'});
    const version = 'exposdk:' + sdk;
    const {headers,body} = await get(manifestURL,{type:'application/json',headers:{
      Accept:'multipart/mixed,application/expo+json,application/json',
      'Expo-Platform':'ios','Expo-Runtime-Version':version,'Expo-Protocol-Version':'1','Expo-SFV-Version':'0',
    }});
    assert.equal(headers.get('expo-protocol-version'),'1');
    assert.equal(headers.get('expo-sfv-version'),'0');
    assert.match(headers.get('cache-control') || '',/max-age=0\b|no-store|no-cache/);
    const m = JSON.parse(body);
    assert.equal(m.id,stableID(pin.href));
    assert.equal(m.createdAt,info.createdAt);
    assert.equal(m.runtimeVersion,version);
    assert.equal(m.extra.expoClient.sdkVersion,sdk);
    assert.deepEqual(m.extra.expoClient.platforms,['ios']);
    assert.equal(m.extra.scopeKey,pin.href);
    assert(!m.extra.expoGo && !m.extra.eas && !('isVerified' in m));
    assert.equal(m.metadata.mobile,info.mobile);
    assert.deepEqual(m.extra.release,{mobile:info.mobile,git:info.git,revision:info.revision});
    const resources = [m.launchAsset,...m.assets];
    assert.equal(resources.length,new Set(resources.map(a=>a.key)).size);
    let parsed;
    for (const asset of resources) {
      const ext = asset === m.launchAsset ? 'js' : asset.fileExtension.slice(1);
      assert(Object.hasOwn(mime,ext));
      assert.match(asset.key,/^[a-f\d]{32}$/);
      assert.equal(asset.contentType,mime[ext]);
      assert.equal(asset.url,new URL('files/'+asset.key+'.'+ext,pin).href);
      const fetched = await get(new URL(asset.url),{type:mime[ext]});
      assert.match(fetched.headers.get('cache-control')||'',/immutable\b/);
      assert.equal(hash(fetched.body,'md5'),asset.key);
      assert.equal(digest(fetched.body),asset.hash);
      if (asset === m.launchAsset) {
        assert.equal(hash(fetched.body),info.bundle);
        parsed = checkJS(fetched.body, pilotOrigin);
      } else assert(parsed.includes(asset.key),'iOS bundle does not reference asset ' + asset.key);
    }
    assert.equal(m.assets.filter(asset => asset.fileExtension === '.ttf').length,4);
    assert(m.assets.some(asset => page.includes(new URL(asset.url).pathname)));
    console.log(stringify({
      test:published ? 'public HTTPS' : 'local HTTP with generated header rules',
      mobile:info.mobile, release:info.revision, git:info.git, bundle:info.bundle,
      pilotOrigin:info.pilotOrigin, sdk,
      files:results, result:'PASS HTTP and asset integrity only', physicalIPhone:'NOT TESTED',
    }));
  } finally { if (server) server.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { action, address, pilotOrigin, outDir } = parseCliArgs(process.argv.slice(2));
  switch (action) {
    case 'build': await build(endpoint(address), { outDir, pilotOrigin }); break;
    case 'check': await verify(endpoint(address), false, { outDir, pilotOrigin }); break;
    case 'check-public': await verify(endpoint(address), true, { outDir, pilotOrigin }); break;
    case 'fingerprint': console.log(snapshot().mobile); break;
    default: throw new Error('Usage: node scripts/iphone-release.mjs build|check|check-public|fingerprint [--pilot-origin https://...] [--out-dir dir] [https://host/ios/]');
  }
}
