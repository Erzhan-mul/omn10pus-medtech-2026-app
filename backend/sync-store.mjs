// Cross-device server sync store with strict role/branch RBAC (HTTP 403),
// server-side draft invisibility for patients (status=0 -> protocol: null),
// explicit 2-step publish confirmation, bounded memory (<=80 visits), and
// atomic file persistence. Strictly mydocWriteEnabled=false (never writes to MyDoc).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const VALID_ROLES = Object.freeze(['patient', 'doctor-all', 'doctor-md-only']);
export const MAX_VISITS = 80;

const UTC5_MS = 5 * 3_600_000;
const DAY_MS = 86_400_000;
const POS_INT_RE = /^[1-9]\d{0,14}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

const DEFAULT_BRANCH_META = Object.freeze({
  2: Object.freeze({
    id: 2,
    name: 'Первый филиал (MD)',
    shortName: 'MD',
    prefix: 'MD',
    balanceKzt: 15_000,
    bonusPoints: 1_250,
    initialSeq: 1002,
  }),
  19: Object.freeze({
    id: 19,
    name: 'Второй Филиал (MD-2)',
    shortName: 'MD-2',
    prefix: 'MD2',
    balanceKzt: 0,
    bonusPoints: 0,
    initialSeq: 2002,
  }),
});

function branchMetadata(branchId) {
  const known = DEFAULT_BRANCH_META[branchId];
  if (known) return known;
  return {
    id: branchId,
    name: `Филиал #${branchId}`,
    shortName: `B${branchId}`,
    prefix: `B${branchId}`,
    balanceKzt: 0,
    bonusPoints: 0,
    initialSeq: 3001,
  };
}

function normalizeAllowedBranchIds(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 16) {
    throw new Error('INVALID_ALLOWED_BRANCH_IDS');
  }
  const parsed = input.map(v => Number(v));
  if (!parsed.every(n => Number.isSafeInteger(n) && n > 0) || new Set(parsed).size !== parsed.length) {
    throw new Error('INVALID_ALLOWED_BRANCH_IDS');
  }
  return Object.freeze(parsed);
}

function formatUtc5Date(epochMs, dayOffset = 0) {
  const shifted = new Date(epochMs + UTC5_MS + dayOffset * DAY_MS);
  return shifted.toISOString().slice(0, 10);
}

function validCalendarDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function addMinutesToTime(timeFrom, durationMin) {
  const match = TIME_RE.exec(timeFrom);
  if (!match) return '10:30';
  const totalMin = (Number(match[1]) * 60 + Number(match[2]) + durationMin) % (24 * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function cleanText(value, maxLen, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  const stripped = value.replace(CTRL_RE, '');
  const normalized = multiline
    ? stripped.replace(/\r\n?/g, '\n').trim()
    : stripped.replace(/\s+/g, ' ').trim();
  return normalized.slice(0, maxLen);
}

function normalizeIcd10(input) {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'string') {
    const trimmed = cleanText(input, 160);
    return trimmed || null;
  }
  if (typeof input === 'object' && !Array.isArray(input)) {
    const code = cleanText(String(input.code ?? ''), 24);
    const label = cleanText(String(input.label ?? ''), 200);
    if (!code && !label) return null;
    return { code, label };
  }
  return null;
}

function normalizeSections(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const title = cleanText(String(item.title ?? ''), 120);
    const value = cleanText(String(item.value ?? ''), 2000, { multiline: true });
    if (!title && !value) continue;
    out.push({ title: title || 'Раздел', value });
  }
  return out;
}

function parseBranchId(raw) {
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw > 0) return raw;
    return null;
  }
  if (typeof raw === 'string' && POS_INT_RE.test(raw.trim())) {
    const num = Number(raw.trim());
    if (Number.isSafeInteger(num) && num > 0) return num;
  }
  return null;
}

function syncEnvelope(payload) {
  return {
    mode: 'server-sync',
    mydocWriteEnabled: false,
    ...payload,
  };
}

function buildSeedState(allowedBranches, nowFn) {
  const ts = nowFn();
  const isoNow = new Date(ts).toISOString();
  const tomorrow = formatUtc5Date(ts, 1);
  const yesterday = formatUtc5Date(ts, -1);
  const yesterdayIso = new Date(ts - DAY_MS).toISOString();
  const visits = [];

  if (allowedBranches.includes(2)) {
    const md = branchMetadata(2);
    visits.push({
      id: 'seed-md-upcoming-1',
      number: 'MD-1001',
      branchId: 2,
      branchName: md.name,
      serviceName: 'УЗИ почек и надпочечников',
      priceKzt: 8_500,
      durationMin: 30,
      specialistLabel: 'Специалист #1',
      date: tomorrow,
      timeFrom: '10:30',
      timeTo: '11:00',
      appointmentStatus: 'upcoming',
      protocol: null,
      createdAt: new Date(ts - 60_000).toISOString(),
      updatedAt: isoNow,
      isSeed: true,
    });
    visits.push({
      id: 'seed-md-past-1',
      number: 'MD-0901',
      branchId: 2,
      branchName: md.name,
      serviceName: 'Первичный осмотр терапевта',
      priceKzt: 7_500,
      durationMin: 30,
      specialistLabel: 'Специалист #1',
      date: yesterday,
      timeFrom: '09:00',
      timeTo: '09:30',
      appointmentStatus: 'past',
      protocol: {
        status: 1,
        templateId: 'tpl-general-consult',
        templateTitle: 'Первичный осмотр терапевта',
        summary: 'Жалобы на периодическую головную боль напряжения к вечеру. АД 120/80 мм рт. ст., ЧСС 72 уд/мин, температура 36.6 °C. Данных за острую патологию не выявлено.',
        nextStep: 'Дневник артериального давления 7 дней, питьевой режим 1.5–2 л/сут, плановый повторный приём через 14 дней при сохранении симптомов.',
        icd10: { code: 'R51', label: 'Головная боль' },
        sections: [
          { title: 'Жалобы и повод', value: 'Периодическая головная боль к вечеру в течение 5 дней.' },
          { title: 'Объективно и осмотр', value: 'Общее состояние удовлетворительное. АД 120/80 мм рт. ст., ЧСС 72 уд/мин, SpO2 99%.' },
          { title: 'Заключение', value: 'Головная боль напряжённого типа без признаков острой неврологической патологии (R51).' },
          { title: 'План и рекомендации', value: 'Режим сна и отдыха, дневник АД 7 дней, повторный визит через 14 дней при сохранении жалоб.' },
        ],
        updatedAt: yesterdayIso,
        publishedAt: yesterdayIso,
      },
      createdAt: yesterdayIso,
      updatedAt: yesterdayIso,
      isSeed: true,
    });
  }

  if (allowedBranches.includes(19)) {
    const md2 = branchMetadata(19);
    visits.push({
      id: 'seed-md2-upcoming-1',
      number: 'MD2-2001',
      branchId: 19,
      branchName: md2.name,
      serviceName: 'Консультация терапевта первичная',
      priceKzt: 9_000,
      durationMin: 30,
      specialistLabel: 'Специалист #2',
      date: tomorrow,
      timeFrom: '14:00',
      timeTo: '14:30',
      appointmentStatus: 'upcoming',
      protocol: null,
      createdAt: new Date(ts - 30_000).toISOString(),
      updatedAt: isoNow,
      isSeed: true,
    });
  }

  const counters = {};
  for (const branchId of allowedBranches) {
    counters[String(branchId)] = branchMetadata(branchId).initialSeq;
  }

  return {
    version: 1,
    updatedAt: isoNow,
    counters,
    visits,
  };
}

function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors if temp file was never created.
    }
    throw error;
  }
}

function loadStateFromDisk(filePath) {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.visits) || typeof parsed.counters !== 'object') {
    throw new Error('INVALID_SYNC_STATE_FILE');
  }
  return parsed;
}

export function createSyncStore({
  statePath = null,
  allowedBranchIds = [2, 19],
  now = () => Date.now(),
} = {}) {
  const branches = normalizeAllowedBranchIds(allowedBranchIds);
  const persistPath = typeof statePath === 'string' && statePath.trim() ? statePath.trim() : null;

  let state;
  if (persistPath) {
    const loaded = loadStateFromDisk(persistPath);
    if (loaded) {
      state = loaded;
    } else {
      state = buildSeedState(branches, now);
      atomicWriteJson(persistPath, state);
    }
  } else {
    state = buildSeedState(branches, now);
  }

  function persist() {
    if (persistPath) {
      atomicWriteJson(persistPath, state);
    }
  }

  function allowedBranchesForRole(role) {
    if (role === 'doctor-md-only') {
      return branches.includes(2) ? [2] : [branches[0]];
    }
    return [...branches];
  }

  function validateRole(role) {
    if (typeof role !== 'string' || !VALID_ROLES.includes(role)) {
      return {
        status: 403,
        body: syncEnvelope({
          ok: false,
          error: 'ROLE_FORBIDDEN',
          role: role ?? null,
          allowedRoles: [...VALID_ROLES],
          message: 'Укажите допустимую роль в заголовке X-Omn10pus-Role.',
        }),
      };
    }
    return null;
  }

  function buildBranchDenied(role, requestedBranchId) {
    const roleAllowed = allowedBranchesForRole(role);
    const isMdOnlyToMd2 = role === 'doctor-md-only' && requestedBranchId === 19;
    const proof = isMdOnlyToMd2
      ? 'Сервер заблокировал доступ врача филиала MD к данным филиала MD-2 (HTTP 403).'
      : role === 'doctor-md-only'
        ? `Сервер заблокировал доступ врача филиала MD к данным филиала #${requestedBranchId} (HTTP 403).`
        : `Сервер заблокировал доступ роли ${role} к филиалу #${requestedBranchId} (HTTP 403).`;
    return {
      status: 403,
      body: syncEnvelope({
        ok: false,
        error: 'BRANCH_ACCESS_DENIED',
        role,
        requestedBranchId,
        allowedBranchIds: roleAllowed,
        proof,
      }),
    };
  }

  function checkRoleAndBranch(role, rawBranchId) {
    const roleError = validateRole(role);
    if (roleError) return { error: roleError };

    const branchId = parseBranchId(rawBranchId);
    if (branchId === null) {
      return {
        error: {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_BRANCH_ID',
            role,
            message: 'Укажите корректный branchId.',
          }),
        },
      };
    }

    const roleAllowed = allowedBranchesForRole(role);
    if (!branches.includes(branchId) || !roleAllowed.includes(branchId)) {
      return { error: buildBranchDenied(role, branchId) };
    }

    return { branchId, roleAllowed };
  }

  // Wire-level DTO projection: patients NEVER receive status=0 drafts across the wire.
  function projectVisit(visit, role) {
    const isPatient = role === 'patient';
    const rawProtocol = visit.protocol;
    let visibleProtocol = null;
    if (rawProtocol && typeof rawProtocol === 'object') {
      if (!isPatient || rawProtocol.status === 1) {
        visibleProtocol = structuredClone(rawProtocol);
      }
    }
    return {
      id: visit.id,
      number: visit.number,
      branchId: visit.branchId,
      branchName: visit.branchName,
      serviceName: visit.serviceName,
      priceKzt: visit.priceKzt,
      durationMin: visit.durationMin,
      specialistLabel: visit.specialistLabel,
      date: visit.date,
      timeFrom: visit.timeFrom,
      timeTo: visit.timeTo,
      appointmentStatus: visit.appointmentStatus,
      protocol: visibleProtocol,
      createdAt: visit.createdAt,
      updatedAt: visit.updatedAt,
    };
  }

  function nextVisitNumber(branchId) {
    const meta = branchMetadata(branchId);
    const key = String(branchId);
    const current = Number.isSafeInteger(state.counters[key]) && state.counters[key] > 0
      ? state.counters[key]
      : meta.initialSeq;
    state.counters[key] = current + 1;
    return `${meta.prefix}-${String(current).padStart(4, '0')}`;
  }

  function enforceVisitCap() {
    while (state.visits.length > MAX_VISITS) {
      let evictIndex = -1;
      for (let i = 0; i < state.visits.length; i++) {
        if (!state.visits[i].isSeed) {
          if (evictIndex === -1 || state.visits[i].createdAt < state.visits[evictIndex].createdAt) {
            evictIndex = i;
          }
        }
      }
      if (evictIndex === -1) evictIndex = 0;
      state.visits.splice(evictIndex, 1);
    }
  }

  return {
    getState({ role, branchId } = {}) {
      const access = checkRoleAndBranch(role, branchId);
      if (access.error) return access.error;

      const meta = branchMetadata(access.branchId);
      const visits = state.visits
        .filter(v => v.branchId === access.branchId)
        .sort((a, b) => {
          const statusRankA = a.appointmentStatus === 'upcoming' ? 0 : 1;
          const statusRankB = b.appointmentStatus === 'upcoming' ? 0 : 1;
          if (statusRankA !== statusRankB) return statusRankA - statusRankB;
          if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
          return a.id.localeCompare(b.id);
        })
        .map(v => projectVisit(v, role));

      return {
        status: 200,
        body: syncEnvelope({
          ok: true,
          role,
          branchId: meta.id,
          branchName: meta.name,
          balanceKzt: meta.balanceKzt,
          bonusPoints: meta.bonusPoints,
          updatedAt: state.updatedAt,
          visits,
        }),
      };
    },

    createVisit({
      role,
      branchId,
      serviceName,
      priceKzt = 0,
      durationMin = 30,
      specialistLabel = 'Специалист #1',
      date,
      timeFrom = '10:00',
      timeTo,
    } = {}) {
      const access = checkRoleAndBranch(role, branchId);
      if (access.error) return access.error;

      const cleanService = cleanText(serviceName, 160);
      if (!cleanService) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_SERVICE_NAME',
            message: 'Укажите название услуги.',
          }),
        };
      }

      const parsedPrice = Number(priceKzt);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 10_000_000) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_PRICE',
            message: 'Некорректная стоимость услуги.',
          }),
        };
      }

      const parsedDuration = Number(durationMin);
      if (!Number.isInteger(parsedDuration) || parsedDuration < 5 || parsedDuration > 480) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_DURATION',
            message: 'Длительность услуги должна быть от 5 до 480 минут.',
          }),
        };
      }

      const ts = now();
      const visitDate = date === undefined || date === null || date === ''
        ? formatUtc5Date(ts, 1)
        : String(date).trim();
      if (!validCalendarDate(visitDate)) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_DATE',
            message: 'Дата визита должна быть в формате YYYY-MM-DD.',
          }),
        };
      }

      const cleanFrom = typeof timeFrom === 'string' && TIME_RE.test(timeFrom.trim())
        ? timeFrom.trim()
        : null;
      if (!cleanFrom) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_TIME',
            message: 'Время начала должно быть в формате HH:MM.',
          }),
        };
      }

      const cleanTo = timeTo === undefined || timeTo === null || timeTo === ''
        ? addMinutesToTime(cleanFrom, parsedDuration)
        : (typeof timeTo === 'string' && TIME_RE.test(timeTo.trim()) ? timeTo.trim() : null);
      if (!cleanTo) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_TIME',
            message: 'Время окончания должно быть в формате HH:MM.',
          }),
        };
      }

      const cleanSpecialist = cleanText(specialistLabel, 80) || 'Специалист #1';
      const meta = branchMetadata(access.branchId);
      const number = nextVisitNumber(meta.id);
      const isoNow = new Date(ts).toISOString();
      const visit = {
        id: `visit-${number.toLowerCase()}-${randomBytes(3).toString('hex')}`,
        number,
        branchId: meta.id,
        branchName: meta.name,
        serviceName: cleanService,
        priceKzt: Math.round(parsedPrice),
        durationMin: parsedDuration,
        specialistLabel: cleanSpecialist,
        date: visitDate,
        timeFrom: cleanFrom,
        timeTo: cleanTo,
        appointmentStatus: 'upcoming',
        protocol: null,
        createdAt: isoNow,
        updatedAt: isoNow,
        isSeed: false,
      };

      state.visits.push(visit);
      enforceVisitCap();
      state.updatedAt = isoNow;
      persist();

      return {
        status: 201,
        body: syncEnvelope({
          ok: true,
          visit: projectVisit(visit, role),
        }),
      };
    },

    saveProtocol({
      role,
      visitId,
      templateId = 'custom-protocol',
      templateTitle = 'Протокол приёма',
      summary = '',
      nextStep = '',
      icd10 = null,
      sections = [],
      publish = false,
      confirmPublish = false,
    } = {}) {
      const roleError = validateRole(role);
      if (roleError) return roleError;

      if (role === 'patient') {
        return {
          status: 403,
          body: syncEnvelope({
            ok: false,
            error: 'ROLE_FORBIDDEN',
            role: 'patient',
            message: 'Пациент не может редактировать или публиковать протоколы врача.',
          }),
        };
      }

      if (typeof visitId !== 'string' || !visitId.trim()) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_VISIT_ID',
            message: 'Укажите корректный visitId.',
          }),
        };
      }

      const visit = state.visits.find(v => v.id === visitId.trim());
      if (!visit) {
        return {
          status: 404,
          body: syncEnvelope({
            ok: false,
            error: 'VISIT_NOT_FOUND',
            visitId: visitId.trim(),
            message: 'Визит не найден.',
          }),
        };
      }

      const roleAllowed = allowedBranchesForRole(role);
      if (!branches.includes(visit.branchId) || !roleAllowed.includes(visit.branchId)) {
        return buildBranchDenied(role, visit.branchId);
      }

      if (typeof publish !== 'boolean') {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'INVALID_PUBLISH_FLAG',
            message: 'Поле publish должно быть логическим значением.',
          }),
        };
      }

      if (publish === true && confirmPublish !== true) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'CONFIRM_PUBLISH_REQUIRED',
            message: 'Для публикации протокола пациенту требуется явное подтверждение (confirmPublish: true).',
          }),
        };
      }

      const cleanSummary = cleanText(summary, 4000, { multiline: true });
      const cleanNextStep = cleanText(nextStep, 2000, { multiline: true });
      const cleanSections = normalizeSections(sections);
      if (!cleanSummary && cleanSections.every(s => !s.value)) {
        return {
          status: 400,
          body: syncEnvelope({
            ok: false,
            error: 'EMPTY_PROTOCOL',
            message: 'Заполните краткое заключение или разделы протокола перед сохранением.',
          }),
        };
      }

      const isoNow = new Date(now()).toISOString();
      const status = publish ? 1 : 0;
      const previousPublishedAt = visit.protocol?.publishedAt ?? null;

      visit.protocol = {
        status,
        templateId: cleanText(String(templateId ?? ''), 120) || 'custom-protocol',
        templateTitle: cleanText(String(templateTitle ?? ''), 160) || 'Протокол приёма',
        summary: cleanSummary,
        nextStep: cleanNextStep,
        icd10: normalizeIcd10(icd10),
        sections: cleanSections,
        updatedAt: isoNow,
        publishedAt: status === 1 ? (previousPublishedAt ?? isoNow) : null,
      };
      // Invariant: saving or publishing a protocol NEVER mutates visit.appointmentStatus!
      visit.updatedAt = isoNow;
      state.updatedAt = isoNow;
      persist();

      return {
        status: 200,
        body: syncEnvelope({
          ok: true,
          visit: projectVisit(visit, role),
        }),
      };
    },

    auditAccess({ role, branchId } = {}) {
      const access = checkRoleAndBranch(role, branchId);
      if (access.error) return access.error;

      const meta = branchMetadata(access.branchId);
      return {
        status: 200,
        body: syncEnvelope({
          ok: true,
          role,
          requestedBranchId: meta.id,
          allowedBranchIds: access.roleAllowed,
          branchName: meta.name,
          proof: `Сервер подтвердил доступ роли ${role} к филиалу ${meta.shortName} (HTTP 200).`,
          checkedAt: new Date(now()).toISOString(),
        }),
      };
    },
  };
}
