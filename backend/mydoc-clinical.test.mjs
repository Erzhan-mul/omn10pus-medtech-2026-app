// Unit tests for backend/php-serialize.mjs and backend/mydoc-clinical.mjs.
// Strictly synthetic in-memory fixtures — zero network calls, zero real PII/tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractClinicalSections,
  extractMyDocTuples,
  parsePhpSerialized,
  stripHtmlToText,
} from './php-serialize.mjs';
import {
  classifyCashboxKind,
  createClinicalService,
  scrubClinicalPii,
} from './mydoc-clinical.mjs';

function phpStr(value) {
  const bytes = Buffer.byteLength(value, 'utf8');
  return `s:${bytes}:"${value}";`;
}

function phpSerialize(value) {
  if (value === null || value === undefined) return 'N;';
  if (typeof value === 'boolean') return `b:${value ? 1 : 0};`;
  if (typeof value === 'number') {
    return Number.isInteger(value) ? `i:${value};` : `d:${value};`;
  }
  if (typeof value === 'string') return phpStr(value);
  if (Array.isArray(value)) {
    const inner = value.map((item, idx) => `i:${idx};${phpSerialize(item)}`).join('');
    return `a:${value.length}:{${inner}}`;
  }
  const entries = Object.entries(value);
  const inner = entries.map(([k, v]) => `${phpStr(k)}${phpSerialize(v)}`).join('');
  return `a:${entries.length}:{${inner}}`;
}

// ============================================================================
// 1. PHP serialize() parser & clinical section extractor
// ============================================================================

test('parsePhpSerialized: primitives (null, bool, int, float, special doubles)', () => {
  assert.equal(parsePhpSerialized('N;'), null);
  assert.equal(parsePhpSerialized('b:0;'), false);
  assert.equal(parsePhpSerialized('b:1;'), true);
  assert.equal(parsePhpSerialized('i:0;'), 0);
  assert.equal(parsePhpSerialized('i:-42;'), -42);
  assert.equal(parsePhpSerialized('i:1734000000;'), 1734000000);
  assert.equal(parsePhpSerialized('d:3.14159;'), 3.14159);
  assert.equal(parsePhpSerialized('d:-1.5E-3;'), -0.0015);
  assert.equal(parsePhpSerialized('d:INF;'), Infinity);
  assert.equal(parsePhpSerialized('d:-INF;'), -Infinity);
  assert.ok(Number.isNaN(parsePhpSerialized('d:NAN;')));
});

test('parsePhpSerialized: Cyrillic, Kazakh UTF-8 byte lengths, embedded quotes & emoji', () => {
  // "Жалобы" is 6 UTF-16 chars but 12 UTF-8 bytes.
  assert.equal(Buffer.byteLength('Жалобы', 'utf8'), 12);
  assert.equal(parsePhpSerialized('s:12:"Жалобы";'), 'Жалобы');

  // "УЗИ почек" is 9 UTF-16 chars but 17 UTF-8 bytes.
  assert.equal(Buffer.byteLength('УЗИ почек', 'utf8'), 17);
  assert.equal(parsePhpSerialized('s:17:"УЗИ почек";'), 'УЗИ почек');

  // Kazakh letters + embedded quotes, semicolons, braces, newline (all unescaped in PHP).
  const complex = 'Қазақстан: "УЗИ почек"; {норма}\nСостояние: OK 🩺';
  const serialized = phpStr(complex);
  assert.equal(parsePhpSerialized(serialized), complex);

  // Wrong length (JS UTF-16 code-unit length 9 instead of UTF-8 byte length 17) must safely return null.
  assert.equal(parsePhpSerialized('s:9:"УЗИ почек";'), null);
});

test('parsePhpSerialized: empty a:0:{}, indexed lists, nested associative arrays, objects & refs', () => {
  assert.deepEqual(parsePhpSerialized('a:0:{}'), {});
  assert.deepEqual(parsePhpSerialized('a:2:{i:0;s:1:"a";i:1;s:1:"b";}'), ['a', 'b']);

  const nestedPhp = phpSerialize({
    'Ультразвуковое исследование почек': {},
    'Правая почка': {
      'Размеры': '108 x 52 мм',
      'Контуры': 'ровные, чёткие',
    },
  });
  const parsed = parsePhpSerialized(nestedPhp);
  assert.deepEqual(parsed, {
    'Ультразвуковое исследование почек': {},
    'Правая почка': {
      'Размеры': '108 x 52 мм',
      'Контуры': 'ровные, чёткие',
    },
  });

  // PHP object with protected (\0*\0) and private (\0Exam\0) properties.
  const privKey = '\0Exam\0note';
  const protKey = '\0*\0status';
  const objSerialized = `O:4:"Exam":2:{${phpStr(privKey)}${phpStr('Норма')}${phpStr(protKey)}i:1;}`;
  assert.deepEqual(parsePhpSerialized(objSerialized), { note: 'Норма', status: 1 });

  // Reference resolution.
  const refSerialized = 'a:2:{i:0;s:5:"hello";i:1;R:2;}';
  assert.deepEqual(parsePhpSerialized(refSerialized), ['hello', 'hello']);
});

test('parsePhpSerialized: malformed, truncated, deep recursion & prototype pollution resilience', () => {
  const malformedInputs = [
    null,
    undefined,
    12345,
    '',
    '   ',
    'not php serialized',
    's:50:"too short";',
    's:-1:"neg";',
    'a:2:{i:0;s:1:"a";}',
    'i:12;TRAILING',
    'b:2;',
    'z:1;',
    'r:99;',
  ];
  for (const bad of malformedInputs) {
    assert.equal(parsePhpSerialized(bad), null);
  }

  // Deep recursion beyond MAX_DEPTH must return null safely without stack overflow.
  let deep = 'i:1;';
  for (let i = 0; i < 80; i++) {
    deep = `a:1:{i:0;${deep}}`;
  }
  assert.equal(parsePhpSerialized(deep), null);

  // Prototype pollution guard: __proto__ must stay an own property and not touch Object.prototype.
  const protoPayload = `a:1:{${phpStr('__proto__')}a:1:{${phpStr('polluted')}b:1;}}`;
  const parsedProto = parsePhpSerialized(protoPayload);
  assert.ok(parsedProto !== null);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(parsedProto, '__proto__'), true);
});

test('stripHtmlToText & extractClinicalSections: preserves empty a:0:{} headers and parses live MyDoc 6-tuples', () => {
  const html = '<table><tr><td><b>БПР</b></td><td>21&nbsp;мм</td></tr><tr><td>ЧСС</td><td>148<br/>уд/мин</td></tr></table>';
  assert.equal(stripHtmlToText(html), 'БПР · 21 мм\nЧСС · 148\nуд/мин');

  // 1) Nested associative PHP tree with empty a:0:{} section header.
  const tree = parsePhpSerialized(
    `a:3:{${phpStr('УЗИ почек')}a:0:{}${phpStr('Правая почка')}a:1:{${phpStr('Контуры')}${phpStr('ровные')}}${phpStr('Заключение')}${phpStr('Без патологий')}}`,
  );
  const treeSections = extractClinicalSections(tree);
  assert.deepEqual(treeSections, [
    { title: 'УЗИ почек', fields: [] },
    { title: 'Правая почка', fields: [{ label: 'Контуры', value: 'ровные' }] },
    { title: 'Заключение', fields: [{ label: 'Заключение', value: 'Без патологий' }] },
  ]);

  // 2) Live MyDoc 6-element tuple format from details[].data.
  const tuplePhp = phpSerialize([
    ['ЧСС плода', 'input', '', '', '1,1,0', '148 уд/мин'],
    ['Аппарат УЗИ', 'select2', 'GE VOLUSON-S8|GE VOLUSON-Е8', '', '1,1,1', 'GE VOLUSON-Е8'],
    ['Фетометрия таблица', 'textarea', '', '', '1,0,0', html],
  ]);
  const parsedTuples = parsePhpSerialized(tuplePhp);
  const tuples = extractMyDocTuples(parsedTuples);
  assert.equal(tuples.length, 3);
  assert.equal(tuples[0].label, 'ЧСС плода');
  assert.equal(tuples[1].widgetType, 'select2');
  assert.equal(tuples[1].options, 'GE VOLUSON-S8|GE VOLUSON-Е8');
  assert.equal(tuples[2].value, 'БПР · 21 мм\nЧСС · 148\nуд/мин');

  // 3) Live MyDoc details[] array sorted by group_num with empty a:0:{} header preserved.
  const detailsSections = extractClinicalSections([
    { group_num: 2, group_name: 'Правая почка', data: phpSerialize([['Размеры', 'input', '', '', '1,1,0', '108 x 52 мм']]) },
    { group_num: 1, group_name: 'Ультразвуковое исследование почек', data: 'a:0:{}' },
  ]);
  assert.deepEqual(detailsSections, [
    { title: 'Ультразвуковое исследование почек', fields: [] },
    { title: 'Правая почка', fields: [{ label: 'Размеры', value: '108 x 52 мм' }] },
  ]);
});

// ============================================================================
// 2. Clinical service: protocols, templates, cashboxes, doctor scope & cache
// ============================================================================

function makeSyntheticPatientSeeingPayload() {
  const kidneyRightData = phpSerialize([
    ['ФИО пациента', 'input', '', '', '1,1,0', 'Тестовый Пациент Иванович'],
    ['ИИН', 'input', '', '', '1,1,0', '900101350123'],
    ['Размеры', 'input', '', '', '1,1,0', '<table><tr><td>Длина</td><td>108 мм</td></tr><tr><td>Ширина</td><td>52 мм</td></tr></table>'],
    ['Примечание', 'textarea', '', '', '1,1,0', 'Осмотр провёл Сидоров П.К., тел +7 (701) 555-44-33, email demo@example.invalid, БИН 180440012345. Контуры ровные.'],
  ]);
  const kidneyLeftData = phpSerialize([
    ['Размеры', 'input', '', '', '1,1,0', '106 x 50 мм'],
    ['Аппарат', 'select2', 'GE VOLUSON-S8|GE VOLUSON-Е8|GE VOLUSON-Е10', '', '1,1,1', 'GE VOLUSON-Е8'],
  ]);
  const screeningData = phpSerialize([
    ['Первый день последних месячных', 'date', '', '', '1,1,0', '01.09.2026'],
    ['ЧСС плода', 'numbers', '', '', '1,1,0', '152 уд/мин'],
    ['Диагноз по МКБ', 'mkb', '', '', '1,1,0', 'Z34.0 · Наблюдение при нормальной беременности'],
    ['Комментарий врача', 'textarea', '', '', '1,1,0', 'Пациентка Ахметова Айгүл Нұрланқызы чувствует себя хорошо, АД 120/80.'],
  ]);

  return {
    IsSuccess: true,
    Error: null,
    Data: [
      {
        id: 101,
        branch_id: 2,
        status: 1,
        create_date: 1797100000,
        last_update_time: '2026-12-12 15:30:00',
        patient_id: 999888,
        user_id: 435,
        token: 'secret-protocol-token-never-expose',
        details: [
          { detail_id: 2, group_num: 2, group_name: 'Правая почка', data: kidneyRightData },
          { detail_id: 1, group_num: 1, group_name: 'Ультразвуковое исследование почек', data: 'a:0:{}' },
          { detail_id: 3, group_num: 3, group_name: 'Левая почка', data: kidneyLeftData },
        ],
      },
      {
        // DRAFT status=0 MUST BE STRICTLY EXCLUDED!
        id: 102,
        branch_id: 2,
        status: 0,
        create_date: 1797105000,
        last_update_time: '2026-12-12 16:00:00',
        patient_id: 999889,
        user_id: 435,
        token: 'draft-secret-token',
        details: [
          { detail_id: 10, group_num: 1, group_name: 'Секретный черновик', data: phpSerialize([['Заметка', 'textarea', '', '', '1,0,0', 'НЕ ПУБЛИКОВАТЬ ЧЕРНОВИК']]) },
        ],
      },
      {
        // Duplicate template title (published) with extra section to verify template merging.
        id: 103,
        branch_id: 2,
        status: 1,
        create_date: 1797110000,
        last_update_time: '2026-12-13 09:00:00',
        patient_id: 999890,
        user_id: 437,
        token: 'secret-token-103',
        details: [
          { detail_id: 20, group_num: 1, group_name: 'Ультразвуковое исследование почек', data: 'a:0:{}' },
          { detail_id: 21, group_num: 2, group_name: 'Заключение', data: phpSerialize([['Итог', 'textarea', '', '', '1,1,0', 'Эхопризнаков патологии не выявлено']]) },
        ],
      },
      {
        // Published obstetric screening protocol.
        id: 104,
        branch_id: 19,
        status: 1,
        create_date: 1797115000,
        last_update_time: '2026-12-13 10:15:00',
        patient_id: 999891,
        user_id: 439,
        token: 'secret-token-104',
        details: [
          { detail_id: 30, group_num: 1, group_name: 'Протокол ультразвукового скринингового исследования при беременности', data: screeningData },
        ],
      },
      {
        // Foreign branch 999 MUST BE EXCLUDED even if status=1.
        id: 105,
        branch_id: 999,
        status: 1,
        last_update_time: '2026-12-13 11:00:00',
        details: [
          { detail_id: 40, group_num: 1, group_name: 'Чужой филиал', data: 'a:0:{}' },
        ],
      },
    ],
  };
}

test('getProtocols: excludes status=0 drafts & foreign branches, parses PHP serialize, preserves a:0:{}, scrubs ALL PII', async () => {
  const calls = [];
  let fakeNow = Date.parse('2026-12-13T12:00:00Z');
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    cacheTtlMs: 120_000,
    now: () => fakeNow,
    fetchMyDoc: async (path, query) => {
      calls.push({ path, query });
      if (path === 'patientseeing') return makeSyntheticPatientSeeingPayload();
      throw new Error(`Unexpected path: ${path}`);
    },
  });

  const res = await service.getProtocols();
  assert.equal(res.ok, true);
  assert.equal(res.source, 'mydoc-live-api');
  assert.equal(res.cached, false);
  assert.equal(res.count, 3);
  assert.equal(res.protocols.length, 3);
  assert.deepEqual(calls, [{ path: 'patientseeing', query: { limit: 20 } }]);

  // Strict published-only check: draft 102 and foreign-branch 105 must be absent.
  const ids = res.protocols.map(p => p.id);
  assert.deepEqual(ids, [101, 103, 104]);
  for (const p of res.protocols) {
    assert.equal(p.status, 1);
    assert.equal(p.piiScrubbed, true);
    assert.equal(Object.hasOwn(p, 'patient_id'), false);
    assert.equal(Object.hasOwn(p, 'user_id'), false);
    assert.equal(Object.hasOwn(p, 'token'), false);
  }

  // Empty a:0:{} section header preserved first (sorted by group_num).
  const kidney = res.protocols[0];
  assert.equal(kidney.title, 'Ультразвуковое исследование почек');
  assert.equal(kidney.category, 'УЗИ-диагностика');
  assert.equal(kidney.dateLabel, '12.12.2026');
  assert.equal(kidney.branchLabel, 'Первый филиал (MD)');
  assert.equal(kidney.sections[0].title, 'Ультразвуковое исследование почек');
  assert.deepEqual(kidney.sections[0].fields, []);
  assert.equal(kidney.sections[1].title, 'Правая почка');
  assert.equal(kidney.sections[1].fields[0].label, 'Размеры');
  assert.equal(kidney.sections[1].fields[0].value, 'Длина · 108 мм\nШирина · 52 мм');

  // Verify ZERO PII leakage across the entire JSON payload.
  const serializedJson = JSON.stringify(res);
  for (const forbidden of [
    'Тестовый Пациент Иванович',
    'Ахметова Айгүл Нұрланқызы',
    'Сидоров П.К.',
    '900101350123',
    '180440012345',
    '701',
    '555-44-33',
    'demo@example.invalid',
    'secret-protocol-token',
    'НЕ ПУБЛИКОВАТЬ ЧЕРНОВИК',
    'Секретный черновик',
    'Чужой филиал',
    '999888',
  ]) {
    assert.equal(serializedJson.includes(forbidden), false, `Forbidden PII leaked: ${forbidden}`);
  }

  // Verify legitimate clinical data was preserved cleanly.
  assert.ok(serializedJson.includes('Контуры ровные.'));
  assert.ok(serializedJson.includes('152 уд/мин'));
  assert.ok(serializedJson.includes('АД 120/80'));
  assert.ok(serializedJson.includes('GE VOLUSON-Е8'));

  // 120s cache hit check.
  fakeNow += 60_000;
  const cachedRes = await service.getProtocols();
  assert.equal(cachedRes.cached, true);
  assert.equal(calls.length, 1);

  // Cache expires after 120s.
  fakeNow += 61_000;
  const refreshedRes = await service.getProtocols();
  assert.equal(refreshedRes.cached, false);
  assert.equal(calls.length, 2);
});

test('getProtocols: handles plain non-PHP text gracefully and throws honestly on upstream failure', async () => {
  let shouldFail = true;
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    fetchMyDoc: async () => {
      if (shouldFail) throw new Error('UPSTREAM_DOWN');
      return [
        {
          id: 201,
          branch_id: 2,
          status: 1,
          title: 'Осмотр терапевта',
          create_date: 1797100000,
          data: 'Жалобы: Боль в горле 2 дня\nФИО врача: Петров Петр Петрович\nРекомендации: Тёплое питьё, повторный осмотр',
        },
      ];
    },
  });

  // Must NEVER fabricate data when upstream fails.
  await assert.rejects(() => service.getProtocols(), /UPSTREAM_DOWN/);

  // Must NOT cache failed attempt — recovers immediately on retry.
  shouldFail = false;
  const res = await service.getProtocols();
  assert.equal(res.ok, true);
  assert.equal(res.count, 1);
  assert.equal(res.protocols[0].sections[0].fields.length, 2);
  assert.equal(JSON.stringify(res).includes('Петров'), false);
});

test('getTemplates: reuses protocol cache, merges sections, derives widget-aware non-PII placeholders', async () => {
  let fetchCount = 0;
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    cacheTtlMs: 120_000,
    fetchMyDoc: async () => {
      fetchCount++;
      return makeSyntheticPatientSeeingPayload();
    },
  });

  // Prime cache via getProtocols().
  await service.getProtocols();
  assert.equal(fetchCount, 1);

  // getTemplates() must hit the shared 120s cache (0 extra fetches!).
  const tplRes = await service.getTemplates();
  assert.equal(fetchCount, 1);
  assert.equal(tplRes.ok, true);
  assert.equal(tplRes.source, 'mydoc-live-api');
  assert.equal(tplRes.cached, true);
  assert.equal(tplRes.templates.length, 2);

  // Kidney template merged protocols #101 and #103 -> 4 sections including empty a:0:{} header and Заключение!
  const kidneyTpl = tplRes.templates[0];
  assert.equal(kidneyTpl.id, 'tpl-101');
  assert.equal(kidneyTpl.title, 'Ультразвуковое исследование почек');
  assert.equal(kidneyTpl.sectionCount, 4);
  assert.deepEqual(
    kidneyTpl.sections.map(s => s.title),
    ['Ультразвуковое исследование почек', 'Правая почка', 'Левая почка', 'Заключение'],
  );
  assert.deepEqual(kidneyTpl.sections[0].fields, []);

  // select2 options become doctor placeholder; patient findings NEVER leak into template placeholders.
  const leftFields = kidneyTpl.sections[2].fields;
  const apparatusField = leftFields.find(f => f.label === 'Аппарат');
  assert.ok(apparatusField);
  assert.match(apparatusField.key, /^s3_f\d+_/);
  assert.equal(apparatusField.placeholder, 'Варианты: GE VOLUSON-S8, GE VOLUSON-Е8, GE VOLUSON-Е10');

  const screeningTpl = tplRes.templates[1];
  const mkbField = screeningTpl.sections[0].fields.find(f => f.label === 'Диагноз по МКБ');
  assert.equal(mkbField.placeholder, 'Код МКБ-10 (например, N20.0)');
  const dateField = screeningTpl.sections[0].fields.find(f => f.label === 'Первый день последних месячных');
  assert.equal(dateField.placeholder, 'ДД.ММ.ГГГГ');

  // Zero patient values or PII in templates!
  const tplJson = JSON.stringify(tplRes);
  assert.equal(tplJson.includes('108 мм'), false);
  assert.equal(tplJson.includes('152 уд/мин'), false);
  assert.equal(tplJson.includes('900101350123'), false);
});

test('getCashboxes: per-branch Kaspi/Bonus vs Cash/Card classification, BIN/IBAN scrub, 403 on branch 999, 120s cache', async () => {
  const calls = [];
  let fakeNow = Date.parse('2026-12-13T12:00:00Z');
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    cacheTtlMs: 120_000,
    now: () => fakeNow,
    fetchMyDoc: async (path, query) => {
      calls.push({ path, query });
      if (path === 'cashboxes' && query.branch_id === 2) {
        return {
          IsSuccess: true,
          Error: null,
          Data: [
            { id: 1, branch_id: 2, name: 'Бонусы', cashtype: 'bonus', comment: 'Секретный комментарий БИН 123456789012' },
            { id: 121, branch_id: 2, name: 'Наличные', cashtype: 'cash', comment: 'KZ86125KZT5004100100' },
            { id: 122, branch_id: 2, name: 'Kaspi БИН 180440012345', cashtype: 'card', comment: 'acc 4400430112345678' },
            { id: 123, branch_id: 2, name: 'Halyk KZ123456789012345678', cashtype: 'card', comment: '' },
            { id: 128, branch_id: 2, name: 'Алатау', cashtype: 'card', comment: '' },
            { id: 129, branch_id: 2, name: 'ДМС Страхование', cashtype: 'insurance', comment: '' },
          ],
        };
      }
      if (path === 'cashboxes' && query.branch_id === 19) {
        return {
          IsSuccess: true,
          Error: null,
          Data: [
            { id: 160, branch_id: 19, name: 'Наличные', cashtype: 'cash', comment: '' },
            { id: 161, branch_id: 19, name: 'Безналичный', cashtype: 'card', comment: '' },
          ],
        };
      }
      throw new Error(`Unexpected call: ${path}`);
    },
  });

  // Foreign branch 999 MUST throw 403 BRANCH_NOT_ALLOWED without calling upstream.
  await assert.rejects(
    () => service.getCashboxes(999),
    err => err.status === 403 && err.code === 'BRANCH_NOT_ALLOWED',
  );
  await assert.rejects(
    () => service.getCashboxes(0),
    err => err.status === 403 && err.code === 'BRANCH_NOT_ALLOWED',
  );
  assert.equal(calls.length, 0);

  // Branch 2 (MD)
  const md = await service.getCashboxes(2);
  assert.equal(md.ok, true);
  assert.equal(md.source, 'mydoc-live-api');
  assert.equal(md.cached, false);
  assert.equal(md.branchId, 2);
  assert.equal(md.branchName, 'Первый филиал (MD)');
  assert.deepEqual(md.cashboxes, [
    { id: 1, name: 'Бонусы', kind: 'bonus' },
    { id: 121, name: 'Наличные', kind: 'cash' },
    { id: 122, name: 'Kaspi', kind: 'kaspi' },
    { id: 123, name: 'Halyk', kind: 'card' },
    { id: 128, name: 'Алатау', kind: 'card' },
    { id: 129, name: 'ДМС Страхование', kind: 'other' },
  ]);

  // Verify BIN, IBAN, account numbers, and comment are completely stripped.
  const mdJson = JSON.stringify(md);
  assert.equal(mdJson.includes('180440012345'), false);
  assert.equal(mdJson.includes('123456789012'), false);
  assert.equal(mdJson.includes('KZ123456789012345678'), false);
  assert.equal(mdJson.includes('Секретный'), false);

  // Branch 19 (MD-2): Безналичный MUST classify as 'card', NOT 'cash'.
  const md2 = await service.getCashboxes(19);
  assert.equal(md2.cached, false);
  assert.equal(md2.branchId, 19);
  assert.deepEqual(md2.cashboxes, [
    { id: 160, name: 'Наличные', kind: 'cash' },
    { id: 161, name: 'Безналичный', kind: 'card' },
  ]);

  // Cache hit within 120s.
  fakeNow += 30_000;
  const mdCached = await service.getCashboxes(2);
  assert.equal(mdCached.cached, true);
  assert.equal(calls.length, 2);

  // Direct classifier unit check.
  assert.equal(classifyCashboxKind('Каспи QR'), 'kaspi');
  assert.equal(classifyCashboxKind('Безналичный расчёт'), 'card');
  assert.equal(classifyCashboxKind('Наличная касса'), 'cash');
  assert.equal(classifyCashboxKind('Бонусный счёт'), 'bonus');
  assert.equal(classifyCashboxKind('Прочее'), 'other');
});

test('getDoctorScope: sequential per-branch fetch, multi-branch vs MD-only roles, zero fullname/photo, single-flight cache', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let fetchCalls = 0;
  let fakeNow = Date.parse('2026-12-13T12:00:00Z');

  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    cacheTtlMs: 120_000,
    now: () => fakeNow,
    fetchMyDoc: async (path, query) => {
      assert.equal(path, 'bookingstaff');
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      fetchCalls++;
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight--;

      if (query.branch_id === 2) {
        return {
          IsSuccess: true,
          Error: null,
          Data: [
            { id: 435, fullname: 'Первый Тестовый Врач', position: 'Врач-терапевт', photo: 'https://cdn.invalid/435.jpg' },
            { id: 436, fullname: 'Второй Тестовый Врач', position: 'Врач УЗИ Второй', photo: 'https://cdn.invalid/436.jpg' },
            { id: 437, fullname: 'Третий Тестовый Врач', position: 'Акушер-гинеколог', photo: 'https://cdn.invalid/437.jpg' },
            { id: 438, fullname: 'Четвёртый Тестовый Врач', position: 'Кардиолог', photo: 'https://cdn.invalid/438.jpg' },
            { id: 439, fullname: 'Пятый Тестовый Врач', position: 'Врач УЗИ', photo: 'https://cdn.invalid/439.jpg' },
          ],
        };
      }
      if (query.branch_id === 19) {
        return {
          IsSuccess: true,
          Error: null,
          Data: [
            { id: 437, fullname: 'Третий Тестовый Врач', position: 'Акушер-гинеколог', photo: 'https://cdn.invalid/437.jpg' },
            { id: 439, fullname: 'Пятый Тестовый Врач', position: 'Врач УЗИ', photo: 'https://cdn.invalid/439.jpg' },
          ],
        };
      }
      throw new Error(`Unexpected branch ${query.branch_id}`);
    },
  });

  // Concurrent calls must coalesce via single-flight and STILL execute branch 2 & 19 sequentially!
  const [first, coalesced] = await Promise.all([
    service.getDoctorScope([
      { id: 2, name: 'Первый филиал', short_name: 'MD' },
      { id: 19, name: 'Второй Филиал', short_name: 'MD-2' },
    ]),
    service.getDoctorScope([
      { id: 2, name: 'Первый филиал', short_name: 'MD' },
      { id: 19, name: 'Второй Филиал', short_name: 'MD-2' },
    ]),
  ]);

  assert.equal(maxInFlight, 1, 'Branch bookingstaff fetches must be strictly sequential');
  assert.equal(fetchCalls, 2, 'Single-flight must coalesce concurrent doctor-scope callers');
  assert.equal(first.cached, false);
  assert.equal(coalesced.cached, true);
  assert.equal(first.ok, true);
  assert.equal(first.source, 'mydoc-live-api');
  assert.equal(first.doctors.length, 5);

  const byId = new Map(first.doctors.map(d => [d.id, d]));
  assert.equal(byId.get(437).roleKey, 'doctor-all');
  assert.deepEqual(byId.get(437).allowedBranchIds, [2, 19]);
  assert.deepEqual(byId.get(437).branchNames, ['MD', 'MD-2']);

  assert.equal(byId.get(439).roleKey, 'doctor-all');
  assert.deepEqual(byId.get(439).allowedBranchIds, [2, 19]);

  for (const mdOnlyId of [435, 436, 438]) {
    assert.equal(byId.get(mdOnlyId).roleKey, 'doctor-md-only');
    assert.deepEqual(byId.get(mdOnlyId).allowedBranchIds, [2]);
    assert.deepEqual(byId.get(mdOnlyId).branchNames, ['MD']);
  }

  // Doctor 436 had surname echoed in position ("Врач УЗИ Второй") -> must be purged to clean "Специалист #2"!
  assert.equal(byId.get(436).label, 'Специалист #2');

  // Strict zero-PII check: zero fullnames, zero photos, zero fullname keys.
  const scopeJson = JSON.stringify(first);
  for (const secret of ['Первый Тестовый', 'Второй', 'Третий', 'Четвёртый', 'Пятый', 'cdn.invalid', 'photo', 'fullname']) {
    assert.equal(scopeJson.includes(secret), false, `Doctor scope leaked: ${secret}`);
  }

  // Foreign branch rejected with 403.
  await assert.rejects(
    () => service.getDoctorScope([{ id: 999, name: 'Чужой' }]),
    err => err.status === 403 && err.code === 'BRANCH_NOT_ALLOWED',
  );

  // Subsequent call within 120s hits cache.
  fakeNow += 50_000;
  const cachedAgain = await service.getDoctorScope([
    { id: 2, short_name: 'MD' },
    { id: 19, short_name: 'MD-2' },
  ]);
  assert.equal(cachedAgain.cached, true);
  assert.equal(fetchCalls, 2);
});

test('scrubClinicalPii: strips IIN/BIN, IBAN, phones, emails, 3-word Cyrillic & Kazakh FIO while keeping clinical values', () => {
  const input = 'Пациент Нұрланов Ержан Қайратұлы, ИВАНОВ СЕРИК МАРАТОВИЧ, ИИН 910203350111, тел 8 707 222 33 44, почта test@clinic.invalid. АД 125/80, правая почка 105 x 48 мм.';
  const clean = scrubClinicalPii(input);
  assert.equal(clean.includes('Нұрланов'), false);
  assert.equal(clean.includes('ИВАНОВ'), false);
  assert.equal(clean.includes('910203350111'), false);
  assert.equal(clean.includes('707'), false);
  assert.equal(clean.includes('test@clinic.invalid'), false);
  assert.ok(clean.includes('АД 125/80'));
  assert.ok(clean.includes('правая почка 105 x 48 мм'));
});

test('extractClinicalSections: flat a:0:{} divider headers & non-contiguous MyDoc tuple indices', () => {
  const dividerPhp = `a:5:{${phpStr('Жалобы')}a:0:{}${phpStr('Основная')}${phpStr('Боль в пояснице')}${phpStr('Пустой раздел')}a:0:{}${phpStr('Заключение')}a:0:{}${phpStr('Итог')}${phpStr('Наблюдение')}}`;
  const parsedDivider = parsePhpSerialized(dividerPhp);
  assert.deepEqual(extractClinicalSections(parsedDivider), [
    { title: 'Жалобы', fields: [{ label: 'Основная', value: 'Боль в пояснице' }] },
    { title: 'Пустой раздел', fields: [] },
    { title: 'Заключение', fields: [{ label: 'Итог', value: 'Наблюдение' }] },
  ]);

  // Non-contiguous integer keys (e.g. PHP unset($rows[1]) leaving keys 0 and 2).
  const sparseTuplePhp = `a:2:{i:0;${phpSerialize(['Поле 1', 'input', '', '', '1,1,0', 'Значение 1'])}i:2;${phpSerialize(['Поле 2', 'textarea', '', '', '1,0,0', 'Значение 2'])}}`;
  const parsedSparse = parsePhpSerialized(sparseTuplePhp);
  assert.deepEqual(extractClinicalSections(parsedSparse, 'Осмотр'), [
    {
      title: 'Осмотр',
      fields: [
        { label: 'Поле 1', value: 'Значение 1' },
        { label: 'Поле 2', value: 'Значение 2' },
      ],
    },
  ]);
});

test('getProtocols & getTemplates: upstream IsSuccess:false rejection, empty Data:[], and cache immutability', async () => {
  let mode = 'reject';
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    fetchMyDoc: async () => {
      if (mode === 'reject') {
        return { IsSuccess: false, Error: 'RAW_SECRET_UPSTREAM_ERROR', Data: null };
      }
      if (mode === 'empty') {
        return { IsSuccess: true, Error: null, Data: [] };
      }
      return makeSyntheticPatientSeeingPayload();
    },
  });

  await assert.rejects(
    () => service.getProtocols(),
    err => err.status === 502 && err.code === 'UPSTREAM_REJECTED' && !err.message.includes('RAW_SECRET'),
  );

  mode = 'empty';
  const emptyProtocols = await service.getProtocols();
  assert.equal(emptyProtocols.ok, true);
  assert.equal(emptyProtocols.count, 0);
  assert.deepEqual(emptyProtocols.protocols, []);

  const emptyTemplates = await service.getTemplates();
  assert.equal(emptyTemplates.ok, true);
  assert.equal(emptyTemplates.cached, true);
  assert.deepEqual(emptyTemplates.templates, []);

  // Separate instance to verify structuredClone cache immutability.
  const service2 = createClinicalService({
    allowedBranchIds: [2, 19],
    fetchMyDoc: async () => makeSyntheticPatientSeeingPayload(),
  });
  const first = await service2.getProtocols();
  first.protocols[0].title = 'MUTATED_BY_CALLER';
  first.protocols[0].sections.push({ title: 'INJECTED', fields: [] });

  const second = await service2.getProtocols();
  assert.equal(second.cached, true);
  assert.equal(second.protocols[0].title, 'Ультразвуковое исследование почек');
  assert.equal(second.protocols[0].sections.length, 3);
});

test('getDoctorScope default branches & createClinicalService config guards', async () => {
  const seenBranchIds = [];
  const service = createClinicalService({
    allowedBranchIds: [2, 19],
    fetchMyDoc: async (path, query) => {
      assert.equal(path, 'bookingstaff');
      seenBranchIds.push(query.branch_id);
      return query.branch_id === 2
        ? [{ id: 10, fullname: 'Доктор Один', position: 'Терапевт', photo: '' }]
        : [{ id: 10, fullname: 'Доктор Один', position: 'Терапевт', photo: '' }];
    },
  });

  const res = await service.getDoctorScope();
  assert.deepEqual(seenBranchIds, [2, 19]);
  assert.equal(res.doctors.length, 1);
  assert.equal(res.doctors[0].roleKey, 'doctor-all');
  assert.deepEqual(res.doctors[0].branchNames, ['Первый филиал (MD)', 'Второй Филиал (MD-2)']);

  assert.throws(() => createClinicalService({ allowedBranchIds: [2] }), /CLINICAL_FETCH_REQUIRED/);
  assert.throws(() => createClinicalService({ fetchMyDoc: async () => [], allowedBranchIds: [] }), /INVALID_ALLOWED_BRANCH_IDS/);
  assert.throws(() => createClinicalService({ fetchMyDoc: async () => [], allowedBranchIds: [2], cacheTtlMs: 500 }), /INVALID_CACHE_TTL/);
});
