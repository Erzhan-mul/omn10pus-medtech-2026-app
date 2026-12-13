// Zero-dependency UTF-8 byte-length-aware PHP serialize() parser and
// MyDoc clinical protocol section extractor (aligned with live MyDoc v1.1.0).

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_ELEMENTS = 10_000;
const INT_RE = /^-?\d+$/;
const FLOAT_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WRAPPER_KEYS = new Set(['sections', 'blocks', 'groups']);
const MYDOC_WIDGET_TYPES = new Set([
  'calc', 'checkbox', 'date', 'datetime', 'input', 'mkb',
  'numbers', 'radio', 'select', 'select2', 'textarea', 'text',
  'multiselect', 'label', 'header', 'title', 'table',
]);

const NAMED_HTML_ENTITIES = Object.freeze({
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  deg: '°',
  plusmn: '±',
  times: '×',
});

class PhpParseError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyContainer(value) {
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function isPrimitive(value) {
  return value === null || value === undefined || typeof value !== 'object';
}

function setSafeProp(target, key, value) {
  if (UNSAFE_KEYS.has(key)) {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function cleanPhpPropertyName(rawKey) {
  // PHP private ("\0Class\0prop") and protected ("\0*\0prop") property mangling.
  const lastNull = rawKey.lastIndexOf('\0');
  return lastNull === -1 ? rawKey : rawKey.slice(lastNull + 1);
}

function decodeHtmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,10});/g, (full, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      if (Number.isInteger(code) && code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return ' ';
    }
    return NAMED_HTML_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

/**
 * Strip HTML markup (such as MyDoc's <table>/<tr>/<td>/<br> clinical values)
 * cleanly to normalized plain text while preserving row/cell structure.
 */
export function stripHtmlToText(input) {
  if (typeof input !== 'string') return '';
  if (!input.trim()) return '';

  let text = input
    .replace(/\r\n/g, '\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, ' · ')
    .replace(/<\/(?:tr|p|div|li|h[1-6]|table|section|blockquote)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text);

  const lines = text
    .split('\n')
    .map(line => line.replace(/[ \t\u00a0]+/g, ' ').replace(/\s*·\s*$/g, '').trim())
    .filter(Boolean);

  return lines.join('\n').trim();
}

/**
 * Parse a PHP serialize() payload into JS values using exact UTF-8 byte offsets.
 * Supports: N;, b:0|1;, i:N;, d:...;, s:N:"...";, a:N:{...}, O:N:"...":N:{...},
 * C:N:"...":N:{...}, r:N;, and R:N;. Returns null safely on invalid input.
 */
export function parsePhpSerialized(input) {
  let buf;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    buf = Buffer.from(trimmed, 'utf8');
  } else if (input instanceof Uint8Array) {
    buf = Buffer.from(input);
    let start = 0;
    let end = buf.length;
    while (start < end && (buf[start] === 0x20 || buf[start] === 0x09 || buf[start] === 0x0a || buf[start] === 0x0d)) start++;
    while (end > start && (buf[end - 1] === 0x20 || buf[end - 1] === 0x09 || buf[end - 1] === 0x0a || buf[end - 1] === 0x0d)) end--;
    if (start >= end) return null;
    buf = buf.subarray(start, end);
  } else {
    return null;
  }

  if (buf.length === 0 || buf.length > MAX_INPUT_BYTES) return null;

  let pos = 0;
  const refs = [];

  function expectByte(expected) {
    if (pos >= buf.length || buf[pos] !== expected) {
      throw new PhpParseError('Unexpected byte');
    }
    pos++;
  }

  function readAsciiUntil(delimiter) {
    const start = pos;
    const idx = buf.indexOf(delimiter, pos);
    if (idx === -1) throw new PhpParseError('Missing delimiter');
    pos = idx + 1;
    return buf.subarray(start, idx).toString('ascii');
  }

  function readNonNegInt(delimiter) {
    const raw = readAsciiUntil(delimiter);
    if (!/^\d+$/.test(raw)) throw new PhpParseError('Invalid length');
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num < 0) throw new PhpParseError('Invalid integer');
    return num;
  }

  function readPhpStringBody() {
    const byteLen = readNonNegInt(0x3a); // ':'
    if (byteLen > MAX_INPUT_BYTES) throw new PhpParseError('String too large');
    expectByte(0x22); // '"'
    if (pos + byteLen > buf.length) throw new PhpParseError('Truncated string');
    const value = buf.subarray(pos, pos + byteLen).toString('utf8');
    pos += byteLen;
    expectByte(0x22); // '"'
    return value;
  }

  function parseKey() {
    if (pos >= buf.length) throw new PhpParseError('Unexpected EOF in key');
    const type = buf[pos++];
    if (type === 0x69) { // 'i'
      expectByte(0x3a); // ':'
      const raw = readAsciiUntil(0x3b); // ';'
      if (!INT_RE.test(raw)) throw new PhpParseError('Invalid integer key');
      const num = Number(raw);
      return { isInt: true, key: Number.isSafeInteger(num) ? num : raw };
    }
    if (type === 0x73) { // 's'
      expectByte(0x3a); // ':'
      const str = readPhpStringBody();
      expectByte(0x3b); // ';'
      return { isInt: false, key: str };
    }
    throw new PhpParseError('Unsupported array key type');
  }

  function parseValue(depth) {
    if (depth > MAX_DEPTH) throw new PhpParseError('Maximum nesting depth exceeded');
    if (pos >= buf.length) throw new PhpParseError('Unexpected EOF');

    const type = buf[pos++];

    if (type === 0x4e) { // 'N' -> null
      expectByte(0x3b); // ';'
      refs.push(null);
      return null;
    }

    if (type === 0x62) { // 'b' -> boolean
      expectByte(0x3a); // ':'
      if (pos >= buf.length) throw new PhpParseError('Unexpected EOF in bool');
      const flag = buf[pos++];
      if (flag !== 0x30 && flag !== 0x31) throw new PhpParseError('Invalid bool');
      expectByte(0x3b); // ';'
      const val = flag === 0x31;
      refs.push(val);
      return val;
    }

    if (type === 0x69) { // 'i' -> integer
      expectByte(0x3a); // ':'
      const raw = readAsciiUntil(0x3b); // ';'
      if (!INT_RE.test(raw)) throw new PhpParseError('Invalid int');
      const num = Number(raw);
      const val = Number.isSafeInteger(num) ? num : raw;
      refs.push(val);
      return val;
    }

    if (type === 0x64) { // 'd' -> float/double
      expectByte(0x3a); // ':'
      const raw = readAsciiUntil(0x3b); // ';'
      let val;
      if (raw === 'INF') val = Infinity;
      else if (raw === '-INF') val = -Infinity;
      else if (raw === 'NAN') val = NaN;
      else {
        if (!FLOAT_RE.test(raw)) throw new PhpParseError('Invalid double');
        val = Number(raw);
        if (Number.isNaN(val)) throw new PhpParseError('NaN double');
      }
      refs.push(val);
      return val;
    }

    if (type === 0x73) { // 's' -> UTF-8 byte-counted string
      expectByte(0x3a); // ':'
      const val = readPhpStringBody();
      expectByte(0x3b); // ';'
      refs.push(val);
      return val;
    }

    if (type === 0x61) { // 'a' -> array (associative or 0-indexed list)
      expectByte(0x3a); // ':'
      const count = readNonNegInt(0x3a); // ':'
      if (count > MAX_ELEMENTS) throw new PhpParseError('Array too large');
      expectByte(0x7b); // '{'

      const refIndex = refs.length;
      refs.push(null);

      const entries = [];
      let sequential = count > 0;
      for (let i = 0; i < count; i++) {
        const keyInfo = parseKey();
        if (sequential && (!keyInfo.isInt || keyInfo.key !== i)) {
          sequential = false;
        }
        const value = parseValue(depth + 1);
        entries.push([keyInfo.key, value]);
      }
      expectByte(0x7d); // '}'

      let result;
      if (sequential) {
        result = entries.map(([, v]) => v);
      } else {
        result = {};
        for (const [k, v] of entries) {
          setSafeProp(result, String(k), v);
        }
      }
      refs[refIndex] = result;
      return result;
    }

    if (type === 0x4f) { // 'O' -> object O:len:"ClassName":count:{...}
      expectByte(0x3a); // ':'
      readPhpStringBody(); // class name
      expectByte(0x3a); // ':'
      const count = readNonNegInt(0x3a); // ':'
      if (count > MAX_ELEMENTS) throw new PhpParseError('Object too large');
      expectByte(0x7b); // '{'

      const result = {};
      const refIndex = refs.length;
      refs.push(result);

      for (let i = 0; i < count; i++) {
        const keyInfo = parseKey();
        const propName = keyInfo.isInt
          ? String(keyInfo.key)
          : cleanPhpPropertyName(keyInfo.key);
        const value = parseValue(depth + 1);
        setSafeProp(result, propName, value);
      }
      expectByte(0x7d); // '}'
      refs[refIndex] = result;
      return result;
    }

    if (type === 0x43) { // 'C' -> custom Serializable C:len:"ClassName":dataLen:{...}
      expectByte(0x3a); // ':'
      const className = readPhpStringBody();
      expectByte(0x3a); // ':'
      const dataLen = readNonNegInt(0x3a); // ':'
      if (dataLen > MAX_INPUT_BYTES) throw new PhpParseError('Custom payload too large');
      expectByte(0x7b); // '{'
      if (pos + dataLen > buf.length) throw new PhpParseError('Truncated custom object');
      const raw = buf.subarray(pos, pos + dataLen).toString('utf8');
      pos += dataLen;
      expectByte(0x7d); // '}'
      const val = { __class: className, data: raw };
      refs.push(val);
      return val;
    }

    if (type === 0x72 || type === 0x52) { // 'r' / 'R' -> reference
      expectByte(0x3a); // ':'
      const refId = readNonNegInt(0x3b); // ';'
      if (refId < 1 || refId > refs.length) throw new PhpParseError('Invalid reference');
      const val = refs[refId - 1];
      if (type === 0x72) refs.push(val);
      return val;
    }

    throw new PhpParseError('Unknown PHP serialize type');
  }

  try {
    const value = parseValue(0);
    if (pos !== buf.length) return null;
    return value;
  } catch {
    return null;
  }
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return stripHtmlToText(value);
}

function formatScalar(value) {
  if (typeof value === 'string') return cleanText(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  return '';
}

function formatMaybeArray(value) {
  if (Array.isArray(value) && value.every(isPrimitive)) {
    return value.map(formatScalar).filter(Boolean).join(', ');
  }
  if (isPlainObject(value)) {
    const vals = Object.values(value);
    if (vals.length > 0 && vals.every(isPrimitive)) {
      return vals.map(formatScalar).filter(Boolean).join(', ');
    }
  }
  return formatScalar(value);
}

function isMyDocFieldTuple(item) {
  if (!Array.isArray(item) || item.length < 6) return false;
  if (typeof item[0] !== 'string' || typeof item[1] !== 'string') return false;
  const widget = item[1].trim().toLowerCase();
  if (MYDOC_WIDGET_TYPES.has(widget)) return true;
  if (item.length === 6 && typeof item[4] === 'string' && /^\d+(?:,\d+){1,4}$/.test(item[4].trim())) {
    return true;
  }
  return false;
}

/**
 * Extract MyDoc v1.1.0 live 6-element tuple fields:
 * [0]=label, [1]=widgetType, [2]=options, [3]=aux, [4]=flags, [5]=value (may contain HTML).
 * Returns null if `parsed` is not a MyDoc tuple list.
 */
export function extractMyDocTuples(parsed) {
  let list = null;
  if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isMyDocFieldTuple)) {
    list = parsed;
  } else if (isPlainObject(parsed)) {
    const entries = Object.entries(parsed);
    if (entries.length > 0 && entries.every(([k, v]) => /^\d+$/.test(k) && isMyDocFieldTuple(v))) {
      list = entries
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, v]) => v);
    }
  }
  if (!list) return null;

  const tuples = [];
  for (const row of list) {
    const label = cleanText(row[0]);
    const widgetType = typeof row[1] === 'string' ? row[1].trim().toLowerCase() : '';
    const options = typeof row[2] === 'string' ? cleanText(row[2]) : '';
    const value = formatMaybeArray(row[5]);
    if (!label && !value) continue;
    tuples.push({
      label: label || 'Показатель',
      widgetType,
      options,
      value,
    });
  }
  return tuples;
}

function pickStringProp(obj, keys) {
  for (const key of keys) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return cleanText(obj[key]);
    }
  }
  return '';
}

function extractFieldDescriptor(obj) {
  if (!isPlainObject(obj)) return null;
  const label = pickStringProp(obj, ['label', 'name', 'title', 'field', 'caption', 'key']);
  if (!label) return null;
  const valueKeys = ['value', 'val', 'text', 'content', 'answer', 'description'];
  let hasValueKey = false;
  let rawValue = '';
  for (const key of valueKeys) {
    if (Object.hasOwn(obj, key)) {
      hasValueKey = true;
      rawValue = obj[key];
      break;
    }
  }
  if (!hasValueKey) return null;
  if (Array.isArray(rawValue) && rawValue.every(isPrimitive)) {
    return {
      label,
      value: rawValue.map(formatScalar).filter(Boolean).join(', '),
    };
  }
  if (isPrimitive(rawValue)) {
    return { label, value: formatScalar(rawValue) };
  }
  return null;
}

function flattenFields(node, prefix = '', visited = new WeakSet()) {
  if (node === null || node === undefined) return [];
  if (isPrimitive(node)) {
    const text = formatScalar(node);
    return prefix ? [{ label: prefix, value: text }] : [];
  }
  if (visited.has(node)) return [];
  visited.add(node);

  const tuples = extractMyDocTuples(node);
  if (tuples !== null) {
    return tuples.map(t => ({
      label: prefix ? `${prefix} · ${t.label}` : t.label,
      value: t.value,
    }));
  }

  const out = [];

  if (Array.isArray(node)) {
    if (node.length === 0) return [];
    if (node.every(isPrimitive)) {
      const joined = node.map(formatScalar).filter(Boolean).join(', ');
      if (prefix || joined) {
        out.push({ label: prefix || 'Значение', value: joined });
      }
      return out;
    }
    for (const item of node) {
      if (isPrimitive(item)) {
        const text = formatScalar(item);
        if (text) out.push({ label: prefix || 'Пункт', value: text });
        continue;
      }
      if (isMyDocFieldTuple(item)) {
        const label = cleanText(item[0]) || 'Показатель';
        const value = formatMaybeArray(item[5]);
        out.push({ label: prefix ? `${prefix} · ${label}` : label, value });
        continue;
      }
      const desc = extractFieldDescriptor(item);
      if (desc) {
        const label = prefix ? `${prefix} · ${desc.label}` : desc.label;
        out.push({ label, value: desc.value });
      } else {
        out.push(...flattenFields(item, prefix, visited));
      }
    }
    return out;
  }

  const singleDesc = extractFieldDescriptor(node);
  if (singleDesc) {
    const label = prefix ? `${prefix} · ${singleDesc.label}` : singleDesc.label;
    return [{ label, value: singleDesc.value }];
  }

  for (const [rawKey, val] of Object.entries(node)) {
    const keyLabel = cleanText(String(rawKey));
    if (!keyLabel) continue;
    const fullLabel = prefix ? `${prefix} · ${keyLabel}` : keyLabel;

    if (isEmptyContainer(val)) {
      out.push({ label: fullLabel, value: '' });
    } else if (isPrimitive(val)) {
      out.push({ label: fullLabel, value: formatScalar(val) });
    } else if (Array.isArray(val) && val.every(isPrimitive)) {
      out.push({
        label: fullLabel,
        value: val.map(formatScalar).filter(Boolean).join(', '),
      });
    } else {
      const nested = flattenFields(val, fullLabel, visited);
      if (nested.length > 0) {
        out.push(...nested);
      } else {
        out.push({ label: fullLabel, value: '' });
      }
    }
  }

  return out;
}

function isMyDocDetailsArray(arr) {
  return Array.isArray(arr) && arr.length > 0 && arr.every(
    item => isPlainObject(item) && typeof item.group_name === 'string' && Object.hasOwn(item, 'data'),
  );
}

function extractFromArray(arr, defaultTitle, visited) {
  if (arr.length === 0 || visited.has(arr)) return [];
  visited.add(arr);

  // Live MyDoc details[] array: [{ group_name, group_num, data }]
  if (isMyDocDetailsArray(arr)) {
    const sorted = arr
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const na = Number.isFinite(Number(a.item.group_num)) ? Number(a.item.group_num) : a.idx;
        const nb = Number.isFinite(Number(b.item.group_num)) ? Number(b.item.group_num) : b.idx;
        return na - nb || a.idx - b.idx;
      });

    const sections = [];
    for (const { item } of sorted) {
      const title = cleanText(item.group_name) || defaultTitle;
      const rawData = item.data;
      if (typeof rawData === 'string') {
        const parsed = parsePhpSerialized(rawData);
        if (parsed !== null) {
          if (isEmptyContainer(parsed)) {
            sections.push({ title, fields: [] });
          } else {
            const fields = flattenFields(parsed, '', new WeakSet());
            sections.push({ title, fields });
          }
        } else {
          const plain = stripHtmlToText(rawData);
          sections.push({
            title,
            fields: plain ? [{ label: title, value: plain }] : [],
          });
        }
      } else if (rawData !== null && typeof rawData === 'object') {
        if (isEmptyContainer(rawData)) {
          sections.push({ title, fields: [] });
        } else {
          sections.push({ title, fields: flattenFields(rawData, '', new WeakSet()) });
        }
      } else {
        sections.push({ title, fields: [] });
      }
    }
    return sections;
  }

  // Live MyDoc single-detail 6-element tuple array: [[label, widget, opts, aux, flags, val], ...]
  const tuples = extractMyDocTuples(arr);
  if (tuples !== null) {
    return [{
      title: defaultTitle,
      fields: tuples.map(t => ({ label: t.label, value: t.value })),
    }];
  }

  const sections = [];
  let currentLooseSection = null;

  const ensureLooseSection = () => {
    if (!currentLooseSection) {
      currentLooseSection = { title: defaultTitle, fields: [] };
      sections.push(currentLooseSection);
    }
    return currentLooseSection;
  };

  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (item === null || item === undefined) continue;

    if (isPrimitive(item)) {
      const val = formatScalar(item);
      if (val) {
        ensureLooseSection().fields.push({ label: `Пункт ${i + 1}`, value: val });
      }
      continue;
    }

    if (isPlainObject(item)) {
      const title = pickStringProp(item, ['title', 'section', 'header', 'group_name', 'name']);
      const subKey = ['fields', 'items', 'children', 'data', 'values', 'elements']
        .find(k => Object.hasOwn(item, k) && item[k] !== null && typeof item[k] === 'object');

      if (title && subKey) {
        currentLooseSection = {
          title,
          fields: flattenFields(item[subKey], '', visited),
        };
        sections.push(currentLooseSection);
        continue;
      }

      const itemType = typeof item.type === 'string' ? item.type.toLowerCase() : '';
      if (title && (itemType === 'header' || itemType === 'section' || itemType === 'title' || itemType === 'group')) {
        currentLooseSection = { title, fields: [] };
        sections.push(currentLooseSection);
        continue;
      }

      const desc = extractFieldDescriptor(item);
      if (desc) {
        ensureLooseSection().fields.push(desc);
        continue;
      }

      const subSections = extractClinicalSectionsInternal(item, defaultTitle, visited);
      if (subSections.length > 0) {
        sections.push(...subSections);
        currentLooseSection = null;
      }
      continue;
    }

    if (Array.isArray(item)) {
      const subSections = extractFromArray(item, defaultTitle, visited);
      sections.push(...subSections);
      currentLooseSection = null;
    }
  }

  return sections;
}

function extractClinicalSectionsInternal(parsed, defaultTitle, visited) {
  if (parsed === null || parsed === undefined) return [];
  if (typeof parsed === 'string') {
    const text = cleanText(parsed);
    return text
      ? [{ title: defaultTitle, fields: [{ label: 'Описание', value: text }] }]
      : [];
  }
  if (isPrimitive(parsed)) return [];

  if (Array.isArray(parsed)) {
    return extractFromArray(parsed, defaultTitle, visited);
  }

  if (!isPlainObject(parsed) || visited.has(parsed)) return [];
  visited.add(parsed);

  // Non-contiguous numeric-keyed MyDoc tuple map { '0': [...], '2': [...] }.
  const tuples = extractMyDocTuples(parsed);
  if (tuples !== null) {
    return [{
      title: defaultTitle,
      fields: tuples.map(t => ({ label: t.label, value: t.value })),
    }];
  }

  const entries = Object.entries(parsed);
  if (entries.length === 0) return [];

  // Unwrap single explicit container wrapper (e.g. { sections: [...] }).
  if (entries.length === 1) {
    const [onlyKey, onlyVal] = entries[0];
    if (WRAPPER_KEYS.has(onlyKey.toLowerCase()) && onlyVal && typeof onlyVal === 'object') {
      return extractClinicalSectionsInternal(onlyVal, defaultTitle, visited);
    }
  }

  let emptyContainers = 0;
  let nonEmptyContainers = 0;
  let scalars = 0;

  for (const [, val] of entries) {
    if (isEmptyContainer(val)) emptyContainers++;
    else if (val !== null && typeof val === 'object') nonEmptyContainers++;
    else scalars++;
  }

  // Case A: Flat section-divider map where empty a:0:{} keys introduce headers
  // and subsequent scalar key=>value pairs belong to that section.
  if (emptyContainers > 0 && nonEmptyContainers === 0 && scalars > 0) {
    const sections = [];
    let current = null;
    for (const [rawKey, val] of entries) {
      const label = cleanText(String(rawKey));
      if (!label) continue;
      if (isEmptyContainer(val)) {
        current = { title: label, fields: [] };
        sections.push(current);
      } else {
        if (!current) {
          current = { title: 'Общие данные', fields: [] };
          sections.push(current);
        }
        current.fields.push({ label, value: formatScalar(val) });
      }
    }
    return sections;
  }

  // Case B: Pure flat key=>value protocol with no nested containers.
  if (emptyContainers === 0 && nonEmptyContainers === 0) {
    const fields = [];
    for (const [rawKey, val] of entries) {
      const label = cleanText(String(rawKey));
      if (!label) continue;
      fields.push({ label, value: formatScalar(val) });
    }
    return fields.length > 0 ? [{ title: defaultTitle, fields }] : [];
  }

  // Case C: Nested section tree (each top-level key is a section header;
  // empty a:0:{} section headers are preserved with fields: []).
  const sections = [];
  for (const [rawKey, val] of entries) {
    const title = cleanText(String(rawKey));
    if (!title) continue;

    if (isEmptyContainer(val)) {
      sections.push({ title, fields: [] });
    } else if (val !== null && typeof val === 'object') {
      const fields = flattenFields(val, '', visited);
      sections.push({ title, fields });
    } else {
      const value = formatScalar(val);
      sections.push({
        title,
        fields: [{ label: title, value }],
      });
    }
  }
  return sections;
}

/**
 * Convert a parsed PHP-serialized MyDoc protocol tree (or live MyDoc 6-tuple /
 * details[] array) into clean normalized sections:
 * [{ title: string, fields: [{ label: string, value: string }] }].
 * Empty a:0:{} section headers are explicitly preserved with fields: [].
 */
export function extractClinicalSections(parsed, defaultTitle = 'Протокол осмотра') {
  return extractClinicalSectionsInternal(parsed, defaultTitle, new WeakSet());
}
