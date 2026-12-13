// Read-only clinical service for live MyDoc v1.1.0 endpoints:
//   - GET patientseeing (published status == 1 only, PHP serialize() parsing, PII scrub)
//   - Derived doctor protocol templates from live parsed protocols
//   - GET cashboxes?branch_id=... (per-branch allowlist + classification + BIN scrub)
//   - GET bookingstaff?branch_id=... (sequential multi-branch anonymized doctor scope)
// Zero external dependencies; never fabricates live MyDoc data on upstream errors.

import {
  extractClinicalSections,
  extractMyDocTuples,
  parsePhpSerialized,
  stripHtmlToText,
} from './php-serialize.mjs';

const UTC5_MS = 5 * 3600_000;
const MAX_CACHE_ENTRIES = 64;
const POS_INT_RE = /^[1-9]\d{0,14}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const KZ_IBAN_RE = /\bKZ\d{2}[A-Z0-9]{16}\b/gi;
const CARD_NUM_RE = /(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)/g;
const IIN_BIN_RE = /(?<!\d)\d{12}(?!\d)/g;
const IIN_BIN_SPLIT_RE = /(?<!\d)\d{6}[\s-]\d{6}(?!\d)/g;
const PHONE_KZ_RU_RE = /(?:\+7|(?<!\d)8)[\s\-().]*\(?[6789]\d{2}\)?[\s\-().]*\d{3}[\s\-().]*\d{2}[\s\-().]*\d{2}\b/g;
const PHONE_LOCAL_KZ_RE = /(?<!\d)\(?7\d{2}\)?[\s-]\d{3}[\s-]\d{2}[\s-]\d{2}(?!\d)/g;
const PHONE_INTL_RE = /(?<!\d)\+\d{1,3}[\s\-().]*\d{2,4}[\s\-().]*\d{3}[\s\-().]*\d{2,4}(?:[\s\-().]*\d{2})?\b/g;
const LONG_ACCOUNT_RE = /(?<!\d)\d{8,}(?!\d)/g;

// Russian + Kazakh Cyrillic 3-word Title-Case full name ("Фамилия Имя Отчество").
const CYR_FIO_3_RE = /(?<![А-ЯЁа-яёӘҒҚҢӨҰҮҺІәғқңөұүһі-])([А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]{1,24})\s+([А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]{1,24})\s+([А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]{1,24})(?![А-ЯЁа-яёӘҒҚҢӨҰҮҺІәғқңөұүһі-])/gu;
// Uppercase 3-word Cyrillic full name with patronymic suffix ("ИВАНОВ СЕРИК МАРАТОВИЧ").
const CYR_FIO_UPPER_RE = /(?<![А-ЯЁа-яёӘҒҚҢӨҰҮҺІәғқңөұүһі-])[А-ЯЁӘҒҚҢӨҰҮҺІ]{3,24}\s+[А-ЯЁӘҒҚҢӨҰҮҺІ]{3,24}\s+[А-ЯЁӘҒҚҢӨҰҮҺІ]{4,24}(?:ОВИЧ|ЕВИЧ|ИЧ|ОВНА|ЕВНА|ИЧНА|ҚЫЗЫ|ҰЛЫ|КЫЗЫ|УЛЫ)(?![А-ЯЁа-яёӘҒҚҢӨҰҮҺІәғқңөұүһі-])/gu;
// Surname + initials ("Иванов И.И." / "Ахметова А. Н.").
const CYR_SURNAME_INITIALS_RE = /(?<![А-ЯЁа-яёӘҒҚҢӨҰҮҺІәғқңөұүһі-])([А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]{2,24})\s+[А-ЯЁӘҒҚҢӨҰҮҺІ]\.\s*[А-ЯЁӘҒҚҢӨҰҮҺІ]\./gu;

// Field labels that inherently store personal identifiers rather than clinical data.
const PII_FIELD_LABEL_RE = /^(?:ф\.?\s*и\.?\s*о\.?(?:\s+(?:пациента|врача|специалиста))?|пациент(?:\s*\(.*\))?|имя(?:\s+пациента)?|фамилия|отчество|иин|бин|иин\/бин|телефон|номер\s+телефона|моб\.?\s*тел\.?|сот\.?\s*тел\.?|e-?mail|эл\.?\s*почта|почта|адрес(?:\s+(?:проживания|регистрации))?|домашний\s+адрес|врач(?:\s*\(.*\))?|лечащий\s+врач|исполнитель|подпись\s+врача|паспорт|удостоверение(?:\s+личности)?|patient_?name|doctor_?name|fullname|phone|email|iin|bin)$/iu;

const CYR_TRANSLIT = Object.freeze({
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h', і: 'i',
});

export class ClinicalServiceError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'ClinicalServiceError';
    this.code = code;
    this.status = status;
  }
}

function parseBranchIdValue(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!POS_INT_RE.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

function normalizeAllowedBranchIds(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',').map(v => v.trim()).filter(Boolean)
      : [];
  const parsed = rawList.map(parseBranchIdValue);
  if (!parsed.length || parsed.length > 16 || parsed.some(v => v === null) || new Set(parsed).size !== parsed.length) {
    throw new Error('INVALID_ALLOWED_BRANCH_IDS');
  }
  return Object.freeze(parsed);
}

function defaultBranchLabel(index) {
  if (index === 0) return 'Первый филиал (MD)';
  if (index === 1) return 'Второй Филиал (MD-2)';
  return `Филиал #${index + 1}`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyContainer(value) {
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

/**
 * Aggressively scrub PII (IIN/BIN, IBAN, cards, phones, emails, 3-word Cyrillic
 * full names, and Surname I.O.) from clinical text or public labels.
 */
export function scrubClinicalPii(text, { replacement = '[СКРЫТО]', stripLongDigits = false } = {}) {
  if (typeof text !== 'string') return '';
  let cleaned = stripHtmlToText(text)
    .replace(EMAIL_RE, replacement)
    .replace(KZ_IBAN_RE, replacement)
    .replace(CARD_NUM_RE, replacement)
    .replace(IIN_BIN_RE, replacement)
    .replace(IIN_BIN_SPLIT_RE, replacement)
    .replace(PHONE_KZ_RU_RE, replacement)
    .replace(PHONE_LOCAL_KZ_RE, replacement)
    .replace(PHONE_INTL_RE, replacement)
    .replace(CYR_FIO_3_RE, replacement)
    .replace(CYR_FIO_UPPER_RE, replacement)
    .replace(CYR_SURNAME_INITIALS_RE, replacement);

  if (stripLongDigits) {
    cleaned = cleaned.replace(LONG_ACCOUNT_RE, replacement);
  }

  return cleaned
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function scrubLabel(text, fallback = '', { stripLongDigits = false } = {}) {
  if (typeof text !== 'string') return fallback;
  const cleaned = scrubClinicalPii(text, { replacement: '', stripLongDigits })
    .replace(/(?<![\p{L}\p{N}_])(?:бик|иин|бин|р\/с|счёт|счет|iban|acc)\s*[:№#-]?\s*$/iu, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function sanitizeDoctorPosition(position, fullname) {
  const base = scrubLabel(position, '').slice(0, 80);
  if (!base) return '';
  if (typeof fullname === 'string' && fullname.trim()) {
    const tokens = fullname
      .toLowerCase()
      .split(/[\s.,()-]+/u)
      .filter(part => part.length >= 3);
    const lower = base.toLowerCase();
    if (tokens.some(part => lower.includes(part))) return '';
  }
  return base;
}

function isPiiOnlyLabel(label) {
  if (typeof label !== 'string') return true;
  const trimmed = label.trim();
  if (!trimmed) return true;
  return PII_FIELD_LABEL_RE.test(trimmed);
}

/**
 * Classify a MyDoc cashbox into "kaspi" | "bonus" | "cash" | "card" | "other".
 */
export function classifyCashboxKind(name, cashtype) {
  const combined = `${typeof name === 'string' ? name : ''} ${typeof cashtype === 'string' ? cashtype : ''}`.toLowerCase();
  if (/kaspi|каспи/u.test(combined)) return 'kaspi';
  if (/бонус|bonus|балл|кэшбэк|кешбэк|cashback/u.test(combined)) return 'bonus';
  if (/безнал|карт|card|pos|терминал|halyk|халык|forte|форте|jusan|жусан|алатау|alatau|bcc|центркредит|freedom|фридом|bereke|береке|евразийск|eurasian|visa|mastercard|эквайр|перевод|bank|банк/u.test(combined)) {
    return 'card';
  }
  if (/налич|cash(?!back)/u.test(combined)) return 'cash';
  return 'other';
}

function inferClinicalCategory(rawCategory, title, sections) {
  const explicit = scrubLabel(rawCategory, '');
  if (explicit) return explicit;

  const haystack = [title, ...sections.map(s => s.title)].join(' ').toLowerCase();
  if (/беремен|скрининг|акушер|гинекол|фетометр|хорион|плод/u.test(haystack)) {
    return 'Акушерство и гинекология';
  }
  if (/узи|ультразвук|допплер|эхограф|почек|почка|брюшн|щитовид|сосуд/u.test(haystack)) {
    return 'УЗИ-диагностика';
  }
  if (/кардио|экг|сердц|давлен|аритм/u.test(haystack)) {
    return 'Кардиология';
  }
  if (/педиатр|ребен|ребён|детск/u.test(haystack)) {
    return 'Педиатрия';
  }
  if (/неврол|голов|позвоноч/u.test(haystack)) {
    return 'Неврология';
  }
  if (/терап|прием|приём|осмотр|консультац/u.test(haystack)) {
    return 'Консультация специалиста';
  }
  return 'Клинический протокол';
}

function formatDateLabelUtc5(item) {
  for (const candidate of [item.last_update_time, item.date, item.created_at]) {
    if (typeof candidate === 'string') {
      const m = candidate.trim().match(ISO_DATE_RE);
      if (m) return `${m[3]}.${m[2]}.${m[1]}`;
    }
  }
  const ts = Number(item.create_date);
  if (Number.isFinite(ts) && ts > 0) {
    const epochMs = ts < 1e12 ? ts * 1000 : ts;
    const shifted = new Date(epochMs + UTC5_MS);
    if (Number.isFinite(shifted.getTime())) {
      const dd = String(shifted.getUTCDate()).padStart(2, '0');
      const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = shifted.getUTCFullYear();
      return `${dd}.${mm}.${yyyy}`;
    }
  }
  return 'Актуальный протокол';
}

function slugifyFieldKey(label, secIdx, fieldIdx) {
  let out = '';
  for (const ch of String(label).toLowerCase()) {
    if (Object.hasOwn(CYR_TRANSLIT, ch)) out += CYR_TRANSLIT[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else out += '_';
  }
  const clean = out.replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 32);
  return `s${secIdx + 1}_f${fieldIdx + 1}${clean ? '_' + clean : ''}`;
}

function buildFieldPlaceholder(label, meta) {
  const widget = meta?.widgetType ?? '';
  const options = typeof meta?.options === 'string' ? meta.options : '';
  if ((widget === 'select2' || widget === 'select' || widget === 'radio') && options) {
    const choices = options
      .split('|')
      .map(part => scrubLabel(part, ''))
      .filter(Boolean)
      .slice(0, 4);
    if (choices.length > 0) {
      return `Варианты: ${choices.join(', ')}`.slice(0, 96);
    }
  }
  if (widget === 'date') return 'ДД.ММ.ГГГГ';
  if (widget === 'datetime') return 'ДД.ММ.ГГГГ ЧЧ:ММ';
  if (widget === 'numbers' || widget === 'calc') return 'Числовое значение';
  if (widget === 'mkb') return 'Код МКБ-10 (например, N20.0)';
  if (widget === 'checkbox') return 'Отметьте при наличии признака';
  return `Введите: ${label}`.slice(0, 96);
}

function extractPlainTextSections(rawText, defaultTitle) {
  const plain = scrubClinicalPii(rawText);
  if (!plain) return [];

  const lines = plain.split('\n').map(l => l.trim()).filter(Boolean);
  const fields = [];
  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0 && colonIdx <= 60) {
      const label = scrubLabel(line.slice(0, colonIdx), '');
      const value = scrubClinicalPii(line.slice(colonIdx + 1));
      if (label && !isPiiOnlyLabel(label)) {
        fields.push({ label, value });
        continue;
      }
      if (label && isPiiOnlyLabel(label)) continue;
    }
    fields.push({ label: fields.length === 0 ? 'Описание' : `Запись ${fields.length + 1}`, value: line });
  }
  return fields.length > 0 ? [{ title: defaultTitle, fields }] : [];
}

function parseDetailEntries(item) {
  const sectionRows = [];
  const metaMap = new Map();

  if (Array.isArray(item.details) && item.details.length > 0) {
    const sorted = item.details
      .map((detail, idx) => ({ detail, idx }))
      .sort((a, b) => {
        const na = Number.isFinite(Number(a.detail?.group_num)) ? Number(a.detail.group_num) : a.idx;
        const nb = Number.isFinite(Number(b.detail?.group_num)) ? Number(b.detail.group_num) : b.idx;
        return na - nb || a.idx - b.idx;
      });

    for (const { detail } of sorted) {
      if (!isPlainObject(detail)) continue;
      const sectionTitle = scrubLabel(detail.group_name, 'Раздел осмотра');
      const rawData = detail.data;

      if (typeof rawData === 'string') {
        const parsed = parsePhpSerialized(rawData);
        if (parsed !== null) {
          if (isEmptyContainer(parsed)) {
            // Preserve empty a:0:{} section headers explicitly.
            sectionRows.push({ title: sectionTitle, fields: [] });
            continue;
          }
          const tuples = extractMyDocTuples(parsed);
          if (tuples !== null) {
            const fields = [];
            for (const tuple of tuples) {
              const label = scrubLabel(tuple.label, '');
              if (!label || isPiiOnlyLabel(label)) continue;
              const value = scrubClinicalPii(tuple.value);
              fields.push({ label, value });
              metaMap.set(`${sectionTitle.toLowerCase()}::${label.toLowerCase()}`, {
                widgetType: tuple.widgetType,
                options: tuple.options,
              });
            }
            sectionRows.push({ title: sectionTitle, fields });
            continue;
          }
          const nestedSections = extractClinicalSections(parsed, sectionTitle);
          const mergedFields = [];
          for (const sec of nestedSections) {
            for (const field of sec.fields) {
              const label = scrubLabel(field.label, '');
              if (!label || isPiiOnlyLabel(label)) continue;
              mergedFields.push({ label, value: scrubClinicalPii(field.value) });
            }
          }
          sectionRows.push({ title: sectionTitle, fields: mergedFields });
        } else {
          const plainSections = extractPlainTextSections(rawData, sectionTitle);
          if (plainSections.length > 0) {
            sectionRows.push(...plainSections);
          } else {
            sectionRows.push({ title: sectionTitle, fields: [] });
          }
        }
      } else if (rawData !== null && typeof rawData === 'object') {
        if (isEmptyContainer(rawData)) {
          sectionRows.push({ title: sectionTitle, fields: [] });
        } else {
          const extracted = extractClinicalSections(rawData, sectionTitle);
          const fields = [];
          for (const sec of extracted) {
            for (const field of sec.fields) {
              const label = scrubLabel(field.label, '');
              if (!label || isPiiOnlyLabel(label)) continue;
              fields.push({ label, value: scrubClinicalPii(field.value) });
            }
          }
          sectionRows.push({ title: sectionTitle, fields });
        }
      } else {
        sectionRows.push({ title: sectionTitle, fields: [] });
      }
    }
    return { sections: sectionRows, metaMap };
  }

  // Fallback for protocols carrying serialized PHP or plain text directly on item.data/content/protocol.
  const rawPayload = item.data ?? item.content ?? item.protocol ?? item.body ?? null;
  const fallbackTitle = scrubLabel(item.title ?? item.name, 'Протокол осмотра');

  if (typeof rawPayload === 'string' && rawPayload.trim()) {
    const parsed = parsePhpSerialized(rawPayload);
    if (parsed !== null) {
      const extracted = extractClinicalSections(parsed, fallbackTitle);
      for (const sec of extracted) {
        const title = scrubLabel(sec.title, fallbackTitle);
        const fields = [];
        for (const field of sec.fields) {
          const label = scrubLabel(field.label, '');
          if (!label || isPiiOnlyLabel(label)) continue;
          fields.push({ label, value: scrubClinicalPii(field.value) });
        }
        sectionRows.push({ title, fields });
      }
    } else {
      sectionRows.push(...extractPlainTextSections(rawPayload, fallbackTitle));
    }
  } else if (rawPayload !== null && typeof rawPayload === 'object') {
    const extracted = extractClinicalSections(rawPayload, fallbackTitle);
    for (const sec of extracted) {
      const title = scrubLabel(sec.title, fallbackTitle);
      const fields = [];
      for (const field of sec.fields) {
        const label = scrubLabel(field.label, '');
        if (!label || isPiiOnlyLabel(label)) continue;
        fields.push({ label, value: scrubClinicalPii(field.value) });
      }
      sectionRows.push({ title, fields });
    }
  }

  return { sections: sectionRows, metaMap };
}

function unwrapMyDocPayload(raw) {
  if (isPlainObject(raw) && Object.hasOwn(raw, 'IsSuccess')) {
    if (raw.IsSuccess !== true || raw.Error != null) {
      throw new ClinicalServiceError('UPSTREAM_REJECTED', 502, 'MyDoc не подтвердил успешный ответ.');
    }
    return raw.Data;
  }
  return raw;
}

function createTtlCache({ ttlMs, now }) {
  const entries = new Map();
  const inflight = new Map();

  return {
    async read(key, loader) {
      const ts = now();
      const hit = entries.get(key);
      if (hit && hit.expiresAt > ts) {
        return {
          value: structuredClone(hit.value),
          cached: true,
          updatedAt: hit.updatedAt,
        };
      }
      if (hit) entries.delete(key);

      let pending = inflight.get(key);
      let coalesced = true;
      if (!pending) {
        coalesced = false;
        pending = Promise.resolve()
          .then(async () => {
            const fresh = await loader();
            const storedAt = now();
            const updatedAt = new Date(storedAt).toISOString();
            if (entries.size >= MAX_CACHE_ENTRIES) {
              const oldestKey = entries.keys().next().value;
              if (oldestKey !== undefined) entries.delete(oldestKey);
            }
            entries.set(key, {
              value: structuredClone(fresh),
              expiresAt: storedAt + ttlMs,
              updatedAt,
            });
            return { value: fresh, updatedAt };
          })
          .finally(() => {
            inflight.delete(key);
          });
        inflight.set(key, pending);
      }

      const resolved = await pending;
      return {
        value: structuredClone(resolved.value),
        cached: coalesced,
        updatedAt: resolved.updatedAt,
      };
    },
  };
}

export function createClinicalService({
  fetchMyDoc,
  allowedBranchIds,
  cacheTtlMs = 120_000,
  now = () => Date.now(),
  branchNames = null,
} = {}) {
  if (typeof fetchMyDoc !== 'function') {
    throw new Error('CLINICAL_FETCH_REQUIRED');
  }
  if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 1_000 || cacheTtlMs > 600_000) {
    throw new Error('INVALID_CACHE_TTL');
  }
  if (typeof now !== 'function') {
    throw new Error('INVALID_CLOCK_FUNCTION');
  }

  const allowedList = normalizeAllowedBranchIds(allowedBranchIds);
  const allowedSet = new Set(allowedList);
  const cache = createTtlCache({ ttlMs: cacheTtlMs, now });

  const branchNameMap = new Map();
  allowedList.forEach((id, idx) => {
    const custom = branchNames instanceof Map
      ? branchNames.get(id)
      : isPlainObject(branchNames)
        ? (branchNames[id] ?? branchNames[String(id)])
        : null;
    branchNameMap.set(id, scrubLabel(custom, defaultBranchLabel(idx)));
  });

  function resolveBranchName(branchId) {
    const parsed = parseBranchIdValue(branchId);
    if (parsed !== null && branchNameMap.has(parsed)) {
      return branchNameMap.get(parsed);
    }
    return branchNameMap.get(allowedList[0]) ?? 'Первый филиал (MD)';
  }

  function assertAllowedBranch(branchId) {
    const parsed = parseBranchIdValue(branchId);
    if (parsed === null || !allowedSet.has(parsed)) {
      throw new ClinicalServiceError(
        'BRANCH_NOT_ALLOWED',
        403,
        'Филиал не входит в разрешённый список.',
      );
    }
    return parsed;
  }

  async function loadPublishedProtocolsBundle() {
    return cache.read('patientseeing', async () => {
      const raw = await fetchMyDoc('patientseeing', { limit: 20 });
      const rows = unwrapMyDocPayload(raw);
      if (!Array.isArray(rows)) {
        throw new ClinicalServiceError(
          'UPSTREAM_INVALID',
          502,
          'Ответ MyDoc patientseeing не прошёл проверку.',
        );
      }

      const protocols = [];
      const templateMeta = [];

      for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        if (!isPlainObject(item)) continue;
        // Strict published-only filter: drafts (status=0) and non-1 statuses are excluded.
        if (Number(item.status) !== 1) continue;

        if (item.branch_id !== undefined && item.branch_id !== null) {
          const itemBranch = parseBranchIdValue(item.branch_id);
          if (itemBranch === null || !allowedSet.has(itemBranch)) continue;
        }

        const { sections, metaMap } = parseDetailEntries(item);
        const firstSectionTitle = sections.find(s => s.title)?.title ?? '';
        const explicitTitle = scrubLabel(item.title ?? item.name, '');
        const title = explicitTitle || firstSectionTitle || 'Клинический протокол';
        const category = inferClinicalCategory(item.category, title, sections);
        const dateLabel = formatDateLabelUtc5(item);
        const branchLabel = resolveBranchName(item.branch_id);
        const id = parseBranchIdValue(item.id) ?? (i + 1);

        protocols.push({
          id,
          title,
          category,
          status: 1,
          dateLabel,
          branchLabel,
          sections,
          piiScrubbed: true,
        });
        templateMeta.push(Object.fromEntries(metaMap.entries()));
      }

      return { protocols, templateMeta };
    });
  }

  return Object.freeze({
    async getProtocols() {
      const { value, cached, updatedAt } = await loadPublishedProtocolsBundle();
      return {
        ok: true,
        source: 'mydoc-live-api',
        cached,
        updatedAt,
        count: value.protocols.length,
        protocols: value.protocols,
      };
    },

    async getTemplates() {
      const { value, cached, updatedAt } = await loadPublishedProtocolsBundle();
      const byTitle = new Map();

      value.protocols.forEach((protocol, protoIdx) => {
        const normTitle = protocol.title.trim().toLowerCase();
        if (!normTitle) return;
        const metaObj = value.templateMeta[protoIdx] ?? {};

        let entry = byTitle.get(normTitle);
        if (!entry) {
          entry = {
            id: `tpl-${protocol.id}`,
            title: protocol.title,
            sectionOrder: [],
            sectionsByKey: new Map(),
          };
          byTitle.set(normTitle, entry);
        }

        for (const sec of protocol.sections) {
          const secTitle = sec.title.trim();
          if (!secTitle) continue;
          const secKey = secTitle.toLowerCase();
          let targetSec = entry.sectionsByKey.get(secKey);
          if (!targetSec) {
            targetSec = {
              title: secTitle,
              fieldOrder: [],
              fieldsByKey: new Map(),
            };
            entry.sectionsByKey.set(secKey, targetSec);
            entry.sectionOrder.push(targetSec);
          }

          for (const field of sec.fields) {
            const label = field.label.trim();
            if (!label || isPiiOnlyLabel(label)) continue;
            const fieldKey = label.toLowerCase();
            if (!targetSec.fieldsByKey.has(fieldKey)) {
              const meta = metaObj[`${secKey}::${fieldKey}`];
              const spec = {
                label,
                placeholder: buildFieldPlaceholder(label, meta),
              };
              targetSec.fieldsByKey.set(fieldKey, spec);
              targetSec.fieldOrder.push(spec);
            }
          }
        }
      });

      const templates = [];
      for (const entry of byTitle.values()) {
        const sections = entry.sectionOrder.map((sec, secIdx) => ({
          title: sec.title,
          fields: sec.fieldOrder.map((field, fieldIdx) => ({
            key: slugifyFieldKey(field.label, secIdx, fieldIdx),
            label: field.label,
            placeholder: field.placeholder,
          })),
        }));

        templates.push({
          id: entry.id,
          title: entry.title,
          sectionCount: sections.length,
          sections,
        });
      }

      return {
        ok: true,
        source: 'mydoc-live-api',
        cached,
        updatedAt,
        templates,
      };
    },

    async getCashboxes(branchId) {
      const validBranchId = assertAllowedBranch(branchId);
      const { value, cached } = await cache.read(`cashboxes:${validBranchId}`, async () => {
        const raw = await fetchMyDoc('cashboxes', { branch_id: validBranchId });
        const rows = unwrapMyDocPayload(raw);
        if (!Array.isArray(rows)) {
          throw new ClinicalServiceError(
            'UPSTREAM_INVALID',
            502,
            'Ответ MyDoc cashboxes не прошёл проверку.',
          );
        }

        const cashboxes = [];
        const seen = new Set();
        for (const item of rows) {
          if (!isPlainObject(item)) continue;
          const id = parseBranchIdValue(item.id);
          if (id === null || seen.has(id)) continue;
          if (item.branch_id !== undefined && item.branch_id !== null) {
            const itemBranch = parseBranchIdValue(item.branch_id);
            if (itemBranch !== validBranchId) continue;
          }
          seen.add(id);

          const name = scrubLabel(item.name, `Касса #${id}`, { stripLongDigits: true });
          const kind = classifyCashboxKind(name, item.cashtype);
          cashboxes.push({ id, name, kind });
        }
        return cashboxes;
      });

      return {
        ok: true,
        source: 'mydoc-live-api',
        cached,
        branchId: validBranchId,
        branchName: resolveBranchName(validBranchId),
        cashboxes: value,
      };
    },

    async getDoctorScope(branches) {
      let targetBranches;
      if (Array.isArray(branches) && branches.length > 0) {
        const seen = new Set();
        targetBranches = [];
        for (const item of branches) {
          const rawId = isPlainObject(item) ? item.id : item;
          const id = assertAllowedBranch(rawId);
          if (seen.has(id)) continue;
          seen.add(id);
          const customName = isPlainObject(item)
            ? scrubLabel(item.short_name ?? item.name, resolveBranchName(id))
            : resolveBranchName(id);
          targetBranches.push({ id, name: customName });
        }
      } else {
        targetBranches = allowedList.map(id => ({ id, name: resolveBranchName(id) }));
      }

      const primaryBranchId = targetBranches[0].id;
      const cacheKey = `doctor-scope:${targetBranches.map(b => b.id).join(',')}`;

      const { value, cached } = await cache.read(cacheKey, async () => {
        const staffMap = new Map();

        // Sequential per-branch reads through the shared paced client.
        for (const branch of targetBranches) {
          const raw = await fetchMyDoc('bookingstaff', { branch_id: branch.id });
          const rows = unwrapMyDocPayload(raw);
          if (!Array.isArray(rows)) {
            throw new ClinicalServiceError(
              'UPSTREAM_INVALID',
              502,
              'Ответ MyDoc bookingstaff не прошёл проверку.',
            );
          }

          for (const item of rows) {
            if (!isPlainObject(item)) continue;
            const staffId = parseBranchIdValue(item.id);
            if (staffId === null) continue;
            if (item.branch_id !== undefined && item.branch_id !== null) {
              const itemBranch = parseBranchIdValue(item.branch_id);
              if (itemBranch !== branch.id) continue;
            }

            // Never persist fullname or photo; use fullname only transiently to purge echo in position.
            const safePosition = sanitizeDoctorPosition(item.position, item.fullname);
            let record = staffMap.get(staffId);
            if (!record) {
              record = {
                id: staffId,
                position: safePosition,
                branchIds: [],
                branchNames: [],
              };
              staffMap.set(staffId, record);
            } else if (!record.position && safePosition) {
              record.position = safePosition;
            }

            if (!record.branchIds.includes(branch.id)) {
              record.branchIds.push(branch.id);
              record.branchNames.push(branch.name);
            }
          }
        }

        const sorted = [...staffMap.values()].sort((a, b) => a.id - b.id);
        return sorted.map((doc, idx) => {
          const inAllBranches = targetBranches.length > 1 && doc.branchIds.length === targetBranches.length;
          const roleKey = inAllBranches
            ? 'doctor-all'
            : doc.branchIds.includes(primaryBranchId)
              ? 'doctor-md-only'
              : 'doctor-branch-only';
          const baseLabel = `Специалист #${idx + 1}`;
          const label = doc.position ? `${baseLabel} · ${doc.position}` : baseLabel;

          return {
            id: doc.id,
            label,
            roleKey,
            allowedBranchIds: doc.branchIds,
            branchNames: doc.branchNames,
          };
        });
      });

      return {
        ok: true,
        source: 'mydoc-live-api',
        cached,
        doctors: value,
      };
    },
  });
}
