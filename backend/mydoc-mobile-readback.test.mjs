import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createReadOnlyMyDocMobileProof} from './mydoc-mobile-readback.mjs';
const code='fixture_readback_operator_pass';
const slot={branch:'Учебный филиал',service:'Учебная услуга',date:'2030-06-03',start:'09:00',end:'09:30'};
const ref={id:5001,patientId:5002,branchId:5003,staffId:5004,serviceId:5005};
const row={id:5001,patient_id:5002,branch_id:5003,master_id:5004,rec_status:1,day:Date.parse(slot.date+'T00:00:00+05:00')/1000,
  timefrom:32400,timeto:34200,details:[{service_id:5005,detail_status:1}],token:'do-not-return'};
const envelope=Data=>Response.json({IsSuccess:true,Error:null,Data});
async function setup(t,fetchImpl,options={}){
  const server=createReadOnlyMyDocMobileProof({authorized:true,accessCode:code,slot,record:ref,
    subscriberToken:'example-not-real-token',fetchImpl,pacer:{run:f=>f()},...options});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections()}));
  return (route, method='GET', auth=code)=>fetch('http://127.0.0.1:'+server.address().port+route,
    {method,headers:{Authorization:'Bearer '+auth}});
}
test('readback shows existing journal result without any write path or identifiers',async t=>{
  let calls=0;
  const request=await setup(t,async(url,opts)=>{
    assert.equal(opts.method,'GET');++calls;
    const u=new URL(url);assert.equal(u.pathname,'/api/journal');
    assert.deepEqual(Object.fromEntries(u.searchParams),{id:'5001',patient_id:'5002',branch_id:'5003',master_id:'5004',day:slot.date,rec_status:'1'});
    return envelope([row]);
  });
  assert.equal((await request('/v1/pilot','GET','invalid')).status,401);
  assert.deepEqual(await (await request('/v1/pilot')).json(),{status:'confirmed',mode:'mydoc-readback',slot});
  assert.equal((await request('/v1/pilot/confirm','POST')).status,409);
  assert.equal(calls,1);
});
test('unrelated, duplicate or contradictory journal entries stay unconfirmed',async t=>{
  for(const data of [[row,row],[{...row,timeto:34201}],[{...row,patient_id:5010}]]){
    const request=await setup(t,()=>envelope(data));
    assert.equal((await (await request('/v1/pilot')).json()).status,'uncertain');
  }
});
test('operator permission and exact server-owned fixture are mandatory',()=>{
  assert.throws(()=>createReadOnlyMyDocMobileProof(),/READBACK_APPROVAL/);
});

test('an exact day accepts both uniform clock formats, not mixed units, ambiguous details or broad results', async t => {
  const epoch = { ...row, timefrom: row.day + row.timefrom, timeto: row.day + row.timeto };
  const cases = [
    [() => envelope([epoch]), 'confirmed'],
    [() => envelope([{ ...row, timeto: epoch.timeto }]), 'uncertain'],
    [() => envelope([{ ...row, timefrom: epoch.timefrom }]), 'uncertain'],
    [() => envelope([{ ...row, day: row.day + 86400 }]), 'uncertain'],
    [() => envelope([{ ...row, details: [...row.details, { service_id: 5006 }] }]), 'uncertain'],
    [() => envelope([{ ...row, details: [...row.details, { service_id: 5006, detail_status: 1 }] }]), 'uncertain'],
    [() => Response.json({ IsSuccess: true, Data: [row], Pagination: { HasMore: true, TotalCount: 2 } }), 'uncertain'],
    [() => new Response(' '.repeat(512 * 1024) + JSON.stringify({ IsSuccess: true, Data: [row] }),
      { headers: { 'content-type': 'application/json' } }), 'uncertain'],
    [() => Response.json({ IsSuccess: true, Data: [row] }, { status: 203 }), 'uncertain'],
    [() => { const r = envelope([row]); Object.defineProperty(r, 'url', { value: 'https://example.invalid/' }); return r; }, 'uncertain'],
  ];
  for (const [give, expected] of cases) {
    const request = await setup(t, give);
    assert.deepEqual(await (await request('/v1/pilot')).json(), { mode: 'mydoc-readback', status: expected, slot });
  }
});

test('readback requires distinct credentials; no subscriber token or operator code in display aliases', () => {
  const valid = { authorized: true, accessCode: code, slot, record: ref,
    subscriberToken: 'synthetic-secret-token', fetchImpl: () => envelope([row]) };
  for (const opts of [
    { subscriberToken: code },
    { slot: { ...slot, branch: 'Branch ' + valid.subscriberToken } },
    { slot: { ...slot, service: 'Service ' + code } },
    { slot: { ...slot, service: 'Service\u2028continued' } },
    { timeoutMs: 0 }, { timeoutMs: 12_001 }, { pacer: {} },
  ]) assert.throws(() => createReadOnlyMyDocMobileProof({ ...valid, ...opts }));
});

test('a stalled upstream fetch or body fails closed; the queue releases and a subsequent explicit read works', async t => {
  for (const fault of ['never-returns', 'stalled-body']) {
    let calls = 0, signal, cancelled = false;
    let queue = Promise.resolve();
    const pacer = { run(task) { const p = queue.then(task); queue = p.catch(() => {}); return p; } };
    const request = await setup(t, (_url, opts) => {
      if (++calls > 1) return envelope([row]);
      signal = opts.signal;
      if (fault === 'never-returns') return new Promise(() => {});
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }),
        { headers: { 'content-type': 'application/json' } });
    }, { timeoutMs: 50, pacer });
    const r = await request('/v1/pilot');
    assert.deepEqual(await r.json(), { status: 'uncertain', mode: 'mydoc-readback', slot });
    assert.equal(signal.aborted, true);
    if (fault === 'stalled-body') assert.equal(cancelled, true);
    assert.deepEqual(await (await request('/v1/pilot')).json(), { status: 'confirmed', mode: 'mydoc-readback', slot });
    assert.equal(calls, 2);
  }
});

test('an expired queue entry makes zero upstream calls, even if its turn finally arrives', async t => {
  let calls = 0, queued;
  const request = await setup(t, () => { calls++; return envelope([row]); },
    { timeoutMs: 40, pacer: { run(task) { queued = task; return new Promise(() => {}); } } });
  assert.equal((await (await request('/v1/pilot')).json()).status, 'uncertain');
  await assert.rejects(queued);
  assert.equal(calls, 0);
});

test('overlapping reads share one private request and cannot cause a write', async t => {
  const release = Promise.withResolvers();
  const calls = [];
  const request = await setup(t, async (_url, opts) => {
    calls.push(opts);
    await release.promise;
    return envelope([row]);
  });
  const results = Promise.all([request('/v1/pilot'), request('/v1/pilot')]);
  try {
    assert.equal((await request('/v1/pilot/confirm', 'POST')).status, 409);
    await new Promise(resolve => setTimeout(resolve, 25));
  } finally { release.resolve(); }
  for (const r of await results) assert.deepEqual(await r.json(), { status: 'confirmed', mode: 'mydoc-readback', slot });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].cache, 'no-store');
  assert.equal(calls[0].credentials, 'omit');
  assert.equal(calls[0].redirect, 'error');
});
