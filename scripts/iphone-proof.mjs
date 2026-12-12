// Physical-device handoff. A human operates and observes the iPhone.
// Never collect medical details, account identities, auth codes, photos, or videos.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { join } from 'node:path';

const yes = text => /^(да|yes|y)$/i.test(text.trim());
const version = /^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/;
const supportedIOS = s => version.test(s) && (Number(s.split('.')[0])>16 || (s.startsWith('16.') && Number(s.split('.')[1])>=4));
const device = /^iPhone (?:[1-9]\d?(?: Pro Max| Pro| Plus| mini|e)?|SE(?: [23])?|XR|XS(?: Max)?|Air)$/i;
const slot = /^(?:0[1-9]|1[012])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:[0-5]\d)$/;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;
function booked(reference, clock) {
  return slot.test(reference) && time.test(clock) && reference.slice(4) === clock.replace(':','');
}
const phases = ['hardware','independentNetwork','coldStart','screen','demo','historicalDocument','oneBooking','doctorDraft','draftPrivate','publish','visible','isolated','reopen'];
function matches(r, challenge) {
  return phases.every(name => r[name] === true) &&
    device.test(r.model) && supportedIOS(r.ios) && version.test(r.expo) && r.expo.startsWith('58.') &&
    ['cellular','other-wifi'].includes(r.network) && ['personal','signed-out'].includes(r.account) &&
    booked(r.bookedId,r.bookedTime) && r.bookedId === r.doctorId && r.bookedId === r.patientId &&
    r.bookedTime === r.patientTime && r.summary === challenge.summary && r.next === challenge.next;
}
function selftest() {
  const challenge = { summary:'A-11', next:'B-22' };
  const fixture = {
    ...Object.fromEntries(phases.map(k => [k,true])),
    model:'iPhone 13',ios:'16.4',expo:'58.0.8',network:'cellular',account:'personal',
    bookedId:'12010900',doctorId:'12010900',patientId:'12010900',bookedTime:'09:00',patientTime:'09:00',...challenge,
  };
  assert(matches(fixture,challenge));
  let count=1;
  for (const field of phases) {
    assert(!matches({...fixture,[field]:false},challenge),field);
    count++;
  }
  for (const [field,value] of Object.entries({ model:'Simulator', ios:'16.3',expo:'57.0.1',network:'team-wifi',account:'team',bookedId:'ДЕМО-001',doctorId:'12020900',patientId:'12020900',bookedTime:'11:30',patientTime:'09:30',summary:'B-22',next:'A-11' })) {
    assert(!matches({...fixture,[field]:value},challenge),field);
    count++;
  }
  console.log(count+' synthetic validation cases; NO iPhone run and no evidence created.');
}
async function session(base) {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Для физического теста нужен интерактивный терминал.');
  process.chdir(fileURLToPath(new URL('../',import.meta.url)));
  const url=new URL(base || 'https://omn10pus-medtech-demo.vercel.app/ios/');
  assert.match(url.href,/^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/[a-zA-Z0-9_-]+)+\/$/);
  const release=JSON.parse(readFileSync(join('dist-iphone',url.pathname,'release.json'),'utf8'));
  console.log('Сначала сверяем опубликованные файлы по HTTPS. Приложение и МИС не вызываются.');
  try {
    execFileSync(process.execPath,['scripts/iphone-release.mjs','check-public',url.href],{stdio:['ignore','pipe','inherit']});
  } catch {
    console.error('СТОП: проверка опубликованной версии не прошла. Результат iPhone не записан.');
    process.exitCode=1;
    return;
  }
  const challenge={summary:'A-'+randomInt(100,1000),next:'B-'+randomInt(100,1000)};
  const report={kind:'manual-iphone-observation',startedAt:new Date().toISOString(),mobile:release.mobile,git:release.git,
    revision:release.revision,bundle:release.bundle,page:release.page,challenge,http:'checked',steps:[],result:'INCOMPLETE'};
  const input=createInterface({input:stdin,output:stdout});
  let step='hardware';
  const answer={};
  async function ask(name, prompt, validate) {
    step=name;
    const x=(await input.question(prompt+' ')).trim();
    if (!validate(x)) throw new Error('not confirmed');
    answer[name]=x;
  }
  async function confirm(name,prompt) {
    step=name;
    if (!yes(await input.question(prompt+' [да/нет] '))) throw new Error('not confirmed');
    answer[name]=true;
    report.steps.push({step:name,observedAt:new Date().toISOString()});
  }
  try {
    console.log('Только учебное демо. Нет чужих аккаунтов, реальных пациентов, адресов стенда или кодов. Ответы без логинов. Остановка: нет или Enter.');
    await confirm('hardware','Физический iPhone, не симулятор? Очистили уведомления, подготовили запись экрана без личных данных?');
    await ask('model','Модель (например, iPhone 13):',s=>device.test(s));
    await ask('ios','Версия iOS (цифры с точками):',supportedIOS);
    await ask('expo','Версия Expo Go:',s=>version.test(s) && s.startsWith('58.'));
    await ask('network','Сеть (cellular или other-wifi):',s=>['cellular','other-wifi'].includes(s));
    await ask('account','Личный аккаунт вне команды (personal) или без входа (signed-out):',s=>['personal','signed-out'].includes(s));
    await confirm('independentNetwork','Телефон вне сети команды, её VPN и аккаунты не используются, Metro выключен?');
    console.log('Закройте Expo Go. Начните запись с первого открытия в Safari: '+release.page);
    console.log('Сверьте код внизу страницы: '+release.mobile.slice(0,12)+'. Нажмите «Открыть в Expo Go».');
    await confirm('coldStart','Это первый запуск этой версии на данном телефоне, код совпал и открылась именно Expo Go?');
    await confirm('screen','В нативном приложении видны обе роли без запроса логина команды, ошибки SDK или красного экрана?');
    await confirm('demo','Выбран локальный учебный режим «На этом устройстве»?');
    await confirm('historicalDocument','Пациент → Приёмы → Север. Видна старая учебная заметка в истории?');
    console.log('Пациент → Запись → Север → Консультация → свободное будущее время. Подтвердите один раз.');
    await ask('bookedId','Номер новой учебной записи (8 цифр):',s=>slot.test(s));
    await ask('bookedTime','Время ЧЧ:ММ:',s=>booked(answer.bookedId,s));
    await confirm('oneBooking','В «Приёмах» ровно одна запись с тем же номером и временем?');
    console.log('Сменить роль → Врач → найдите ту же запись и откройте протокол.');
    await ask('doctorId','Введите номер, показанный врачу:',s=>s===answer.bookedId);
    console.log('Введите латиницей: «Заметка врача» = '+challenge.summary+'; «Следующий шаг» = '+challenge.next+'. Сохраните черновик.');
    await confirm('doctorDraft','Черновик сохранён, оба поля сохранились?');
    await confirm('draftPrivate','Смените роль: Пациент → Приёмы → Север. У того же номера нет текста черновика и обоих маркеров?');
    await confirm('publish','Врач → тот же номер. Обе строки сохранены? Нажали «Опубликовать» → «Да, опубликовать» и виден опубликованный статус?');
    console.log('Пациент → Приёмы → Север. Считайте сведения с экрана, не из предыдущих ответов.');
    await ask('patientId','Номер после публикации:',s=>s===answer.bookedId);
    await ask('patientTime','Время после публикации ЧЧ:ММ:',s=>s===answer.bookedTime);
    await ask('summary','Первый маркер:',s=>s===challenge.summary);
    await ask('next','Второй маркер:',s=>s===challenge.next);
    await confirm('visible','Обе строки у одной записи в предстоящих, не у образца из истории?');
    await confirm('isolated','Юг: новой записи нет. При возврате в Север она видна?');
    await confirm('reopen','Закройте Expo Go и заново откройте ту же ссылку вне сети команды. Роли доступны? Сброс локальных данных ожидаем.');
    if (!matches(answer,challenge)) throw new Error('inconsistent');
    report.result='MANUAL_STEPS_COMPLETED_REVIEW_RECORDING';
    report.observation=answer;
    console.log('Сохраните запись экрана локально, проверьте на отсутствие личных данных и сопоставьте коды. Это ручной протокол, не автоматическая аттестация устройства.');
  } catch {
    report.result='STOPPED';
    report.stoppedAt=step;
    console.error('СТОП: '+step+'. Не публикуйте как успешный запуск. Не повторяйте подтверждение записи.');
    process.exitCode=1;
  } finally {
    input.close();
    report.endedAt=new Date().toISOString();
    const dir='dist-private-iphone';
    mkdirSync(dir,{recursive:true,mode:0o700});
    const path=join(dir,release.revision+'-'+Date.now()+'.json');
    writeFileSync(path,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log('Локальный отчёт, не включать в публикацию: '+path);
  }
}
if (process.argv[2]==='--selftest') selftest();
else await session(process.argv[2]);

