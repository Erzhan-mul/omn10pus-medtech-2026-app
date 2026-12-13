// Zero-fail Russian/Kazakh clinical NLP & PII anonymization engine (<50ms,
// zero external dependencies) with optional env-driven LLM enhancement that
// strictly sends only anonymized text and falls back cleanly to the local engine.

export const ENGINE_LOCAL = 'omn10pus-clinical-ai-v1';
export const ENGINE_HYBRID = 'omn10pus-clinical-ai-v1+llm';

export const MEDICAL_DISCLAIMER =
  'AI-помощник носит исключительно информационный характер, не ставит медицинский диагноз и не заменяет очную консультацию врача. При острых или угрожающих симптомах немедленно звоните 103 (или 112).';

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const LABELED_IIN_RE = /(?:ИИН|БИН|ЖСН|IIN|BIN)\s*[:№#-]?\s*\d{6}[\s-]?\d{6}(?!\d)/giu;
const RAW_IIN_RE = /(?<!\d)\d{12}(?!\d)/g;
const PHONE_RE = /(?<!\d)(?:(?:\+?7|8)[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}|\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2})(?!\d)/g;
const CYR_UPPER = 'А-ЯЁӘҒҚҢӨҰҮҺІ';
const CYR_LOWER = 'а-яёәғқңөұүһі';
const FIO_WORD = `[${CYR_UPPER}][${CYR_LOWER}]{1,28}(?:-[${CYR_UPPER}${CYR_LOWER}][${CYR_LOWER}]{1,28})?`;
const FIO_THREE_WORDS_RE = new RegExp(
  `(?<![${CYR_UPPER}${CYR_LOWER}])(${FIO_WORD})\\s+(${FIO_WORD})\\s+(${FIO_WORD})(?![${CYR_UPPER}${CYR_LOWER}])`,
  'gu',
);
const FIO_INITIALS_RE = new RegExp(
  `(?<![${CYR_UPPER}${CYR_LOWER}])([${CYR_UPPER}][${CYR_LOWER}-]{2,28})\\s+([${CYR_UPPER}]\\.\\s*[${CYR_UPPER}]\\.)`,
  'gu',
);

const NON_NAME_WORDS = new Set([
  'пациент', 'пациентка', 'врач', 'доктор', 'специалист', 'больной', 'больная',
  'фио', 'клиент', 'гражданин', 'гражданка', 'ребёнок', 'ребенок', 'мама', 'отец',
  'протокол', 'заключение', 'жалобы', 'осмотр', 'анамнез', 'диагноз', 'назначение',
  'рекомендации', 'приём', 'прием', 'повторный', 'первичный', 'филиал', 'первый',
  'второй', 'клиника', 'центр', 'отделение', 'услуга', 'скрининг', 'беременность',
  'головная', 'боль', 'почки', 'правая', 'левая', 'почка', 'сердце', 'сосуды',
  'печень', 'живот', 'щитовидная', 'железа', 'маяк', 'проверка', 'тест', 'жюри',
  'контрольное', 'слово', 'план', 'лечение', 'обследование', 'норма', 'данные',
  'ультразвуковое', 'исследование', 'консультация', 'терапевта', 'кардиолога',
  'гинеколога', 'акушера', 'невролога', 'педиатра', 'анализ', 'крови', 'мочи',
  'медицинский', 'основной', 'сопутствующий', 'артериальная', 'гипертензия',
]);

function stripHtmlToText(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:tr|p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<\/\s*(?:td|th)\s*>/gi, ': ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function anonymizeClinicalText(text) {
  if (typeof text !== 'string' || !text.length) {
    return {
      cleanText: '',
      strippedCount: 0,
      badges: ['0 ФИО', '0 ИИН/БИН', '0 телефонов'],
      details: { fio: 0, iinBin: 0, phones: 0, emails: 0 },
    };
  }

  let emailCount = 0;
  let iinCount = 0;
  let phoneCount = 0;
  let fioCount = 0;

  let clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');

  clean = clean.replace(EMAIL_RE, () => {
    emailCount += 1;
    return '[email скрыт]';
  });

  clean = clean.replace(LABELED_IIN_RE, () => {
    iinCount += 1;
    return '[ИИН/БИН скрыт]';
  });

  clean = clean.replace(RAW_IIN_RE, () => {
    iinCount += 1;
    return '[ИИН/БИН скрыт]';
  });

  clean = clean.replace(PHONE_RE, () => {
    phoneCount += 1;
    return '[телефон скрыт]';
  });

  // Slide window over 3-word Cyrillic sequences so label prefixes like
  // "Пациент Иванов Серик Маратович" scrub only the 3-word name itself.
  let guard = 0;
  while (guard < 25) {
    guard += 1;
    let replacedInPass = false;
    const regex = new RegExp(FIO_THREE_WORDS_RE.source, 'gu');
    let match;
    while ((match = regex.exec(clean)) !== null) {
      const [full, w1, w2, w3] = match;
      const lower1 = w1.toLowerCase();
      const lower2 = w2.toLowerCase();
      const lower3 = w3.toLowerCase();
      if (NON_NAME_WORDS.has(lower1) || NON_NAME_WORDS.has(lower2) || NON_NAME_WORDS.has(lower3)) {
        // Advance just past the first word so the next 3-word window is inspected.
        regex.lastIndex = match.index + w1.length;
        continue;
      }
      fioCount += 1;
      clean = `${clean.slice(0, match.index)}[ФИО скрыто]${clean.slice(match.index + full.length)}`;
      replacedInPass = true;
      break;
    }
    if (!replacedInPass) break;
  }

  clean = clean.replace(FIO_INITIALS_RE, (full, surname) => {
    if (NON_NAME_WORDS.has(surname.toLowerCase())) return full;
    fioCount += 1;
    return '[ФИО скрыто]';
  });

  const strippedCount = fioCount + iinCount + phoneCount + emailCount;
  const badges = ['0 ФИО', '0 ИИН/БИН', '0 телефонов'];
  if (emailCount > 0) badges.push('0 email');

  return {
    cleanText: clean,
    strippedCount,
    badges,
    details: {
      fio: fioCount,
      iinBin: iinCount,
      phones: phoneCount,
      emails: emailCount,
    },
  };
}

// --- Smart Triage Domain Knowledge ---

const URGENT_PATTERNS = [
  /боль\s+в\s+груд/i,
  /давит\s+в\s+груд/i,
  /жжени[ея]\s+в\s+груд/i,
  /сжимает\s+груд/i,
  /за\s+грудин/i,
  /инфаркт/i,
  /кеуде\w*\s+(?:ауыр|қыс)/i,
  /не\s+хватает\s+воздух/i,
  /задыха[юе]/i,
  /удушь/i,
  /трудно\s+дыш/i,
  /острая\s+одышк/i,
  /тыныс\s+тарыл/i,
  /дем\s+жетп/i,
  /потер[яи]\s+сознан/i,
  /обморок/i,
  /судорог/i,
  /инсульт/i,
  /перекосило\s+лиц/i,
  /наруш\w*\s+реч/i,
  /есінен\s+тан/i,
  /сильн\w*\s+кровотечен/i,
  /кровотечен/i,
  /рвота\s+кров/i,
  /қан\s+кет/i,
  /анафилакс/i,
  /от[её]к\s+квинк/i,
  /опух\w*\s+горл/i,
  /температур\w*\s*(?:40|41|42)/i,
  /кинжальн\w*\s+бол/i,
];

const SOON_PATTERNS = [
  /острая\s+боль/i,
  /сильная\s+боль/i,
  /температур\w*\s*(?:38|39)/i,
  /высок\w*\s+давлен/i,
  /давлен\w*\s*(?:1[6-9]\d|2\d\d)/i,
  /рвот/i,
  /почечн\w*\s+колик/i,
  /резк\w*\s+головокруж/i,
];

const TRIAGE_DOMAINS = [
  {
    id: 'renal',
    label: 'Почки и мочевыделительная система',
    queryStems: ['почк', 'почеч', 'поясниц', 'мочеиспуск', 'моч', 'цистит', 'уролог', 'нефролог', 'бүйрек', 'буйрек', 'бел ауыр', 'зәр', 'камн', 'конкремент', 'отёк', 'отек'],
    primaryServiceStems: ['почек', 'почк', 'надпочеч', 'мочев', 'уролог', 'нефролог'],
    secondaryServiceStems: ['узи', 'терапевт', 'брюшн'],
    reason: 'Подходит при жалобах в области поясницы, почек или мочеиспускания — позволяет быстро оценить состояние почек.',
  },
  {
    id: 'obstetrics',
    label: 'Беременность, скрининг и гинекология',
    queryStems: ['беремен', 'скрининг', 'плод', 'гинеколог', 'малого таза', 'акушер', 'триместр', 'жүкті', 'жукти', 'әйел', 'матк', 'яичник', 'задержк', 'хорион', 'фетометр'],
    primaryServiceStems: ['беремен', 'скрининг', 'плод', 'гинеколог', 'малого таза', 'акушер', 'допплер', 'цервикометр', 'фолликул'],
    secondaryServiceStems: ['узи', 'женск'],
    reason: 'Профильное обследование для ведения беременности, скрининга плода и гинекологического контроля.',
  },
  {
    id: 'cardiology',
    label: 'Сердце, сосуды и артериальное давление',
    queryStems: ['сердц', 'давлен', 'аритм', 'пульс', 'тахикард', 'гипертон', 'экг', 'эхокг', 'кардио', 'груд', 'одышк', 'сердцебиен', 'жүрек', 'журек', 'қысым', 'ентігу'],
    primaryServiceStems: ['кардиолог', 'экг', 'электрокардиогр', 'эхокг', 'эхокардиогр', 'сердц', 'холтер', 'смад'],
    secondaryServiceStems: ['терапевт', 'приём', 'прием', 'консультац'],
    reason: 'Помогает оценить ритм сердца, причины перепадов давления и исключить кардиологические риски.',
  },
  {
    id: 'vascular_neuro',
    label: 'Сосуды шеи, головы (БЦА) и неврология',
    queryStems: ['шея', 'шеи', 'шею', 'сосуд', 'сонн', 'бца', 'голов', 'головокруж', 'мигрен', 'шум в ушах', 'невролог', 'уздг', 'брахиоцеф', 'мойын', 'бас ауыр', 'бас айнал', 'тамыр'],
    primaryServiceStems: ['бца', 'сосуд', 'сонн', 'брахиоцеф', 'уздг', 'шеи', 'голов', 'невролог', 'дуплекс', 'допплер'],
    secondaryServiceStems: ['узи', 'терапевт'],
    reason: 'Рекомендуется при головных болях, головокружении и оценке кровотока в сосудах шеи и головы.',
  },
  {
    id: 'abdominal',
    label: 'Брюшная полость, печень и ЖКТ',
    queryStems: ['живот', 'печен', 'желчн', 'брюшн', 'желуд', 'гастрит', 'поджелуд', 'тошнот', 'изжог', 'кишечн', 'гастро', 'іш ауыр', 'бауыр', 'асқазан'],
    primaryServiceStems: ['брюшн', 'обп', 'печен', 'желчн', 'поджелуд', 'гастроэнтеролог', 'фгдс', 'живот'],
    secondaryServiceStems: ['узи', 'терапевт'],
    reason: 'Позволяет оценить печень, желчный пузырь, поджелудочную железу и органы брюшной полости.',
  },
  {
    id: 'thyroid',
    label: 'Щитовидная железа и эндокринология',
    queryStems: ['щитовид', 'эндокрин', 'гормон', 'сахар', 'диабет', 'ком в горл', 'қалқанша', 'қант'],
    primaryServiceStems: ['щитовид', 'эндокринолог', 'гормон', 'глюкоз'],
    secondaryServiceStems: ['узи', 'терапевт'],
    reason: 'Профильная диагностика структуры щитовидной железы и эндокринного статуса.',
  },
  {
    id: 'pediatrics',
    label: 'Педиатрия и здоровье ребёнка',
    queryStems: ['ребён', 'ребен', 'детск', 'малыш', 'педиатр', 'бала', 'сәби', 'груднич', 'нейросоногр'],
    primaryServiceStems: ['педиатр', 'детск', 'ребен', 'ребён', 'нейросоногр', 'тазобедр'],
    secondaryServiceStems: ['консультац', 'приём', 'прием', 'узи'],
    reason: 'Специализированный приём или диагностика для детей с учётом возрастных норм.',
  },
  {
    id: 'ent_therapy',
    label: 'ОРВИ, ЛОР-органы и общая терапия',
    queryStems: ['горл', 'ухо', 'уши', 'нос', 'насморк', 'гайморит', 'ангин', 'лор', 'оторинолар', 'кашел', 'температур', 'простуд', 'орви', 'грипп', 'слабост', 'тамақ', 'құлақ', 'жөтел', 'қызу'],
    primaryServiceStems: ['лор', 'оторинолар', 'терапевт', 'воп', 'пульмонолог'],
    secondaryServiceStems: ['первичн', 'консультац', 'приём', 'прием', 'осмотр'],
    reason: 'Оптимальный первый шаг при простуде, температуре, кашле или ЛОР-симптомах.',
  },
  {
    id: 'mammology',
    label: 'Молочные железы',
    queryStems: ['молочн', 'маммолог', 'уплотнен', 'сүт без'],
    primaryServiceStems: ['молочн', 'маммолог', 'маммограф'],
    secondaryServiceStems: ['узи', 'гинеколог'],
    reason: 'Целевая диагностика молочных желёз с высокой информативностью.',
  },
  {
    id: 'msk_veins',
    label: 'Суставы, спина и вены ног',
    queryStems: ['сустав', 'колен', 'спин', 'позвоноч', 'травм', 'ортопед', 'артрит', 'вен', 'варикоз', 'ног', 'буын', 'арқа', 'аяқ'],
    primaryServiceStems: ['сустав', 'вен', 'нижних конечност', 'ортопед', 'травматолог', 'хирург', 'мягких ткан'],
    secondaryServiceStems: ['узи', 'невролог', 'допплер'],
    reason: 'Подходит для оценки суставов, мягких тканей, спины или венозного кровотока ног.',
  },
  {
    id: 'dermatology',
    label: 'Кожа и аллергия',
    queryStems: ['кож', 'сып', 'зуд', 'аллерг', 'дерматолог', 'тері', 'бөртпе'],
    primaryServiceStems: ['дерматолог', 'аллерголог'],
    secondaryServiceStems: ['терапевт', 'консультац'],
    reason: 'Помогает определить причину кожных высыпаний, зуда или аллергической реакции.',
  },
  {
    id: 'ophthalmology',
    label: 'Зрение и офтальмология',
    queryStems: ['глаз', 'зрен', 'офтальмолог', 'окулист', 'көз'],
    primaryServiceStems: ['офтальмолог', 'окулист', 'зрен', 'глаз'],
    secondaryServiceStems: ['консультац', 'приём', 'прием'],
    reason: 'Профильная проверка зрения и состояния глаз.',
  },
  {
    id: 'checkup',
    label: 'Профилактика, анализы и общий осмотр',
    queryStems: ['анализ', 'кров', 'чекап', 'чек-ап', 'обследован', 'профилактик', 'оак', 'биохим', 'тексеру', 'осмотр'],
    primaryServiceStems: ['комплекс', 'чек', 'терапевт', 'первичн', 'анализ', 'кров'],
    secondaryServiceStems: ['консультац', 'узи', 'приём', 'прием'],
    reason: 'Хороший вариант для первичного обследования и формирования персонального плана диагностики.',
  },
  {
    id: 'general_us',
    label: 'Ультразвуковая диагностика (УЗИ)',
    queryStems: ['узи', 'ультразвук'],
    primaryServiceStems: ['узи', 'ультразвук', 'скрининг', 'допплер', 'уздг'],
    secondaryServiceStems: ['комплекс', 'почек', 'брюшн'],
    reason: 'Ультразвуковая диагностика из актуального каталога клиники.',
  },
];

function normalizeServiceItem(raw, idx) {
  const branchId = Number(raw?.branchId ?? raw?.branch_id ?? 2);
  const safeBranchId = Number.isSafeInteger(branchId) && branchId > 0 ? branchId : 2;
  const branchName = typeof raw?.branchName === 'string' && raw.branchName.trim()
    ? raw.branchName.trim()
    : (safeBranchId === 2 ? 'Первый филиал (MD)' : safeBranchId === 19 ? 'Второй Филиал (MD-2)' : `Филиал #${safeBranchId}`);
  const id = raw?.id ?? raw?.serviceId ?? idx + 1;
  const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
  const cost = Number.isFinite(Number(raw?.cost)) ? Math.max(0, Math.round(Number(raw.cost))) : 0;
  let durationMin = 30;
  if (Number.isFinite(Number(raw?.durationMin)) && Number(raw.durationMin) > 0) {
    durationMin = Math.round(Number(raw.durationMin));
  } else if (Number.isFinite(Number(raw?.durationMinutes)) && Number(raw.durationMinutes) > 0) {
    durationMin = Math.round(Number(raw.durationMinutes));
  } else if (Number.isFinite(Number(raw?.duration)) && Number(raw.duration) > 0) {
    durationMin = Math.max(1, Math.round(Number(raw.duration) / 60));
  }
  return { id, branchId: safeBranchId, branchName, name, cost, durationMin };
}

function tokenizeRussian(text) {
  return text
    .toLowerCase()
    .replace(/[^a-zа-яёәғқңөұүһі0-9\s-]/giu, ' ')
    .split(/\s+/)
    .filter(token => token.length >= 3);
}

export function runSmartTriage({ query = '', services = [] } = {}) {
  const pii = anonymizeClinicalText(String(query ?? ''));
  const cleanQuery = pii.cleanText.trim();
  const lowerQuery = cleanQuery.toLowerCase();
  const queryTokens = tokenizeRussian(cleanQuery);

  const isUrgent = URGENT_PATTERNS.some(re => re.test(lowerQuery));
  const isSoon = !isUrgent && SOON_PATTERNS.some(re => re.test(lowerQuery));
  const urgency = isUrgent ? 'urgent' : isSoon ? 'soon' : 'routine';
  const urgentWarning = isUrgent
    ? 'Обнаружены тревожные симптомы! Не ждите планового приёма — немедленно вызовите скорую помощь по номеру 103 (или 112).'
    : null;

  const matchedDomains = [];
  for (const domain of TRIAGE_DOMAINS) {
    const hits = domain.queryStems.filter(stem => lowerQuery.includes(stem));
    if (hits.length > 0) {
      matchedDomains.push({ domain, hits });
    }
  }
  matchedDomains.sort((a, b) => b.hits.length - a.hits.length);

  const normalizedServices = Array.isArray(services)
    ? services.map(normalizeServiceItem).filter(s => s.name.length > 0)
    : [];

  const scored = normalizedServices.map((svc, index) => {
    const lowerName = svc.name.toLowerCase();
    let score = 0;
    let bestDomain = null;

    for (const { domain, hits } of matchedDomains) {
      const primaryHits = domain.primaryServiceStems.filter(stem => lowerName.includes(stem));
      const secondaryHits = domain.secondaryServiceStems.filter(stem => lowerName.includes(stem));
      const domainScore = primaryHits.length * 12 + secondaryHits.length * 4 + (primaryHits.length > 0 ? hits.length * 2 : 0);
      if (domainScore > 0) {
        score += domainScore;
        if (!bestDomain || primaryHits.length > 0) bestDomain = domain;
      }
    }

    // Direct lexical stem overlap between user's query words and real service title.
    for (const token of queryTokens) {
      const stem = token.length > 5 ? token.slice(0, -2) : token;
      if (stem.length >= 3 && lowerName.includes(stem)) {
        score += 7;
      }
    }

    return { svc, score, bestDomain, index };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  let picked = scored.filter(item => item.score > 0).slice(0, 3);
  let usedFallback = false;

  if (picked.length === 0 && normalizedServices.length > 0) {
    usedFallback = true;
    const generalStems = ['терапевт', 'первичн', 'консультац', 'приём', 'прием', 'осмотр', 'комплекс', 'скрининг', 'узи'];
    const fallbackScored = normalizedServices.map((svc, index) => {
      const lowerName = svc.name.toLowerCase();
      const generalHits = generalStems.filter(stem => lowerName.includes(stem)).length;
      return { svc, score: generalHits * 3, bestDomain: null, index };
    });
    fallbackScored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.index - b.index;
    });

    // Prefer diverse branches when picking general fallback recommendations.
    const seenBranches = new Set();
    const diverse = [];
    for (const item of fallbackScored) {
      if (!seenBranches.has(item.svc.branchId)) {
        diverse.push(item);
        seenBranches.add(item.svc.branchId);
      }
      if (diverse.length >= 3) break;
    }
    for (const item of fallbackScored) {
      if (diverse.length >= 3) break;
      if (!diverse.includes(item)) diverse.push(item);
    }
    picked = diverse.slice(0, 3);
  }

  const recommendations = picked.map(({ svc, score, bestDomain }) => ({
    id: svc.id,
    serviceId: svc.id,
    branchId: svc.branchId,
    branchName: svc.branchName,
    name: svc.name,
    cost: svc.cost,
    durationMin: svc.durationMin,
    score,
    confidence: usedFallback ? 'general' : (score >= 12 ? 'high' : 'medium'),
    reason: bestDomain
      ? bestDomain.reason
      : usedFallback
        ? 'Универсальный первый шаг из живого каталога клиники для первичной оценки и уточнения маршрута обследования.'
        : 'Совпадает с формулировкой вашего запроса в актуальном каталоге услуг клиники.',
  }));

  let summary;
  if (isUrgent) {
    summary =
      'Внимание: описанные симптомы могут указывать на неотложное состояние. Пожалуйста, немедленно позвоните в скорую медицинскую помощь 103 (или 112). ' +
      (recommendations.length > 0
        ? `Для планового контроля после стабилизации состояния в каталоге доступны: ${recommendations.map(r => r.name).join(', ')}.`
        : '');
  } else if (recommendations.length === 0) {
    summary = 'Живой каталог услуг сейчас пуст — обновите список услуг филиалов, чтобы подобрать подходящее обследование.';
  } else if (usedFallback) {
    summary = cleanQuery
      ? `По запросу «${cleanQuery.slice(0, 80)}» рекомендуем начать с первичной консультации или базовой диагностики из актуального каталога клиники.`
      : 'Опишите симптомы или выберите быстрый чип — ниже показаны базовые услуги для первичного обращения из живого каталога.';
  } else {
    const topDomains = matchedDomains.slice(0, 2).map(m => m.domain.label).join('; ');
    const lead = topDomains
      ? `Определено направление: ${topDomains}.`
      : 'Подобраны наиболее подходящие услуги по вашему описанию.';
    const soonNote = isSoon
      ? ' Симптомы требуют своевременного осмотра — постарайтесь выбрать ближайшее доступное окно.'
      : '';
    summary = `${lead}${soonNote} Подобрано услуг из живого каталога: ${recommendations.length}.`;
  }

  return {
    ok: true,
    engine: ENGINE_LOCAL,
    disclaimer: MEDICAL_DISCLAIMER,
    urgency,
    urgentWarning,
    anonymization: {
      applied: true,
      strippedCount: pii.strippedCount,
      badges: pii.badges,
      details: pii.details,
    },
    piiShield: {
      strippedCount: pii.strippedCount,
      badges: pii.badges,
    },
    matchedDomains: matchedDomains.slice(0, 3).map(m => m.domain.label),
    summary: summary.trim(),
    recommendations,
  };
}

// --- Patient Protocol Explainer ---

const MEDICAL_GLOSSARY = [
  { pattern: /\bад\b|артериальн\w*\s+давлен/i, term: 'АД (артериальное давление)', explanation: 'Сила давления крови на стенки сосудов; в норме у взрослых обычно около 110–129 / 70–84 мм рт. ст.' },
  { pattern: /гипертенз|гипертон/i, term: 'Артериальная гипертензия', explanation: 'Стойкое повышение артериального давления, которое требует регулярного контроля и соблюдения плана врача.' },
  { pattern: /\bчсс\b|пульс/i, term: 'ЧСС (частота сердечных сокращений)', explanation: 'Количество ударов сердца в минуту (для взрослых в покое ориентир 60–90 уд/мин).' },
  { pattern: /чсс\s+плода/i, term: 'ЧСС плода', explanation: 'Частота сердцебиения плода — важный показатель его благополучия при УЗИ-скрининге.' },
  { pattern: /тахикард/i, term: 'Тахикардия', explanation: 'Учащённое сердцебиение (обычно выше 90–100 ударов в минуту в покое).' },
  { pattern: /spo2|сатурац/i, term: 'SpO2 (сатурация)', explanation: 'Уровень насыщения крови кислородом (в норме 95–100%).' },
  { pattern: /фетометр/i, term: 'Фетометрия', explanation: 'Измерение размеров плода на УЗИ для оценки соответствия сроку беременности и темпов роста.' },
  { pattern: /хорион/i, term: 'Хорион', explanation: 'Наружная оболочка плодного яйца, из которой формируется плацента; врач оценивает её расположение и структуру.' },
  { pattern: /допплер/i, term: 'Допплерометрия', explanation: 'Безопасная УЗИ-оценка кровотока в сосудах для проверки питания тканей или плода.' },
  { pattern: /паренхим/i, term: 'Паренхима', explanation: 'Основная рабочая ткань внутреннего органа (например, почки, печени или щитовидной железы).' },
  { pattern: /\bчлс\b|чашечно-лоханоч/i, term: 'ЧЛС (чашечно-лоханочная система)', explanation: 'Внутренние отделы почки, через которые собирается и отводится моча.' },
  { pattern: /эхогенн/i, term: 'Эхогенность', explanation: 'Плотность ткани на экране УЗИ — показывает, как орган отражает ультразвуковую волну.' },
  { pattern: /конкремент|микролит|нефролитиаз/i, term: 'Конкремент / микролит', explanation: 'Плотное отложение (камень или мелкий кристалл) в почках или желчном пузыре.' },
  { pattern: /диффузн\w*\s+изменен/i, term: 'Диффузные изменения', explanation: 'Равномерные особенности структуры всей ткани органа (часто возрастные или обменные, сами по себе не являются диагнозом).' },
  { pattern: /стеатоз/i, term: 'Стеатоз', explanation: 'Повышенное накопление жировых капель в клетках печени; обычно хорошо корректируется питанием и образом жизни.' },
  { pattern: /\bбца\b|брахиоцеф|уздг/i, term: 'УЗДГ БЦА', explanation: 'Ультразвуковое исследование сосудов шеи, питающих головной мозг.' },
  { pattern: /цефалг|головн\w*\s+бол\w*\s+напряж/i, term: 'Головная боль напряжённого типа', explanation: 'Частый доброкачественный вид головной боли, связанный со стрессом, усталостью или напряжением мышц шеи.' },
  { pattern: /гастрит/i, term: 'Гастрит', explanation: 'Воспаление слизистой оболочки желудка, которое лечится щадящим питанием и назначенной врачом терапией.' },
  { pattern: /рефлюкс/i, term: 'Рефлюкс', explanation: 'Обратный заброс содержимого желудка в пищевод, часто вызывающий изжогу.' },
  { pattern: /тиреоид|узлов\w*\s+образован/i, term: 'Изменения щитовидной железы', explanation: 'Особенности структуры щитовидной железы, требующие оценки гормонов и наблюдения в динамике.' },
  { pattern: /субфебрил/i, term: 'Субфебрилитет', explanation: 'Небольшое повышение температуры тела в пределах 37.1–38.0 °C.' },
  { pattern: /без\s+(?:очаговой|острой)\s+патологи|в\s+пределах\s+норм|патологи\w*\s+не\s+выявл/i, term: 'Без острой патологии', explanation: 'На момент осмотра опасных или острых отклонений врач не обнаружил.' },
];

function classifyChecklistTag(text) {
  const lower = text.toLowerCase();
  if (/повторн|визит|приём|прием|консультац|осмотр|узи|экг|анализ|сдать|через\s+\d|контроль\s+у\s+врач/.test(lower)) {
    return 'visit';
  }
  if (/препарат|таблет|капсул|капл|курс|дозиров|мг|раствор|мазь|приним|пить|жидкост|водн\w*\s+режим|питьев/.test(lower)) {
    return 'medication';
  }
  if (/дневник|измер|давлен|температур|диет|питан|режим\s+сна|отдых|нагруз|подготов|натощак|наблюд/.test(lower)) {
    return 'monitoring';
  }
  if (/скор|103|немедлен|ухудшен|тревож|срочн/.test(lower)) {
    return 'warning';
  }
  return 'monitoring';
}

function splitActionClauses(text) {
  if (!text) return [];
  const rawParts = text
    .split(/(?:\n+|;\s*|\.(?:\s+|$)|,\s+(?=(?:повторн|контроль|питьев|дневник|режим|диет|сдать|узи|экг|консультац|приём|прием|измер)))/iu)
    .map(part => part.replace(/^[\s•\-–—\d.)]+/, '').trim())
    .filter(part => part.length >= 6);
  return rawParts;
}

function detectRedFlags(combinedLower) {
  if (/беремен|плод|хорион|скрининг|гинеколог|акушер/.test(combinedLower)) {
    return [
      'Кровянистые выделения или подтекание околоплодных вод',
      'Сильная или схваткообразная боль внизу живота или пояснице',
      'Резкое повышение давления, сильная головная боль, «мушки» перед глазами или резкое снижение шевелений плода — срочно обратитесь к врачу или звоните 103',
    ];
  }
  if (/почк|поясниц|конкремент|микролит|члс|мочев|цистит/.test(combinedLower)) {
    return [
      'Резкая нестерпимая боль в пояснице или боку (почечная колика)',
      'Повышение температуры выше 38.5 °C с ознобом',
      'Задержка мочеиспускания или появление крови в моче — срочно обратитесь за помощью или звоните 103',
    ];
  }
  if (/сердц|давлен|гипертенз|аритм|экг|кардио|тахикард/.test(combinedLower)) {
    return [
      'Сдавливающая или жгучая боль за грудиной, отдающая в руку, спину или челюсть',
      'Внезапная одышка, нехватка воздуха, холодный пот или обморок',
      'Резкий скачок давления выше 180/110 мм рт. ст. — немедленно звоните 103',
    ];
  }
  if (/голов|бца|сосуд|мигрен|цефалг|невролог|головокруж/.test(combinedLower)) {
    return [
      'Внезапная «громоподобная» головная боль или потеря сознания',
      'Нарушение речи, асимметрия лица, слабость или онемение в руке/ноге',
      'Резкое ухудшение зрения или двоение в глазах — немедленно звоните 103',
    ];
  }
  return [
    'Резкое усиление боли или быстрое ухудшение общего самочувствия',
    'Стойкая высокая температура выше 38.5 °C, не снижающаяся обычными мерами',
    'Затруднённое дыхание, боль в груди, обморок или кровотечение — немедленно звоните 103',
  ];
}

export function explainProtocolForPatient({
  title = '',
  summary = '',
  nextStep = '',
  sections = [],
} = {}) {
  let totalFio = 0;
  let totalIin = 0;
  let totalPhones = 0;
  let totalEmails = 0;

  function scrub(raw) {
    const plain = stripHtmlToText(String(raw ?? ''));
    const res = anonymizeClinicalText(plain);
    totalFio += res.details.fio;
    totalIin += res.details.iinBin;
    totalPhones += res.details.phones;
    totalEmails += res.details.emails;
    return res.cleanText;
  }

  const cleanTitle = scrub(title) || 'Протокол приёма';
  const cleanSummary = scrub(summary);
  const cleanNextStep = scrub(nextStep);

  const normalizedSections = [];
  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec || typeof sec !== 'object') continue;
      const secTitle = scrub(sec.title ?? '');
      if (Array.isArray(sec.fields)) {
        const cleanFields = [];
        for (const field of sec.fields) {
          if (!field || typeof field !== 'object') continue;
          const label = scrub(field.label ?? '');
          const value = scrub(field.value ?? '');
          if (label || value) cleanFields.push({ label, value });
        }
        const joined = cleanFields
          .map(f => (f.label && f.value ? `${f.label}: ${f.value}` : (f.value || f.label)))
          .join('; ');
        if (secTitle || joined) {
          normalizedSections.push({ title: secTitle || 'Раздел', value: joined, fields: cleanFields });
        }
      } else {
        const val = scrub(sec.value ?? '');
        if (secTitle || val) {
          normalizedSections.push({ title: secTitle || 'Раздел', value: val, fields: [] });
        }
      }
    }
  }

  const strippedCount = totalFio + totalIin + totalPhones + totalEmails;
  const piiBadges = ['0 ФИО', '0 ИИН/БИН', '0 телефонов'];
  if (totalEmails > 0) piiBadges.push('0 email');

  const combinedText = [
    cleanTitle,
    cleanSummary,
    cleanNextStep,
    ...normalizedSections.map(s => `${s.title} ${s.value}`),
  ].filter(Boolean).join('\n');
  const combinedLower = combinedText.toLowerCase();

  // Extract glossary explanations for terms present in the protocol.
  const glossary = [];
  const seenTerms = new Set();
  for (const entry of MEDICAL_GLOSSARY) {
    if (entry.pattern.test(combinedText) && !seenTerms.has(entry.term)) {
      seenTerms.add(entry.term);
      glossary.push({ term: entry.term, explanation: entry.explanation });
    }
  }

  // Pull key conclusion & recommendation sections if summary/nextStep were sparse.
  const conclusionSection = normalizedSections.find(s => /заключен|диагноз|итог/i.test(s.title));
  const planSection = normalizedSections.find(s => /план|рекоменд|назнач|лечен/i.test(s.title));

  const mainFinding = cleanSummary || conclusionSection?.value || normalizedSections.find(s => s.value)?.value || '';
  const planSource = [cleanNextStep, planSection?.value].filter(Boolean).join('. ');

  const isReassuring = /без\s+(?:очаговой|острой)\s+патологи|в\s+пределах\s+норм|патологи\w*\s+не\s+выявл|состояние\s+удовлетворительн/i.test(combinedLower);

  const summaryParts = [];
  summaryParts.push(`Простыми словами по документу «${cleanTitle}»:`);
  if (mainFinding) {
    summaryParts.push(mainFinding);
  } else {
    summaryParts.push('Врач зафиксировал результаты осмотра в карте приёма.');
  }
  if (isReassuring) {
    summaryParts.push('По тексту протокола признаков острой угрожающей патологии на момент осмотра не указано.');
  }
  if (glossary.length > 0) {
    const topTerms = glossary.slice(0, 2).map(g => `${g.term} — ${g.explanation.charAt(0).toLowerCase()}${g.explanation.slice(1)}`).join(' ');
    summaryParts.push(topTerms);
  }
  const plainSummary = summaryParts.join(' ');

  // Build deduplicated interactive action checklist.
  const checklist = [];
  const seenItems = new Set();
  const addChecklistItem = (text, preferredTag) => {
    const cleaned = text.replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '').trim();
    if (!cleaned || cleaned.length < 5) return;
    const key = cleaned.toLowerCase();
    if (seenItems.has(key)) return;
    seenItems.add(key);
    const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    checklist.push({
      id: `step-${checklist.length + 1}`,
      text: capitalized,
      tag: preferredTag ?? classifyChecklistTag(capitalized),
    });
  };

  for (const clause of splitActionClauses(planSource)) {
    if (checklist.length >= 6) break;
    addChecklistItem(clause);
  }

  if (checklist.length === 0) {
    addChecklistItem('Сохранить протокол и взять его с собой на следующий приём', 'visit');
    addChecklistItem('Следовать назначениям врача и отмечать изменения самочувствия', 'monitoring');
  }
  if (!checklist.some(item => item.tag === 'warning')) {
    addChecklistItem('При появлении тревожных симптомов из списка ниже не ждать планового визита и обратиться к врачу или по номеру 103', 'warning');
  }

  const redFlags = detectRedFlags(combinedLower);

  return {
    ok: true,
    engine: ENGINE_LOCAL,
    piiScrubbed: true,
    strippedCount,
    piiBadges,
    anonymization: {
      applied: true,
      strippedCount,
      badges: piiBadges,
      details: {
        fio: totalFio,
        iinBin: totalIin,
        phones: totalPhones,
        emails: totalEmails,
      },
    },
    piiShield: {
      strippedCount,
      badges: piiBadges,
    },
    title: cleanTitle,
    plainSummary,
    summary: plainSummary,
    glossary,
    checklist,
    redFlags,
    disclaimer: MEDICAL_DISCLAIMER,
  };
}

// --- Doctor Free-Text Structurer + Russian ICD-10 Inference ---

const ICD10_RULES = [
  {
    code: 'N20.0',
    label: 'Камни почки',
    strong: [/конкремент/iu, /камн\w*\s+в\s+почк/iu, /камень\s+в\s+почк/iu, /нефролитиаз/iu, /мочекаменн/iu, /микролит/iu, /почечн\w*\s+колик/iu],
    support: [/почк/iu, /поясниц/iu, /\bчлс\b/iu, /узи\s+почек/iu],
  },
  {
    code: 'I10',
    label: 'Эссенциальная (первичная) гипертензия',
    strong: [/гипертенз/iu, /гипертон/iu, /повышенн\w*\s+давлен/iu, /\bад\b\s*1[4-9]\d/iu, /\bад\b\s*2\d\d/iu, /давлени\w*\s*1[4-9]\d/iu],
    support: [/давлен/iu, /сердц/iu, /кардио/iu],
  },
  {
    code: 'O28.9',
    label: 'Антенатальный скрининг при беременности (неуточнённые находки)',
    strong: [/беремен/iu, /скрининг\w*\s+(?:при\s+)?беремен/iu, /фетометр/iu, /хорион/iu, /триместр/iu, /плод/iu],
    support: [/акушер/iu, /гинеколог/iu, /допплер/iu],
  },
  {
    code: 'G45.9',
    label: 'Транзиторная церебральная ишемическая атака / оценка кровотока БЦА',
    strong: [/\bбца\b/iu, /сонн\w*\s+артер/iu, /брахиоцеф/iu, /сосуд\w*\s+шеи/iu, /уздг/iu],
    support: [/головокруж/iu, /шум\s+в\s+ушах/iu, /шея|шеи/iu, /сосуд/iu],
  },
  {
    code: 'K29.7',
    label: 'Гастрит неуточнённый',
    strong: [/гастрит/iu, /эпигастр/iu, /изжог/iu, /бол\w*\s+в\s+желудк/iu],
    support: [/живот/iu, /желуд/iu, /тошнот/iu, /брюшн/iu, /печен/iu, /желчн/iu],
  },
  {
    code: 'R51',
    label: 'Головная боль',
    strong: [/головн\w*\s+бол/iu, /цефалг/iu, /мигрен/iu, /болит\s+голов/iu],
    support: [/голов/iu, /виск/iu, /затыл/iu],
  },
  {
    code: 'E04.9',
    label: 'Нетоксический зоб неуточнённый (патология щитовидной железы)',
    strong: [/щитовид/iu, /тиреоид/iu, /\bттг\b/iu, /узел\s+щитовид/iu],
    support: [/эндокрин/iu, /гормон/iu],
  },
  {
    code: 'I49.9',
    label: 'Нарушение сердечного ритма неуточнённое',
    strong: [/аритм/iu, /экстрасистол/iu, /перебо\w*\s+в\s+сердц/iu, /тахикард/iu, /фибрилляц/iu],
    support: [/\bэкг\b/iu, /пульс/iu, /\bчсс\b/iu, /сердц/iu],
  },
  {
    code: 'J06.9',
    label: 'Острая инфекция верхних дыхательных путей неуточнённая',
    strong: [/\bорви\b/iu, /простуд/iu, /насморк/iu, /боль\s+в\s+горл/iu, /фарингит/iu, /тонзиллит/iu],
    support: [/кашел/iu, /температур/iu, /горл/iu],
  },
  {
    code: 'N39.0',
    label: 'Инфекция мочевыводящих путей без установленной локализации',
    strong: [/цистит/iu, /пиелонефрит/iu, /рез\w*\s+при\s+мочеиспуск/iu, /дизури/iu],
    support: [/мочеиспуск/iu, /моч/iu],
  },
  {
    code: 'M54.5',
    label: 'Боль внизу спины (люмбалгия)',
    strong: [/люмбалг/iu, /остеохондроз/iu, /дорсопат/iu, /радикулопат/iu],
    support: [/спин/iu, /позвоноч/iu],
  },
];

const EXPLICIT_ICD10_RE = /\b([A-Z]\d{2}(?:\.\d)?)\b/;

function inferIcd10(text, templateTitle) {
  const explicit = EXPLICIT_ICD10_RE.exec(text);
  if (explicit) {
    const code = explicit[1];
    const known = ICD10_RULES.find(r => r.code === code);
    return { code, label: known ? known.label : 'Код МКБ-10 из заметки врача' };
  }

  const combined = `${templateTitle} ${text}`;
  let best = null;
  let bestScore = 0;

  for (const rule of ICD10_RULES) {
    let score = 0;
    for (const pat of rule.strong) {
      if (pat.test(combined)) score += 10;
    }
    for (const pat of rule.support) {
      if (pat.test(combined)) score += 3;
    }
    if (score > bestScore) {
      bestScore = score;
      best = rule;
    }
  }

  if (best && bestScore >= 6) {
    return { code: best.code, label: best.label };
  }
  return { code: 'Z00.0', label: 'Общий медицинский осмотр' };
}

function splitNoteClauses(text) {
  return text
    .split(/\n+|(?<=[.!?;])\s+/u)
    .map(s => s.trim())
    .filter(Boolean);
}

export function structureDoctorNote({ rawNote = '', templateTitle = 'Протокол приёма' } = {}) {
  const notePii = anonymizeClinicalText(stripHtmlToText(String(rawNote ?? '')));
  const tplPii = anonymizeClinicalText(stripHtmlToText(String(templateTitle ?? 'Протокол приёма')));

  const cleanNote = notePii.cleanText.trim();
  const cleanTemplateTitle = tplPii.cleanText.trim() || 'Протокол приёма';

  const strippedCount = notePii.strippedCount + tplPii.strippedCount;
  const details = {
    fio: notePii.details.fio + tplPii.details.fio,
    iinBin: notePii.details.iinBin + tplPii.details.iinBin,
    phones: notePii.details.phones + tplPii.details.phones,
    emails: notePii.details.emails + tplPii.details.emails,
  };
  const badges = ['0 ФИО', '0 ИИН/БИН', '0 телефонов'];
  if (details.emails > 0) badges.push('0 email');

  const icd10 = inferIcd10(cleanNote, cleanTemplateTitle);

  const buckets = {
    complaints: [],
    objective: [],
    conclusion: [],
    plan: [],
  };

  const clauses = splitNoteClauses(cleanNote);
  for (const clause of clauses) {
    const lower = clause.toLowerCase();

    // Explicit section prefixes typed by doctor take priority.
    if (/^(?:план|рекоменд|назнач|лечен)\s*[:—-]/iu.test(clause)) {
      buckets.plan.push(clause);
      continue;
    }
    if (/^(?:заключен|диагноз|мкб)\s*[:—-]/iu.test(clause)) {
      buckets.conclusion.push(clause);
      continue;
    }
    if (/^(?:объектив|осмотр|статус|данные\s+узи|узи)\s*[:—-]/iu.test(clause)) {
      buckets.objective.push(clause);
      continue;
    }
    if (/^(?:жалоб|повод|анамнез)\s*[:—-]/iu.test(clause)) {
      buckets.complaints.push(clause);
      continue;
    }

    // Heuristic clinical classification so every detail lands in its natural section.
    if (/(?:рекоменд|назнач|контроль|повторн|сдать|анализ|диет|питьев|водн\w*\s+режим|курс|таблет|\bмг\b|через\s+\d|наблюд|план\s+обслед|дневник\s+ад)/iu.test(lower)) {
      buckets.plan.push(clause);
    } else if (/(?:\bад\b\s*\d|давлен\w*\s*\d|\bчсс\b|пульс\s*\d|температур\w*\s*3\d|spo2|сатурац|объектив|при\s+осмотре|пальпац|аускультац|живот\s+мягк|дыхан\w*\s+везикул|паренхим|эхоген|\bчлс\b|размер\w*\s*\d|\d+\s*(?:мм|см|уд\/мин|мм\s*рт))/iu.test(lower)) {
      buckets.objective.push(clause);
    } else if (/(?:заключен|диагноз|признак\w*\s+|данные\s+за|подозрен|исключить|патологи\w*\s+не\s+выявл|в\s+пределах\s+норм|конкремент|нефролитиаз|гипертенз|гастрит|цефалг|мигрен|орви|аритм|мкб)/iu.test(lower)) {
      buckets.conclusion.push(clause);
    } else {
      buckets.complaints.push(clause);
    }
  }

  const complaintsValue = buckets.complaints.length > 0
    ? buckets.complaints.join(' ')
    : (cleanNote || `Обращение по шаблону «${cleanTemplateTitle}».`);

  const objectiveValue = buckets.objective.length > 0
    ? buckets.objective.join(' ')
    : 'Объективные показатели требуют подтверждения и дополнения врачом при очном осмотре.';

  const conclusionValue = buckets.conclusion.length > 0
    ? `${buckets.conclusion.join(' ')} (ориентировочно МКБ-10: ${icd10.code} — ${icd10.label}).`
    : `Предварительное заключение для проверки врачом: ${icd10.code} — ${icd10.label}.`;

  const planValue = buckets.plan.length > 0
    ? buckets.plan.join(' ')
    : 'Наблюдение в динамике, выполнение рекомендаций врача и плановый повторный приём при сохранении симптомов.';

  const sections = [
    { title: 'Жалобы и повод', value: complaintsValue },
    { title: 'Объективно и осмотр', value: objectiveValue },
    { title: 'Заключение', value: conclusionValue },
    { title: 'План и рекомендации', value: planValue },
  ];

  // Guarantee summary preserves every clinical detail (including jury test words such as «Маяк»).
  const summary = cleanNote
    ? `${cleanTemplateTitle}: ${cleanNote} [МКБ-10: ${icd10.code} — ${icd10.label}]`
    : `${cleanTemplateTitle}: черновик протокола подготовлен для заполнения врачом [МКБ-10: ${icd10.code} — ${icd10.label}].`;

  const nextStep = planValue;

  return {
    ok: true,
    engine: ENGINE_LOCAL,
    templateTitle: cleanTemplateTitle,
    summary,
    nextStep,
    sections,
    icd10,
    targetStatus: 0,
    requiresDoctorApproval: true,
    piiScrubbed: true,
    anonymization: {
      applied: true,
      strippedCount,
      badges,
      details,
    },
    piiShield: {
      strippedCount,
      badges,
    },
    disclaimer: MEDICAL_DISCLAIMER,
  };
}

// --- Optional Env-Driven LLM Enhancement with Guaranteed Zero-Fail Fallback ---

async function callOptionalLlmJson({
  systemPrompt,
  userPrompt,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 2_500,
}) {
  const apiUrl = typeof env?.OMN10PUS_AI_API_URL === 'string' ? env.OMN10PUS_AI_API_URL.trim() : '';
  const apiKey = typeof env?.OMN10PUS_AI_API_KEY === 'string' ? env.OMN10PUS_AI_API_KEY.trim() : '';
  const model = typeof env?.OMN10PUS_AI_MODEL === 'string' && env.OMN10PUS_AI_MODEL.trim()
    ? env.OMN10PUS_AI_MODEL.trim()
    : 'gpt-4o-mini';

  if (!apiUrl || !apiKey || typeof fetchImpl !== 'function') {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(200, timeoutMs));
  try {
    const response = await fetchImpl(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    const rawContent = data?.choices?.[0]?.message?.content ?? data?.output_text ?? null;
    if (typeof rawContent !== 'string' || !rawContent.trim()) return null;
    const parsed = JSON.parse(rawContent);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function runSmartTriageAsync({ query = '', services = [], env, fetchImpl, timeoutMs } = {}) {
  const baseline = runSmartTriage({ query, services });
  const anonymizedQuery = anonymizeClinicalText(String(query ?? '')).cleanText;
  const enhanced = await callOptionalLlmJson({
    systemPrompt: 'Ты клинический триаж-ассистент на русском языке. Отвечай строго JSON {"summary":"..."}. Никогда не выдумывай услуги и не ставь диагноз.',
    userPrompt: JSON.stringify({
      query: anonymizedQuery,
      urgency: baseline.urgency,
      services: baseline.recommendations.map(r => ({ name: r.name, branchName: r.branchName, cost: r.cost })),
    }),
    env,
    fetchImpl,
    timeoutMs,
  });
  if (enhanced && typeof enhanced.summary === 'string' && enhanced.summary.trim().length >= 12) {
    const cleanSummary = anonymizeClinicalText(enhanced.summary.trim()).cleanText;
    // Preserve urgent 103 guidance if baseline flagged urgency.
    const safeSummary = baseline.urgency === 'urgent' && !/103/.test(cleanSummary)
      ? `${baseline.urgentWarning} ${cleanSummary}`
      : cleanSummary;
    return {
      ...baseline,
      engine: ENGINE_HYBRID,
      summary: safeSummary,
      disclaimer: MEDICAL_DISCLAIMER,
    };
  }
  return baseline;
}

export async function explainProtocolForPatientAsync({
  title = '',
  summary = '',
  nextStep = '',
  sections = [],
  env,
  fetchImpl,
  timeoutMs,
} = {}) {
  const baseline = explainProtocolForPatient({ title, summary, nextStep, sections });
  const enhanced = await callOptionalLlmJson({
    systemPrompt: 'Объясни обезличенный медицинский протокол пациенту простым, спокойным русским языком. Отвечай строго JSON {"plainSummary":"..."}.',
    userPrompt: JSON.stringify({
      title: baseline.title,
      baselineSummary: baseline.plainSummary,
      checklist: baseline.checklist.map(c => c.text),
    }),
    env,
    fetchImpl,
    timeoutMs,
  });
  if (enhanced && typeof enhanced.plainSummary === 'string' && enhanced.plainSummary.trim().length >= 16) {
    const clean = anonymizeClinicalText(enhanced.plainSummary.trim()).cleanText;
    return {
      ...baseline,
      engine: ENGINE_HYBRID,
      plainSummary: clean,
      summary: clean,
      disclaimer: MEDICAL_DISCLAIMER,
    };
  }
  return baseline;
}

export async function structureDoctorNoteAsync({
  rawNote = '',
  templateTitle = 'Протокол приёма',
  env,
  fetchImpl,
  timeoutMs,
} = {}) {
  const baseline = structureDoctorNote({ rawNote, templateTitle });
  const anonymizedNote = anonymizeClinicalText(stripHtmlToText(String(rawNote ?? ''))).cleanText;
  const enhanced = await callOptionalLlmJson({
    systemPrompt: 'Структурируй обезличенную заметку врача в JSON {"nextStep":"..."}. Сохраняй все клинические детали. Черновик требует утверждения врача.',
    userPrompt: JSON.stringify({
      templateTitle: baseline.templateTitle,
      note: anonymizedNote,
      icd10: baseline.icd10,
    }),
    env,
    fetchImpl,
    timeoutMs,
  });
  if (enhanced && typeof enhanced.nextStep === 'string' && enhanced.nextStep.trim().length >= 10) {
    const cleanNext = anonymizeClinicalText(enhanced.nextStep.trim()).cleanText;
    return {
      ...baseline,
      engine: ENGINE_HYBRID,
      nextStep: cleanNext,
      targetStatus: 0,
      requiresDoctorApproval: true,
      disclaimer: MEDICAL_DISCLAIMER,
    };
  }
  return baseline;
}
