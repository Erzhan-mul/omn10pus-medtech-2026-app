import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMyDocBookingProof as proof, createLocalBookingClaims } from './mydoc-booking-proof.mjs';
// Deliberately fabricated fixture IDs. No actual network transport supplied.
const fixture = Object.freeze({
  branchId:190001, masterId:190002, serviceIds:[190003], date:'2030-08-22',
  time:'12:10', countryId:190004, sourceId:190005, syntheticPatientId:190006, expectedDurationSeconds:1200,
});
const success = {id:190007,day:fixture.date,time_from:fixture.time,time_to:'12:30',master_id:fixture.masterId,
  patient_id:fixture.syntheticPatientId,is_new_patient:false,duration:1200,token:'discard-this'};
const entry = {id:190007,branch_id:fixture.branchId,master_id:fixture.masterId,
  patient_id:fixture.syntheticPatientId, rec_status:1, day:Date.parse(fixture.date+'T00:00:00+05:00')/1000,
  timefrom:Date.parse(fixture.date+'T12:10:00+05:00')/1000,
  timeto:Date.parse(fixture.date+'T12:30:00+05:00')/1000,
  details:[{service_id:190003,detail_status:1}],token:'discard-this-too'};
const available = {date:fixture.date,master_id:fixture.masterId,service_ids:[190003],min_duration:1200,
  slots:[{from_time:'12:10',from:43800,to:45000}]};
const ok = Data => Response.json({IsSuccess:true,Data});
function setup(options={}) {
  const calls=[];
  const set=new Set();
  const dependencies={
    permit:{id:'synthetic-permit-01',fixture},
    pace:{run:async fn=>fn()},
    claims:{take:async k=>{if(set.has(k))return false;set.add(k);return true}},
    readAvailability:async()=>available,
    fetchImpl:async (url,init)=>{
      calls.push({url,init});
      return init.method==='POST'?ok(success):ok([entry]);
    },
    ...options,
  };
  if(options.fetchImpl)dependencies.fetchImpl=async (u,i)=>{calls.push({url:u,init:i});return options.fetchImpl(u,i)};
  return {run:proof(dependencies).run,calls};
}
test('disabled by default; fixture cannot contain arbitrary identity or an invalid date',()=>{
  assert.throws(()=>proof(),{code:'TEST_BOOKING_NOT_APPROVED'});
  assert.throws(()=>proof({permit:{id:'synthetic-permit-01',fixture:{...fixture,phone:'external'}}}),{code:'INVALID_SYNTHETIC_FIXTURE'});
  assert.throws(()=>proof({permit:{id:'synthetic-permit-01',fixture:{...fixture,date:'2030-02-31'}}}),{code:'INVALID_SYNTHETIC_FIXTURE'});
});
test('availability → one documented POST → precisely scoped GET journal readback, no private fields',async()=>{
  const p=setup();
  assert.deepEqual(await p.run(),{status:'verified',bookingId:190007,date:fixture.date,time:fixture.time});
  assert.deepEqual(p.calls.map(x=>x.init.method),['POST','GET']);
  assert.equal(p.calls[0].url,'https://api.my-doc.kz/api/appointments');
  assert.equal(p.calls[0].init.redirect,'error');
  assert.deepEqual(JSON.parse(p.calls[0].init.body),{
    branch_id:190001,master_id:190002,service_ids:'190003',day:fixture.date,time_from:fixture.time,
    country_id:190004,source:190005,cl_id:190006,
  });
  const readback=new URL(p.calls[1].url);
  assert.equal(readback.pathname,'/api/journal');
  assert.deepEqual(Object.fromEntries(readback.searchParams),{
    id:'190007',patient_id:'190006',branch_id:'190001',master_id:'190002',day:fixture.date,rec_status:'1',
  });
});
test('unavailable or short slot does not send, claim, or guess another start',async()=>{
  const p=setup({readAvailability:async()=>({...available,slots:[{...available.slots[0],to:44999}]})});
  await assert.rejects(p.run(),{code:'APPROVED_SLOT_NOT_AVAILABLE'});
  assert.equal(p.calls.length,0);
});
test('lost response consumes the claim; it never repeats POST or leaks the upstream error',async()=>{
  const p=setup({fetchImpl:async()=>{throw new Error('secret upstream details')}});
  await assert.rejects(p.run(),{code:'BOOKING_OUTCOME_UNCONFIRMED',message:'BOOKING_OUTCOME_UNCONFIRMED'});
  await assert.rejects(p.run(),{code:'ATTEMPT_ALREADY_CLAIMED'});
  assert.equal(p.calls.length,1);
});
test('concurrent attempts against the same synthetic slot cause at most one POST',async()=>{
  const p=setup(), results=await Promise.allSettled([p.run(),p.run()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(p.calls.filter(x=>x.init.method==='POST').length,1);
});
test('a success receipt with wrong patient is not used for another journal lookup',async()=>{
  const p=setup({fetchImpl:async()=>ok({...success,patient_id:999})});
  await assert.rejects(p.run(),{code:'BOOKING_OUTCOME_UNCONFIRMED'});
  assert.deepEqual(p.calls.map(x=>x.init.method),['POST']);
});
test('cross-branch or broad journal response and shifted timestamp are not accepted',async()=>{
  for(const rows of [[entry,entry],[{...entry,branch_id:999}],[{...entry,timefrom:entry.timefrom+60}],[{...entry,timeto:entry.timeto+60}]]){
    const p=setup({fetchImpl:async(_u,i)=>i.method==='POST'?ok(success):ok(rows)});
    await assert.rejects(p.run(),{code:'JOURNAL_READBACK_UNCONFIRMED'});
    assert.deepEqual(p.calls.map(x=>x.init.method),['POST','GET']);
  }
});
test('HTTP 200 API rejection does not leak raw MyDoc response and does not get retried',async()=>{
  const p=setup({fetchImpl:async()=>Response.json({IsSuccess:false,Error:'private',Data:null})});
  await assert.rejects(p.run(),{code:'MYDOC_BOOKING_REJECTED',message:'MYDOC_BOOKING_REJECTED'});
  await assert.rejects(p.run(),{code:'ATTEMPT_ALREADY_CLAIMED'});
  assert.equal(p.calls.length,1);
});
test('filesystem claim is atomic across instances and stores no appointment data',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mydoc-test-claim-'));
  try{
    const key='a'.repeat(64), a=createLocalBookingClaims(dir), b=createLocalBookingClaims(dir);
    assert.deepEqual((await Promise.all([a.take(key),b.take(key)])).sort(),[false,true]);
    assert.deepEqual(await readdir(dir),[key]);
    assert.equal(await createLocalBookingClaims(dir).take(key),false);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('one permit key is consumed across instances even if someone constructs a different slot fixture',async()=>{
  const used = new Set();
  const claims={take:async key=>{if(used.has(key))return false;used.add(key);return true}};
  const a=setup({claims}); await a.run();
  const b=setup({claims,permit:{id:'synthetic-permit-01',fixture:{...fixture,time:'12:40'}},
    readAvailability:async()=>({...available,slots:[{from_time:'12:40',from:45600,to:46800}]})});
  await assert.rejects(b.run(),{code:'ATTEMPT_ALREADY_CLAIMED'});assert.equal(b.calls.length,0);
});
test('contradictory success envelope, wrong end time or incomplete journal is not confirmed',async()=>{
  for(const bad of [
    Response.json({IsSuccess:true,Data:success,Error:'disagreement'}),
    ok({...success,time_to:'12:31'}),
  ]) {
    const p=setup({fetchImpl:async()=>bad});
    await assert.rejects(p.run(),{code:'BOOKING_OUTCOME_UNCONFIRMED'});
    assert.equal(p.calls.length,1);
  }
  const p=setup({fetchImpl:async(_u,i)=>i.method==='POST'?ok(success):Response.json({
    IsSuccess:true,Data:[entry],Pagination:{TotalCount:2,HasMore:true}
  })});
  await assert.rejects(p.run(),{code:'JOURNAL_READBACK_UNCONFIRMED'});
});

test('observed sandbox journal uses seconds from midnight and may encode numbers as strings',async()=>{
  const strings = {id:String(entry.id),branch_id:String(entry.branch_id),master_id:String(entry.master_id),
    patient_id:String(entry.patient_id),rec_status:'1',day:String(entry.day),timefrom:'43800',timeto:'45000',
    details:[{service_id:'190003',detail_status:'1'}]};
  const p=setup({fetchImpl:async(_u,i)=>i.method==='POST'?ok(success):ok([strings])});
  assert.equal((await p.run()).status,'verified');
  const wrong=setup({fetchImpl:async(_u,i)=>i.method==='POST'?ok(success):ok([{...strings,timeto:'45001'}])});
  await assert.rejects(wrong.run(),{code:'JOURNAL_READBACK_UNCONFIRMED'});
});
