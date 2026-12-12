import test from 'node:test';
import assert from 'node:assert/strict';
import {createServerMyDocTransport as transport} from './mydoc-transport.mjs';
test('documented raw authorization only on canonical host, default blocks booking and journal',async()=>{
  const recorded=[];
  const t=transport({subscriberToken:'synthetic-token',fetchImpl:async(...a)=>{recorded.push(a);return new Response('{}')}});
  await t('https://api.my-doc.kz/api/branches',{headers:{Authorization:'Bearer bypass',Cookie:'secret'}});
  for(const [url,method] of [
    ['https://other.example/api/branches','GET'],
    ['https://api.my-doc.kz/api/branches','POST'],
    ['https://api.my-doc.kz/api/appointments','POST'],
    ['https://api.my-doc.kz/api/journal','GET'],
    ['https://api.my-doc.kz/api/appointments-delete','GET'],
  ]) await assert.rejects(t(url,{method}),/MYDOC_OPERATION_NOT_ENABLED/);
  assert.equal(recorded.length,1);
  assert.deepEqual(recorded[0][1].headers,{Accept:'application/json',Authorization:'synthetic-token'});
  assert.equal(recorded[0][1].redirect,'error');
});
test('approved probe still cannot read unscoped journal or leak raw transport errors',async()=>{
  let count=0;
  const t=transport({subscriberToken:'synthetic-token',allowApprovedProof:true,fetchImpl:async()=>{count++;throw Error('private')}});
  await assert.rejects(t('https://api.my-doc.kz/api/journal?id=1'),/MYDOC_JOURNAL_SCOPE_REQUIRED/);
  assert.equal(count,0);
  await assert.rejects(t('https://api.my-doc.kz/api/journal?id=1&patient_id=2&branch_id=3&master_id=4&day=2030-01-01&rec_status=1'),
    {message:'MYDOC_TRANSPORT_FAILED'});
  assert.equal(count,1);
});
