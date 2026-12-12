import test from 'node:test';
import assert from 'node:assert/strict';
import { createMyDocPilot } from './mydoc-pilot.mjs';
import { createMyDocPacer } from './mydoc-gateway.mjs';

const fixture={branchId:900001,masterId:900002,serviceIds:[900003],date:'2030-08-22',time:'12:10',
    countryId:900004,sourceId:900005,syntheticPatientId:900006,expectedDurationSeconds:1200};
function scenario(overrides={}) {
  let time = 0;
  const calls=[], claimed = new Set();
  const claims={take:async key=>{if(claimed.has(key))return false;claimed.add(key);return true}};
  const p = createMyDocPilot({
    approveTestRead:true, bookingPermit:{id:'synthetic-pilot-01',fixture}, bookingClaims:claims, allowedBranchIds:[900001,900011],
    subscriberToken:'synthetic-probe-token',
    pacer:createMyDocPacer({now:()=>time,wait:async ms=>{time+=ms}}),
    fetchImpl:async (url, options) => {
      const parsed=new URL(url);
      calls.push({path:parsed.pathname, query:parsed.searchParams, time, ...options});
      assert.equal(parsed.origin,'https://api.my-doc.kz');
      assert.equal(options.headers.Authorization,'synthetic-probe-token');
      const id=Number(parsed.searchParams.get('id'));
      const payloads={
        '/api/branches':[{id,name:'Учебный филиал '+id,short_name:'Учебный',director:'Не экспортируется'}],
        '/api/bookingservices':{categories:[{id:17,name:'Учебная категория',branch_id:900001}],
          services:[{id:900003,cat_id:17,branch_id:900001,name:'Учебная консультация',cost:0,minCost:0,maxCost:0,
            duration:1200,isonline:1,status:1,slots_count:1,max_window:1200,first_date:'2030-08-22'}]},
        '/api/bookingstaff':[{id:900002,fullname:'Учебный специалист',position:'Демо',duration:1200,cost:0}],
        '/api/bookingavailability':{date:'2030-08-22',master_id:900002,service_ids:[900003],min_duration:1200,
          slots:[{from_time:'12:10',to_time:'12:30',from:43800,to:45000}],available_dates:['2030-08-22']},
        '/api/appointments':{id:900007,day:'2030-08-22',time_from:'12:10',time_to:'12:30',master_id:900002,
          patient_id:900006,is_new_patient:false,duration:1200,token:'redact'},
        '/api/journal':[{id:900007,patient_id:900006,branch_id:900001,master_id:900002,rec_status:1,
          day:Date.parse('2030-08-22T00:00:00+05:00')/1000,timefrom:Date.parse('2030-08-22T12:10:00+05:00')/1000,
          timeto:Date.parse('2030-08-22T12:30:00+05:00')/1000,
          details:[{service_id:900003,detail_status:1}],token:'redact'}],
      };
      assert(Object.hasOwn(payloads,parsed.pathname));
      return Response.json({IsSuccess:true,Error:null,Data:payloads[parsed.pathname]});
    },
    ...overrides,
  });

  return {p,fixture,claims,calls};
}
test('documented branches, services, staff, slots, one booking and scoped journal form one synthetic end-to-end proof',async()=>{
  const s=scenario();
  assert.deepEqual((await s.p.directory.branches()).map(x=>x.id),[900001,900011]);
  const result=await s.p.confirmOne(s);
  assert.deepEqual(result,{status:'verified',bookingId:900007,date:'2030-08-22',time:'12:10'});
  assert.deepEqual(s.calls.map(x=>x.path),['/api/branches','/api/branches','/api/bookingservices','/api/bookingstaff',
    '/api/bookingavailability','/api/appointments','/api/journal']);
  assert.deepEqual(s.calls.map(x=>x.time),[0,2000,4000,6000,8000,10000,12000]);
  assert.deepEqual(s.calls.filter(c=>c.method==='POST').length,1);
});
test('read entitlement does not allow a booking; second branch cannot be reached out of scope',async()=>{
  const s=scenario({bookingPermit:undefined,allowedBranchIds:[900001]});
  await assert.rejects(s.p.confirmOne(s),{code:'TEST_BOOKING_NOT_APPROVED'});
  await assert.rejects(s.p.directory.services({branchId:900011}),{code:'scope'});
  assert.equal(s.calls.length,0);
  assert.throws(()=>createMyDocPilot(),{code:'TEST_READ_NOT_APPROVED'});
});
test('even an approved probe stops before sending POST when staff duration disagrees',async()=>{
  const s=scenario({bookingPermit:{id:'synthetic-pilot-01',fixture:{...fixture,expectedDurationSeconds:1800}}});
  await assert.rejects(s.p.confirmOne(s),{code:'APPROVED_STAFF_OR_DURATION_MISMATCH'});
  assert.deepEqual(s.calls.map(c=>c.method),['GET','GET']);
});

test('callers cannot replace the server-bound permit fixture',async()=>{
  const s=scenario();
  const r=await s.p.confirmOne({claims:s.claims,fixture:{...fixture,branchId:900011}});
  assert.equal(r.status,'verified');
  assert.equal(JSON.parse(s.calls.find(c=>c.method==='POST').body).branch_id,900001);
  await assert.rejects(s.p.confirmOne({claims:{take:async()=>true}}),{code:'ATTEMPT_ALREADY_CLAIMED'});
});
