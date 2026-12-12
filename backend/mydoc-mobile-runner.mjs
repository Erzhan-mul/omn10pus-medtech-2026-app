// Loopback fixture uses the same adapter; no Internet transport in CLI.
import { fileURLToPath } from 'node:url';
import { createMyDocMobileServer } from './mydoc-mobile-server.mjs';
import { createMyDocPilot } from './mydoc-pilot.mjs';
import { createMobilePermitGuard } from './mydoc-mobile-guard.mjs';
import { createMyDocPacer } from './mydoc-gateway.mjs';

const fixture=Object.freeze({branchId:910001,masterId:910002,serviceIds:[910003],
  date:'2030-08-22',time:'12:10',countryId:910004,sourceId:910005,syntheticPatientId:910006,expectedDurationSeconds:1200});
const slot=Object.freeze({branch:'Учебный филиал', service:'Учебная консультация',date:fixture.date,start:fixture.time,end:'12:30'});

export function createFixtureMobilePilot({accessCode, webOrigin, loseReceipt=false, ledgerDirectory, pacer=createMyDocPacer()}={}) {
  let record;
  const claims=new Set(), token='isolated-synthetic-fixture-only';
  const scope=(condition)=>{if(!condition)throw Error('FIXTURE_SCOPE_MISMATCH')};
  const fetchImpl=async (u,opt)=>{
    const url=new URL(u);
    scope(url.origin==='https://api.my-doc.kz' && opt.headers.Authorization===token);
    const q=url.searchParams;let Data;
    switch(opt.method+' '+url.pathname){
      case 'GET /api/bookingservices':
        scope(q.get('branch_id')==='910001');
        Data={categories:[{id:9,name:'Учебные услуги',branch_id:910001}],services:[{id:910003,cat_id:9,
          branch_id:910001,name:slot.service,cost:0,minCost:0,maxCost:0,duration:1200,isonline:1,status:1,
          slots_count:1,max_window:1200,first_date:slot.date}]};
        break;
      case 'GET /api/bookingstaff':
        scope(q.get('branch_id')==='910001' && q.get('service_ids')==='910003');
        Data=[{id:910002,fullname:'Учебный специалист',position:'Демо',duration:1200,cost:0}];
        break;
      case 'GET /api/bookingavailability':
        scope(q.get('branch_id')==='910001' && q.get('staff_id')==='910002' && q.get('service_ids')==='910003' && q.get('datetime')===slot.date);
        Data={date:slot.date,master_id:910002,service_ids:[910003],min_duration:1200,available_dates:[slot.date],
          slots:record?[]:[{from:43800,to:45000,from_time:slot.start,to_time:slot.end}]};
        break;
      case 'POST /api/appointments': {
        const expected={branch_id:910001,master_id:910002,service_ids:'910003',day:slot.date,time_from:slot.start,
          country_id:910004,source:910005,cl_id:910006};
        const body=JSON.parse(opt.body);
        scope(!record && Object.keys(body).length===Object.keys(expected).length && Object.entries(expected).every(([k,v])=>body[k]===v));
        record={id:910007,patient_id:910006,master_id:910002,day:slot.date,time_from:slot.start,time_to:slot.end,
          duration:1200,is_new_patient:false};
        if (loseReceipt) throw Error('FIXTURE_LOST_RECEIPT');
        Data=record;break;
      }
      case 'GET /api/journal':
        scope(record && q.get('id')==='910007' && q.get('patient_id')==='910006' && q.get('branch_id')==='910001' &&
          q.get('master_id')==='910002' && q.get('day')===slot.date && q.get('rec_status')==='1');
        Data=[{id:910007,patient_id:910006,branch_id:910001,master_id:910002,rec_status:1,timefrom:43800,timeto:45000,
          day:Date.parse(slot.date+'T00:00:00+05:00')/1000,details:[{service_id:910003,detail_status:1}]}];
        break;
      default:throw Error('FIXTURE_SCOPE_MISMATCH');
    }
    return Response.json({IsSuccess:true,Error:null,Data});
  };
  if (ledgerDirectory !== undefined) {
    // Same gate and selectors as the protected pilot, but the caller cannot
    // replace this synthetic transport or make the app claim a real booking.
    const approvedAt = Date.now(), permitId = 'isolated-mobile-fixture';
    const guard = createMobilePermitGuard({ accessCode, slot,
      authorization: { freshBookingApproved:true, externalNotificationsCleared:true,
        scopedJournalReadApproved:true, permitId, approvedAt, expiresAt:approvedAt + 15 * 60_000 },
      config: { bookingPermit:{id:permitId,fixture}, allowedBranchIds:[fixture.branchId], ledgerDirectory,
        subscriberToken:token, pacer, fetchImpl } });
    return createMyDocMobileServer({enabled:true,mode:'fixture',accessCode,webOrigin,slot,allowWrite:true,...guard});
  }
  const pilot=createMyDocPilot({approveTestRead:true,allowedBranchIds:[910001],subscriberToken:token,
    bookingPermit:{id:'isolated-mobile-fixture',fixture},pacer,fetchImpl,
    bookingClaims:{async take(key){if(claims.has(key))return false;claims.add(key);return true}}});
  return createMyDocMobileServer({enabled:true,mode:'fixture',accessCode,webOrigin,slot,
    allowWrite:true,confirmOne:pilot.confirmOne});
}

// Not exposed by CLI. Requires a separate authorization for a fresh synthetic
// visit, protected persistent claims, scoped token and explicit transport.
export function createAuthorizedTestMobilePilot({enabled=false,accessCode,webOrigin,slot,authorization,config}={}) {
  if (enabled!==true||authorization?.freshBookingApproved!==true||authorization?.externalNotificationsCleared!==true||
      !config?.bookingPermit) throw Error('FRESH_AUTHORIZED_TEST_PERMIT_REQUIRED');
  const f=config.bookingPermit.fixture;
  const finish=Date.parse(f?.date+'T'+f?.time+':00+05:00')+(f?.expectedDurationSeconds??0)*1000;
  const midnight=Date.parse(f?.date+'T00:00:00+05:00')+86_400_000;
  if (!slot||!f||f.date!==slot.date||f.time!==slot.start||!Number.isFinite(finish)||finish>midnight||
      (finish===midnight?'24:00':new Date(finish+5*3600_000).toISOString().slice(11,16))!==slot.end) {
    throw Error('SLOT_MUST_MATCH_SERVER_PERMIT');
  }
  const guard=createMobilePermitGuard({authorization,config,accessCode,slot});
  return createMyDocMobileServer({enabled:true,mode:'mydoc-test',accessCode,webOrigin,slot,
    allowWrite:true,...guard});
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const protectedFixture=process.argv[2]==='--fixture-protected';
  if(!protectedFixture&&process.argv[2]!=='--fixture')throw Error('ONLY_EXPLICIT_FIXTURE_CLI_SUPPORTED');
  if(protectedFixture&&!process.env.MYDOC_FIXTURE_LEDGER)throw Error('PRIVATE_LEDGER_REQUIRED');
  const port=Number(process.env.MYDOC_PILOT_PORT??18872);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('INVALID_LOCAL_PORT');
  createFixtureMobilePilot({accessCode:process.env.MYDOC_PILOT_ACCESS_CODE,webOrigin:process.env.MYDOC_PILOT_WEB_ORIGIN,
    ledgerDirectory:protectedFixture?process.env.MYDOC_FIXTURE_LEDGER:undefined,
    loseReceipt:process.env.MYDOC_FIXTURE_LOSE_RECEIPT==='1'}).listen(port,'127.0.0.1',()=>console.info('MyDoc fixture · loopback · '+port));
}
