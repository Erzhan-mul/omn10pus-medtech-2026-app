// Pure TypeScript client & contract validators for Omn10pus Championship v2 BFF.
// Self-contained (zero imports) so it runs identically in Expo Metro, tsc --noEmit,
// and Node 24 native TypeScript tests.
// Communicates strictly over EXPO_PUBLIC_MYDOC_PILOT_ORIGIN (trusted origin check).
// Never stores tokens, never constructs direct clinical MIS URLs, and never
// silently falls back to mock records when the server is unreachable.

export type SyncRole = 'patient' | 'doctor-all' | 'doctor-md-only';
export type CashboxKind = 'kaspi' | 'bonus' | 'cash' | 'card' | 'other';

export type GatewayHealthPayload = {
  ok: boolean;
  service: string;
  mode: string;
  timezone: string;
  utcOffset: string;
  updatedAtUtc5: string;
  publicTestCatalog: boolean;
  readbackEnabled: boolean;
  writeEnabled: boolean;
  allowedBranchIds: number[];
  cacheTtlSeconds: number;
  minRequestIntervalMs: number;
  features: {
    clinicalRead: boolean;
    crossDeviceSync: boolean;
    clinicalAi: boolean;
  };
};

export type LiveProtocolField = {
  label: string;
  value: string;
};

export type LiveProtocolSection = {
  title: string;
  fields: LiveProtocolField[];
};

export type LiveClinicalProtocol = {
  id: string;
  title: string;
  category: string;
  status: 1;
  dateLabel: string;
  branchLabel: string;
  sections: LiveProtocolSection[];
  piiScrubbed: boolean;
};

export type LiveProtocolsPayload = {
  ok: true;
  source: string;
  cached: boolean;
  updatedAt: string;
  count: number;
  protocols: LiveClinicalProtocol[];
};

export type LiveTemplateField = {
  key: string;
  label: string;
  placeholder: string;
};

export type LiveTemplateSection = {
  title: string;
  fields: LiveTemplateField[];
};

export type LiveClinicalTemplate = {
  id: string;
  title: string;
  sectionCount: number;
  sections: LiveTemplateSection[];
};

export type LiveTemplatesPayload = {
  ok: true;
  source: string;
  cached: boolean;
  updatedAt: string;
  templates: LiveClinicalTemplate[];
};

export type LiveCashbox = {
  id: number;
  name: string;
  kind: CashboxKind;
};

export type LiveCashboxesPayload = {
  ok: true;
  source: string;
  cached: boolean;
  branchId: number;
  branchName: string;
  cashboxes: LiveCashbox[];
};

export type DoctorScopeEntry = {
  id: string;
  label: string;
  roleKey: string;
  allowedBranchIds: number[];
  branchNames: string[];
};

export type DoctorScopePayload = {
  ok: true;
  source: string;
  cached: boolean;
  doctors: DoctorScopeEntry[];
};

export type Icd10Suggestion = {
  code: string;
  label: string;
};

export type SyncProtocolSection = {
  title: string;
  value: string;
};

export type SyncVisitProtocol = {
  status: 0 | 1;
  templateId: string | null;
  templateTitle: string | null;
  summary: string;
  nextStep: string;
  icd10: Icd10Suggestion | null;
  sections: SyncProtocolSection[];
  updatedAt: string | null;
  publishedAt: string | null;
};

export type SyncVisit = {
  id: string;
  number: string;
  branchId: number;
  branchName: string;
  serviceName: string;
  priceKzt: number | null;
  durationMin: number | null;
  specialistLabel: string;
  date: string;
  timeFrom: string;
  timeTo: string;
  appointmentStatus: string;
  createdAt: string | null;
  protocol: SyncVisitProtocol | null;
};

export type SyncStatePayload = {
  ok: true;
  mode: string;
  mydocWriteEnabled: boolean;
  role: SyncRole;
  branchId: number;
  branchName: string;
  balanceKzt: number;
  bonusPoints: number;
  updatedAt: string;
  visits: SyncVisit[];
};

export type CreateSyncVisitPayload = {
  branchId: number;
  serviceName: string;
  priceKzt?: number;
  durationMin?: number;
  specialistLabel?: string;
  date: string;
  timeFrom: string;
  timeTo: string;
};

export type SaveSyncProtocolPayload = {
  templateId?: string;
  templateTitle?: string;
  summary: string;
  nextStep?: string;
  icd10?: Icd10Suggestion | string | null;
  sections?: SyncProtocolSection[];
  publish: boolean;
  confirmPublish?: boolean;
};

export type RbacAuditBody = {
  ok: boolean;
  error: string | null;
  role: string | null;
  requestedBranchId: number | null;
  allowedBranchIds: number[];
  proof: string | null;
  raw: Record<string, unknown>;
};

export type RbacAuditResult = {
  status: number;
  body: RbacAuditBody;
};

export type AiTriageServiceInput = {
  branchId: number;
  branchName: string;
  id: number;
  name: string;
  cost: number | null;
  durationMin: number | null;
};

export type AiTriageRecommendation = {
  branchId: number;
  branchName: string;
  serviceId: number;
  name: string;
  cost: number | null;
  durationMin: number | null;
  rationale: string;
  score: number | null;
};

export type AiAnonymizationInfo = {
  applied: boolean;
  strippedCount: number;
  badges: string[];
};

export type AiTriageResult = {
  ok: true;
  engine: string;
  disclaimer: string;
  urgency: 'routine' | 'soon' | 'urgent';
  summary: string;
  recommendations: AiTriageRecommendation[];
  anonymization: AiAnonymizationInfo | null;
};

export type AiExplainProtocolPayload = {
  title?: string;
  summary?: string;
  nextStep?: string;
  sections?: Array<{
    title: string;
    value?: string;
    fields?: Array<{ label: string; value: string }>;
  }>;
};

export type AiChecklistItem = {
  id: string;
  text: string;
  tag: string;
};

export type AiExplainProtocolResult = {
  ok: true;
  engine: string;
  plainSummary: string;
  checklist: AiChecklistItem[];
  redFlags: string[];
  disclaimer: string;
  anonymization: AiAnonymizationInfo;
};

export type AiStructureNotePayload = {
  rawNote: string;
  templateTitle?: string;
};

export type AiStructureNoteResult = {
  ok: true;
  engine: string;
  summary: string;
  nextStep: string;
  sections: SyncProtocolSection[];
  icd10: Icd10Suggestion | null;
  targetStatus: 0;
  requiresDoctorApproval: true;
  disclaimer: string;
  anonymization: AiAnonymizationInfo | null;
};

export class ChampionshipApiError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly payload: Record<string, unknown> | null;

  constructor(
    message: string,
    status: number | null = null,
    code: string | null = null,
    payload: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ChampionshipApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function trustedPilotOrigin(value?: string): string | null {
  if (!value || value.length > 270) return null;
  const trimmed = value.trim();
  if (trimmed !== value) return null;
  const parts = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/.exec(trimmed.toLowerCase());
  if (!parts) return null;
  const [, scheme, host, port] = parts;
  if (host.length > 253 || (port && Number(port) > 65535) || /(^|\.)(my-doc|mydoc)\.kz$/.test(host)) {
    return null;
  }
  if (scheme === 'http' && host !== 'localhost' && host !== '127.0.0.1') return null;
  if (host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null;
  try {
    const url = new URL(trimmed.toLowerCase());
    return url.hostname === host && url.origin === trimmed.toLowerCase() ? url.origin : null;
  } catch {
    return null;
  }
}

const VALID_ROLES: readonly SyncRole[] = ['patient', 'doctor-all', 'doctor-md-only'];

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isPosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown, fallback: number | null = null): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseCashboxKind(value: unknown): CashboxKind {
  if (value === 'kaspi' || value === 'bonus' || value === 'cash' || value === 'card' || value === 'other') {
    return value;
  }
  return 'other';
}

function parseIcd10(value: unknown): Icd10Suggestion | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parts = trimmed.split(/\s*[·—-]\s*/);
    return { code: parts[0] ?? trimmed, label: parts.slice(1).join(' — ') };
  }
  if (isObject(value) && typeof value.code === 'string' && value.code.trim()) {
    return {
      code: value.code.trim(),
      label: str(value.label || value.name || value.title).trim(),
    };
  }
  return null;
}

function parseAnonymization(raw: unknown): AiAnonymizationInfo | null {
  if (!isObject(raw)) return null;
  const badges = Array.isArray(raw.badges)
    ? raw.badges.filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
    : [];
  const strippedCount = typeof raw.strippedCount === 'number' && Number.isFinite(raw.strippedCount)
    ? raw.strippedCount
    : 0;
  return {
    applied: raw.applied !== false,
    strippedCount,
    badges: badges.length > 0 ? badges : ['0 ФИО', '0 ИИН/БИН', '0 телефонов'],
  };
}

function parseSyncProtocol(raw: unknown): SyncVisitProtocol | null {
  if (!isObject(raw)) return null;
  const status = raw.status === 1 ? 1 : 0;
  const sectionsRaw = Array.isArray(raw.sections) ? raw.sections : [];
  const sections: SyncProtocolSection[] = sectionsRaw
    .filter(isObject)
    .map(item => ({
      title: str(item.title, 'Раздел'),
      value: str(item.value),
    }))
    .filter(s => s.title.trim().length > 0);
  return {
    status,
    templateId: typeof raw.templateId === 'string' ? raw.templateId : null,
    templateTitle: typeof raw.templateTitle === 'string' ? raw.templateTitle : null,
    summary: str(raw.summary),
    nextStep: str(raw.nextStep),
    icd10: parseIcd10(raw.icd10),
    sections,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : null,
  };
}

function parseSyncVisit(raw: unknown): SyncVisit {
  if (!isObject(raw) || (typeof raw.id !== 'string' && typeof raw.id !== 'number')) {
    throw new ChampionshipApiError('Некорректная карточка визита в ответе сервера синхронизации.');
  }
  const id = String(raw.id);
  const number = str(raw.number || raw.visitNumber || raw.code, id);
  return {
    id,
    number,
    branchId: isPosInt(raw.branchId) ? raw.branchId : 2,
    branchName: str(raw.branchName, raw.branchId === 19 ? 'Второй Филиал (MD-2)' : 'Первый филиал (MD)'),
    serviceName: str(raw.serviceName, 'Консультация специалиста'),
    priceKzt: num(raw.priceKzt ?? raw.cost),
    durationMin: num(raw.durationMin),
    specialistLabel: str(raw.specialistLabel, 'Специалист #1'),
    date: str(raw.date),
    timeFrom: str(raw.timeFrom),
    timeTo: str(raw.timeTo),
    appointmentStatus: str(raw.appointmentStatus || raw.status, 'upcoming'),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    protocol: parseSyncProtocol(raw.protocol),
  };
}

async function requestGatewayJson(options: {
  baseOrigin: string;
  pathWithQuery: string;
  method?: 'GET' | 'POST' | 'PUT';
  role?: SyncRole;
  body?: Record<string, unknown>;
  allowStatuses?: readonly number[];
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{ status: number; data: Record<string, unknown> }> {
  const {
    baseOrigin,
    pathWithQuery,
    method = 'GET',
    role,
    body,
    allowStatuses = [200],
    signal,
    fetchFn = fetch,
  } = options;

  const validOrigin = trustedPilotOrigin(baseOrigin);
  if (!validOrigin) {
    throw new ChampionshipApiError('Некорректный адрес шлюза Omn10pus.');
  }
  if (role !== undefined && !VALID_ROLES.includes(role)) {
    throw new ChampionshipApiError('Неизвестная роль пользователя.');
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (role) headers['X-Omn10pus-Role'] = role;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const url = validOrigin + pathWithQuery;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ChampionshipApiError(
      'Нет соединения с сервером Omn10pus. Проверьте сеть и нажмите «Повторить».',
      null,
      'NETWORK_ERROR',
    );
  }

  if (response.redirected) {
    throw new ChampionshipApiError('Сервер вернул небезопасное перенаправление.', response.status, 'REDIRECT_BLOCKED');
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ChampionshipApiError(
      `Некорректный ответ сервера (HTTP ${response.status}).`,
      response.status,
      'INVALID_CONTENT_TYPE',
    );
  }
  const text = await response.text();
  if (text.length > 512 * 1024) {
    throw new ChampionshipApiError('Ответ сервера превысил допустимый размер.', response.status, 'PAYLOAD_TOO_LARGE');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ChampionshipApiError('Сервер вернул повреждённый JSON.', response.status, 'INVALID_JSON');
  }
  if (!isObject(parsed)) {
    throw new ChampionshipApiError('Неверный формат ответа сервера.', response.status, 'INVALID_SHAPE');
  }

  if (!allowStatuses.includes(response.status)) {
    const code = typeof parsed.error === 'string'
      ? parsed.error
      : typeof parsed.code === 'string'
        ? parsed.code
        : null;
    const serverMessage = typeof parsed.proof === 'string' && parsed.proof.length <= 280
      ? parsed.proof
      : typeof parsed.message === 'string' && parsed.message.length <= 240
        ? parsed.message
        : `Сервер вернул ошибку (HTTP ${response.status}).`;
    throw new ChampionshipApiError(serverMessage, response.status, code, parsed);
  }

  return { status: response.status, data: parsed };
}

export async function fetchGatewayHealth(
  origin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<GatewayHealthPayload> {
  const { data } = await requestGatewayJson({ baseOrigin: origin, pathWithQuery: '/health', signal, fetchFn });
  const allowedBranchIds = Array.isArray(data.allowedBranchIds)
    ? data.allowedBranchIds.filter(isPosInt)
    : [];
  const rawFeatures = isObject(data.features) ? data.features : null;
  return {
    ok: Boolean(data.ok),
    service: str(data.service, 'omn10pus-mydoc-live-gateway'),
    mode: str(data.mode, 'live-read'),
    timezone: str(data.timezone, 'Asia/Almaty'),
    utcOffset: str(data.utcOffset, '+05:00'),
    updatedAtUtc5: str(data.updatedAtUtc5),
    publicTestCatalog: Boolean(data.publicTestCatalog),
    readbackEnabled: Boolean(data.readbackEnabled),
    writeEnabled: Boolean(data.writeEnabled),
    allowedBranchIds,
    cacheTtlSeconds: num(data.cacheTtlSeconds, 60) ?? 60,
    minRequestIntervalMs: num(data.minRequestIntervalMs, 2000) ?? 2000,
    features: {
      clinicalRead: Boolean(rawFeatures?.clinicalRead),
      crossDeviceSync: Boolean(rawFeatures?.crossDeviceSync),
      clinicalAi: Boolean(rawFeatures?.clinicalAi),
    },
  };
}

export async function fetchLiveProtocols(
  origin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveProtocolsPayload> {
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/live/protocols',
    signal,
    fetchFn,
  });
  if (!Array.isArray(data.protocols)) {
    throw new ChampionshipApiError('Ответ с живыми протоколами MyDoc не прошёл проверку контракта.');
  }
  const protocols: LiveClinicalProtocol[] = [];
  for (const item of data.protocols) {
    if (!isObject(item)) continue;
    // Defense-in-depth: strictly render published (status=1) protocols only.
    if (item.status !== 1 && item.status !== '1') continue;
    const rawSections = Array.isArray(item.sections) ? item.sections : [];
    const sections: LiveProtocolSection[] = rawSections
      .filter(isObject)
      .map(sec => {
        const rawFields = Array.isArray(sec.fields) ? sec.fields : [];
        const fields: LiveProtocolField[] = rawFields
          .filter(isObject)
          .map(f => ({
            label: str(f.label, 'Поле'),
            value: str(f.value),
          }))
          .filter(f => f.label.trim().length > 0 || f.value.trim().length > 0);
        return {
          title: str(sec.title, 'Раздел протокола'),
          fields,
        };
      });
    protocols.push({
      id: String(item.id ?? protocols.length + 1),
      title: str(item.title, `Протокол #${protocols.length + 1}`),
      category: str(item.category, 'Приём'),
      status: 1,
      dateLabel: str(item.dateLabel || item.date, 'Живой стенд MyDoc'),
      branchLabel: str(item.branchLabel || item.branchName, 'Тестовый филиал'),
      sections,
      piiScrubbed: item.piiScrubbed !== false,
    });
  }
  return {
    ok: true,
    source: str(data.source, 'mydoc-live-api'),
    cached: Boolean(data.cached),
    updatedAt: str(data.updatedAt || data.updatedAtUtc5),
    count: typeof data.count === 'number' ? data.count : protocols.length,
    protocols,
  };
}

export async function fetchLiveTemplates(
  origin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveTemplatesPayload> {
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/live/templates',
    signal,
    fetchFn,
  });
  if (!Array.isArray(data.templates)) {
    throw new ChampionshipApiError('Ответ с шаблонами протоколов MyDoc не прошёл проверку контракта.');
  }
  const templates: LiveClinicalTemplate[] = data.templates
    .filter(isObject)
    .map((tpl, idx) => {
      const rawSections = Array.isArray(tpl.sections) ? tpl.sections : [];
      const sections: LiveTemplateSection[] = rawSections
        .filter(isObject)
        .map(sec => {
          const rawFields = Array.isArray(sec.fields) ? sec.fields : [];
          const fields: LiveTemplateField[] = rawFields
            .filter(isObject)
            .map((f, fIdx) => ({
              key: str(f.key, `field_${fIdx + 1}`),
              label: str(f.label, `Поле ${fIdx + 1}`),
              placeholder: str(f.placeholder, 'Введите данные осмотра'),
            }));
          return {
            title: str(sec.title, 'Раздел'),
            fields,
          };
        });
      return {
        id: String(tpl.id ?? `tpl-${idx + 1}`),
        title: str(tpl.title, `Шаблон протокола #${idx + 1}`),
        sectionCount: typeof tpl.sectionCount === 'number' ? tpl.sectionCount : sections.length,
        sections,
      };
    });
  return {
    ok: true,
    source: str(data.source, 'mydoc-live-api'),
    cached: Boolean(data.cached),
    updatedAt: str(data.updatedAt || data.updatedAtUtc5),
    templates,
  };
}

export async function fetchLiveCashboxes(
  origin: string,
  branchId: number,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LiveCashboxesPayload> {
  if (!isPosInt(branchId)) {
    throw new ChampionshipApiError('Некорректный идентификатор филиала для загрузки касс.');
  }
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: `/v1/live/cashboxes?branch_id=${branchId}`,
    signal,
    fetchFn,
  });
  if (!Array.isArray(data.cashboxes)) {
    throw new ChampionshipApiError('Ответ со списком касс филиала не прошёл проверку контракта.');
  }
  const cashboxes: LiveCashbox[] = data.cashboxes.map((item, idx) => {
    if (!isObject(item) || typeof item.name !== 'string') {
      throw new ChampionshipApiError('Некорректная запись кассы в ответе шлюза.');
    }
    if ('bin' in item || 'account' in item || 'iban' in item) {
      throw new ChampionshipApiError('Ответ касс содержит неотфильтрованные реквизиты.');
    }
    return {
      id: isPosInt(item.id) ? item.id : idx + 1,
      name: item.name,
      kind: parseCashboxKind(item.kind),
    };
  });
  return {
    ok: true,
    source: str(data.source, 'mydoc-live-api'),
    cached: Boolean(data.cached),
    branchId: isPosInt(data.branchId) ? data.branchId : branchId,
    branchName: str(data.branchName, branchId === 19 ? 'Второй Филиал (MD-2)' : 'Первый филиал (MD)'),
    cashboxes,
  };
}

export async function fetchDoctorScope(
  origin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<DoctorScopePayload> {
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/live/doctor-scope',
    signal,
    fetchFn,
  });
  if (!Array.isArray(data.doctors)) {
    throw new ChampionshipApiError('Ответ с матрицей доступа врачей не прошёл проверку контракта.');
  }
  const doctors: DoctorScopeEntry[] = data.doctors.map((item, idx) => {
    if (!isObject(item)) {
      throw new ChampionshipApiError('Некорректная карточка доступа врача.');
    }
    if ('fullname' in item || 'photo' in item) {
      throw new ChampionshipApiError('Ответ матрицы доступа содержит необезличенные поля.');
    }
    const allowedBranchIds = Array.isArray(item.allowedBranchIds)
      ? item.allowedBranchIds.filter(isPosInt)
      : [];
    const branchNames = Array.isArray(item.branchNames)
      ? item.branchNames.filter((n): n is string => typeof n === 'string')
      : [];
    return {
      id: String(item.id ?? `doc-${idx + 1}`),
      label: str(item.label, `Специалист #${idx + 1}`),
      roleKey: str(item.roleKey, allowedBranchIds.length > 1 ? 'doctor-all' : 'doctor-md-only'),
      allowedBranchIds,
      branchNames,
    };
  });
  return {
    ok: true,
    source: str(data.source, 'mydoc-live-api'),
    cached: Boolean(data.cached),
    doctors,
  };
}

export async function fetchSyncState(
  origin: string,
  role: SyncRole,
  branchId: number,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<SyncStatePayload> {
  if (!isPosInt(branchId)) {
    throw new ChampionshipApiError('Некорректный идентификатор филиала.');
  }
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: `/v1/sync/state?branch_id=${branchId}`,
    method: 'GET',
    role,
    allowStatuses: [200],
    signal,
    fetchFn,
  });
  if (!Array.isArray(data.visits)) {
    throw new ChampionshipApiError('Ответ сервера синхронизации не содержит список визитов.');
  }
  return {
    ok: true,
    mode: str(data.mode, 'server-sync'),
    mydocWriteEnabled: Boolean(data.mydocWriteEnabled),
    role: VALID_ROLES.includes(data.role as SyncRole) ? (data.role as SyncRole) : role,
    branchId: isPosInt(data.branchId) ? data.branchId : branchId,
    branchName: str(data.branchName, branchId === 19 ? 'Второй Филиал (MD-2)' : 'Первый филиал (MD)'),
    balanceKzt: num(data.balanceKzt, 0) ?? 0,
    bonusPoints: num(data.bonusPoints, 0) ?? 0,
    updatedAt: str(data.updatedAt),
    visits: data.visits.map(parseSyncVisit),
  };
}

export async function createSyncVisit(
  origin: string,
  role: SyncRole,
  payload: CreateSyncVisitPayload,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; visit: SyncVisit }> {
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/sync/visits',
    method: 'POST',
    role,
    body: payload as unknown as Record<string, unknown>,
    allowStatuses: [200, 201],
    signal,
    fetchFn,
  });
  return { ok: true, visit: parseSyncVisit(data.visit) };
}

export async function saveSyncProtocol(
  origin: string,
  role: SyncRole,
  visitId: string,
  payload: SaveSyncProtocolPayload,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; visit: SyncVisit }> {
  if (!visitId.trim()) {
    throw new ChampionshipApiError('Не указан идентификатор визита.');
  }
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: `/v1/sync/visits/${encodeURIComponent(visitId)}/protocol`,
    method: 'PUT',
    role,
    body: payload as unknown as Record<string, unknown>,
    allowStatuses: [200],
    signal,
    fetchFn,
  });
  return { ok: true, visit: parseSyncVisit(data.visit) };
}

export async function runRbacAudit403(
  origin: string,
  options?: { role?: SyncRole; branchId?: number },
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<RbacAuditResult> {
  const role = options?.role ?? 'doctor-md-only';
  const branchId = options?.branchId ?? 19;
  if (!isPosInt(branchId)) {
    throw new ChampionshipApiError('Некорректный branch_id для проверки прав.');
  }
  const { status, data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: `/v1/sync/audit-access?role=${encodeURIComponent(role)}&branch_id=${branchId}`,
    method: 'GET',
    role,
    allowStatuses: [200, 403],
    signal,
    fetchFn,
  });
  const allowedBranchIds = Array.isArray(data.allowedBranchIds)
    ? data.allowedBranchIds.filter(isPosInt)
    : [];
  return {
    status,
    body: {
      ok: Boolean(data.ok),
      error: typeof data.error === 'string' ? data.error : null,
      role: typeof data.role === 'string' ? data.role : role,
      requestedBranchId: isPosInt(data.requestedBranchId) ? data.requestedBranchId : branchId,
      allowedBranchIds,
      proof: typeof data.proof === 'string'
        ? data.proof
        : typeof data.message === 'string'
          ? data.message
          : null,
      raw: data,
    },
  };
}

export async function runAiTriage(
  origin: string,
  query: string,
  services?: AiTriageServiceInput[],
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<AiTriageResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    throw new ChampionshipApiError('Опишите симптом или выберите быстрый чип.');
  }
  const body: Record<string, unknown> = { query: cleanQuery };
  if (services && services.length > 0) body.services = services;
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/ai/triage',
    method: 'POST',
    body,
    allowStatuses: [200],
    signal,
    fetchFn,
  });
  const rawRecs = Array.isArray(data.recommendations) ? data.recommendations : [];
  const recommendations: AiTriageRecommendation[] = rawRecs
    .filter(isObject)
    .map(rec => ({
      branchId: isPosInt(rec.branchId) ? rec.branchId : 2,
      branchName: str(rec.branchName, rec.branchId === 19 ? 'Второй Филиал (MD-2)' : 'Первый филиал (MD)'),
      serviceId: isPosInt(rec.serviceId) ? rec.serviceId : isPosInt(rec.id) ? rec.id : 0,
      name: str(rec.name, 'Консультация специалиста'),
      cost: num(rec.cost ?? rec.priceKzt),
      durationMin: num(rec.durationMin),
      rationale: str(rec.rationale || rec.reason, 'Подходит по описанию симптомов из живого прайса клиники.'),
      score: num(rec.score),
    }))
    .filter(r => r.serviceId > 0);
  const urgency = data.urgency === 'urgent' || data.urgency === 'soon' ? data.urgency : 'routine';
  return {
    ok: true,
    engine: str(data.engine, 'omn10pus-clinical-ai-v1'),
    disclaimer: str(
      data.disclaimer,
      'Рекомендация носит информационный характер и не заменяет очную консультацию врача.',
    ),
    urgency,
    summary: str(data.summary),
    recommendations,
    anonymization: parseAnonymization(data.anonymization),
  };
}

export async function runAiExplainProtocol(
  origin: string,
  payload: AiExplainProtocolPayload,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<AiExplainProtocolResult> {
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/ai/explain-protocol',
    method: 'POST',
    body: payload as unknown as Record<string, unknown>,
    allowStatuses: [200],
    signal,
    fetchFn,
  });
  const rawChecklist = Array.isArray(data.checklist)
    ? data.checklist
    : Array.isArray(data.actionItems)
      ? data.actionItems
      : [];
  const checklist: AiChecklistItem[] = rawChecklist
    .filter(isObject)
    .map((item, idx) => ({
      id: str(item.id, `chk-${idx + 1}`),
      text: str(item.text || item.label),
      tag: str(item.tag, 'Шаг'),
    }))
    .filter(item => item.text.trim().length > 0);
  const redFlags = Array.isArray(data.redFlags)
    ? data.redFlags.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : [];
  return {
    ok: true,
    engine: str(data.engine, 'omn10pus-clinical-ai-v1'),
    plainSummary: str(data.plainSummary || data.summary || data.explanation),
    checklist,
    redFlags,
    disclaimer: str(
      data.disclaimer,
      'Объяснение сгенерировано для удобства пациента, не является диагнозом и не заменяет врача.',
    ),
    anonymization: parseAnonymization(data.anonymization ?? data.piiShield) ?? {
      applied: true,
      strippedCount: 0,
      badges: ['0 ФИО', '0 ИИН/БИН', '0 телефонов'],
    },
  };
}

export async function runAiStructureNote(
  origin: string,
  payload: AiStructureNotePayload,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<AiStructureNoteResult> {
  if (!payload.rawNote.trim()) {
    throw new ChampionshipApiError('Введите клиническую заметку для структурирования.');
  }
  const { data } = await requestGatewayJson({
    baseOrigin: origin,
    pathWithQuery: '/v1/ai/structure-note',
    method: 'POST',
    body: payload as unknown as Record<string, unknown>,
    allowStatuses: [200],
    signal,
    fetchFn,
  });
  const rawSections = Array.isArray(data.sections) ? data.sections : [];
  const sections: SyncProtocolSection[] = rawSections
    .filter(isObject)
    .map(sec => ({
      title: str(sec.title, 'Раздел'),
      value: str(sec.value),
    }))
    .filter(sec => sec.title.trim().length > 0);
  return {
    ok: true,
    engine: str(data.engine, 'omn10pus-clinical-ai-v1'),
    summary: str(data.summary, payload.rawNote.trim()),
    nextStep: str(data.nextStep),
    sections,
    icd10: parseIcd10(data.icd10),
    // Defense-in-depth: AI output is strictly a draft requiring explicit doctor confirmation.
    targetStatus: 0,
    requiresDoctorApproval: true,
    disclaimer: str(
      data.disclaimer,
      'AI-структурирование и код МКБ-10 формируются как черновик (status=0) и требуют проверки врача.',
    ),
    anonymization: parseAnonymization(data.anonymization),
  };
}

export function formatCashboxKind(kind: CashboxKind): string {
  switch (kind) {
    case 'kaspi': return 'Kaspi';
    case 'bonus': return 'Бонусы';
    case 'cash': return 'Наличные';
    case 'card': return 'Безналичный';
    default: return 'Касса';
  }
}

export function formatSyncRoleLabel(role: SyncRole): string {
  switch (role) {
    case 'patient': return 'Пациент';
    case 'doctor-all': return 'Врач · MD+MD-2';
    case 'doctor-md-only': return 'Врач · только MD';
  }
}

export function formatIcd10(icd10: Icd10Suggestion | null | undefined): string {
  if (!icd10 || !icd10.code) return '';
  return icd10.label ? `${icd10.code} · ${icd10.label}` : icd10.code;
}

export function formatChecklistTag(tag: string | null | undefined): string {
  switch (tag) {
    case 'visit': return 'Визит / анализы';
    case 'medication': return 'Лекарства / режим';
    case 'monitoring': return 'Наблюдение';
    case 'warning': return 'Внимание';
    default: return tag?.trim() || 'Шаг';
  }
}

export function formatUtc5Clock(value: string | null | undefined): string {
  if (!value) return '';
  if (/^\d{2}:\d{2}$/.test(value.trim())) return `${value.trim()} UTC+5`;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const shifted = new Date(ms + 5 * 3_600_000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC+5`;
}
