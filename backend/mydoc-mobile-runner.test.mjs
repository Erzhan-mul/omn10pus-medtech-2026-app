import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {createFixtureMobilePilot,createAuthorizedTestMobilePilot} from './mydoc-mobile-runner.mjs';

const accessCode='local_fixture_operator_code_123';
async function client(t,loseReceipt=false) {
  const server=createFixtureMobilePilot({accessCode,loseReceipt,pacer:{run:fn=>Promise.resolve().then(fn)}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
  return (route, method='GET')=>fetch('http://127.0.0.1:'+server.address().port+route,
    {method,headers:{Authorization:'Bearer '+accessCode}});
}
test('fixture HTTP → documented MyDoc adapter → one synthetic journal proof',async t=>{
  const request=await client(t);
  const view=await request('/v1/pilot');
  assert.equal(view.status,200);
  const ready=await view.json();
  assert.equal(ready.mode,'fixture');
  assert.equal(ready.status,'ready');
  const confirm=await request('/v1/pilot/confirm','POST');
  assert.equal(confirm.status,200);
  const booked=await confirm.json();
  assert.equal(booked.status,'confirmed');
  assert.deepEqual(booked.slot,ready.slot);
  assert.deepEqual(Object.keys(booked).sort(),['mode','slot','status']);
  assert.equal(JSON.stringify(booked).includes('910006'),false);
  assert.equal((await request('/v1/pilot/confirm','POST')).status,409);
});
test('upstream loses receipt after writing: mobile server reports uncertain and never retries',async t=>{
  const request=await client(t,true);
  const res=await request('/v1/pilot/confirm','POST');
  assert.equal(res.status,503);
  assert.equal((await res.json()).status,'uncertain');
  const again=await request('/v1/pilot/confirm','POST');
  assert.equal(again.status,503);
  assert.equal((await again.json()).status,'uncertain');
});
test('default live runner cannot start or accept a historic or differently labelled slot',()=>{
  assert.throws(()=>createAuthorizedTestMobilePilot(),/FRESH_AUTHORIZED_TEST_PERMIT_REQUIRED/);
  assert.throws(()=>createAuthorizedTestMobilePilot({
    enabled:true,authorization:{freshBookingApproved:true,externalNotificationsCleared:true},
    config:{bookingPermit:{fixture:{date:'2030-08-22',time:'12:10',expectedDurationSeconds:1200}},bookingClaims:{}},
    slot:{date:'2030-08-22',start:'12:10',end:'12:40'},
  }),/SLOT_MUST_MATCH_SERVER_PERMIT/);
});
