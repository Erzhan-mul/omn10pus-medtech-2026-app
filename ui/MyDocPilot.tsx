import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, View,
} from 'react-native';
import { Text, TextInput } from './typography';
import {
  fetchLiveAvailability, fetchLiveBranches, fetchLiveServices, fetchLiveStaff,
  formatDurationMinutes, formatRuDate, formatTenge, suggestAlternativeDates, trustedPilotOrigin,
  type LiveAvailabilityPayload, type LiveBranch, type LiveService, type LiveStaffMember,
} from './mydoc-live-client';
import {
  fetchDoctorScope, fetchGatewayHealth, fetchLiveCashboxes, fetchLiveProtocols,
  formatCashboxKind, formatChecklistTag, formatUtc5Clock, runAiExplainProtocol, runAiTriage, runRbacAudit403,
  type AiExplainProtocolResult, type AiTriageResult, type CashboxKind, type DoctorScopeEntry,
  type GatewayHealthPayload, type LiveCashbox, type LiveClinicalProtocol, type RbacAuditResult,
} from './mydoc-championship-client';

declare const process: { env: { EXPO_PUBLIC_MYDOC_PILOT_ORIGIN?: string } };

// Build configuration only. Neither the demo URL editor nor an invitation link can
// change the destination of live catalog requests or operator codes.
const origin = trustedPilotOrigin(process.env.EXPO_PUBLIC_MYDOC_PILOT_ORIGIN);
export const pilotEnabled = !!origin;

type TabMode = 'catalog' | 'protocols' | 'diagnostics' | 'operator';
type Slot = { branch: string; service: string; date: string; start: string; end: string };
type Pilot = { mode: 'fixture' | 'mydoc-test' | 'mydoc-readback'; status: 'ready' | 'confirmed' | 'blocked' | 'uncertain'; slot: Slot };
const fields = ['branch', 'service', 'date', 'start', 'end'] as const;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const operatorCode = /^[A-Za-z0-9_-]{24,128}$/;

const TRIAGE_CHIPS = [
  'УЗИ почек / поясница',
  'Сердце / давление',
  'Скрининг беременности',
  'Сосуды шеи / голова',
] as const;

// Only the non-sensitive, one-attempt latch outlives the screen. The server
// independently enforces the same limit across devices and restarts.
let writeLocked = false;

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}
function label(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length <= 100 &&
    /\p{L}/u.test(value) && !/[\p{C}<>@\u2028\u2029]|\d{5}/u.test(value);
}
function parsePilot(value: unknown): Pilot | null {
  if (!exact(value, ['mode', 'status', 'slot'])) return null;
  const { mode, status, slot } = value;
  if ((mode !== 'fixture' && mode !== 'mydoc-test' && mode !== 'mydoc-readback') ||
      (status !== 'ready' && status !== 'confirmed' && status !== 'blocked' && status !== 'uncertain') ||
      !exact(slot, fields) || (mode === 'mydoc-readback' && status === 'ready')) return null;
  const { branch, service, date, start, end } = slot;
  if (!label(branch) || !label(service) ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
      typeof start !== 'string' || !clock.test(start) ||
      typeof end !== 'string' || (!clock.test(end) && end !== '24:00') || end <= start) return null;
  return { mode, status, slot: { branch, service, date, start, end } };
}

async function exchange(code: string, signal: AbortSignal, offered: Pilot | null) {
  if (!origin) return null;
  const url = origin + (offered ? '/v1/pilot/confirm' : '/v1/pilot');
  const response = await fetch(url, {
    method: offered ? 'POST' : 'GET', signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + code },
  });
  if (response.redirected || (response.url && response.url !== url) ||
      ![200, 409, 503].includes(response.status) ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      Number(response.headers.get('content-length')) > 8192) return null;
  const body = await response.text();
  const result = body.length <= 8192 ? parsePilot(JSON.parse(body)) : null;
  if (!result || result.slot.branch.includes(code) || result.slot.service.includes(code) ||
      (response.status !== 200 && (result.status === 'ready' || result.status === 'confirmed'))) return null;
  if (offered && (result.status === 'ready' || result.mode !== offered.mode ||
      fields.some(key => result.slot[key] !== offered.slot[key]))) return null;
  return result;
}

function describe(pilot: Pilot) {
  if (pilot.mode === 'mydoc-readback') return pilot.status === 'confirmed'
    ? 'Ранее созданный учебный визит найден в журнале MyDoc. Новая запись не отправлялась.'
    : 'Подтвердить существующий визит не удалось. Новая запись не отправлялась.';
  switch (pilot.status) {
    case 'ready': return 'Сверьте филиал, услугу и время. Отправить запрос можно только один раз.';
    case 'blocked': return 'Запись недоступна. Уточните статус у оператора стенда.';
    case 'uncertain': return 'Результат неизвестен. Не повторяйте отправку. Попросите оператора проверить журнал.';
    case 'confirmed': return pilot.mode === 'fixture'
      ? 'Симуляция завершена. Записи в MyDoc нет.'
      : 'Тестовая запись подтверждена в журнале MyDoc.';
  }
}

function cashboxKindStyle(kind: CashboxKind) {
  switch (kind) {
    case 'kaspi': return { box: s.cbKaspi, text: s.cbKaspiText };
    case 'bonus': return { box: s.cbBonus, text: s.cbBonusText };
    case 'cash': return { box: s.cbCash, text: s.cbCashText };
    case 'card': return { box: s.cbCard, text: s.cbCardText };
    default: return { box: s.cbOther, text: s.cbOtherText };
  }
}

export default function MyDocPilot({ onClose }: { onClose: () => void }) {
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const slotsYRef = useRef<number>(0);
  const [tab, setTab] = useState<TabMode>('catalog');

  // --- Live Read Catalog state ---
  const liveAbort = useRef<AbortController | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [updatedAtUtc5, setUpdatedAtUtc5] = useState<string | null>(null);
  const [cachedHit, setCachedHit] = useState(false);

  const [branches, setBranches] = useState<LiveBranch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const [categoriesMap, setCategoriesMap] = useState<Record<number, string>>({});
  const [services, setServices] = useState<LiveService[]>([]);
  const [selectedService, setSelectedService] = useState<LiveService | null>(null);
  const [staffList, setStaffList] = useState<LiveStaffMember[]>([]);
  const [selectedStaff, setSelectedStaff] = useState<LiveStaffMember | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | undefined>(undefined);
  const [availability, setAvailability] = useState<LiveAvailabilityPayload | null>(null);
  const retryAction = useRef<(() => void) | null>(null);

  // --- Live Branch Cashboxes (§ 11.3 branch isolation) ---
  const cashboxAbort = useRef<AbortController | null>(null);
  const [cashboxes, setCashboxes] = useState<LiveCashbox[]>([]);
  const [cashboxesLoading, setCashboxesLoading] = useState(false);
  const [cashboxesError, setCashboxesError] = useState<string | null>(null);
  const [cashboxesBranchName, setCashboxesBranchName] = useState<string>('');

  // --- AI Smart Triage state ---
  const triageAbort = useRef<AbortController | null>(null);
  const [triageQuery, setTriageQuery] = useState('');
  const [triageLoading, setTriageLoading] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [triageResult, setTriageResult] = useState<AiTriageResult | null>(null);

  // --- Live Clinical Protocols (/v1/live/protocols) + AI Explain ---
  const protocolsAbort = useRef<AbortController | null>(null);
  const [protocols, setProtocols] = useState<LiveClinicalProtocol[]>([]);
  const [protocolsLoading, setProtocolsLoading] = useState(false);
  const [protocolsLoaded, setProtocolsLoaded] = useState(false);
  const [protocolsError, setProtocolsError] = useState<string | null>(null);
  const [protocolsMeta, setProtocolsMeta] = useState<{ updatedAt: string; cached: boolean } | null>(null);
  const [expandedProtoId, setExpandedProtoId] = useState<string | null>(null);
  const [aiExplains, setAiExplains] = useState<Record<string, AiExplainProtocolResult>>({});
  const [aiExplainBusyId, setAiExplainBusyId] = useState<string | null>(null);
  const [aiExplainErrors, setAiExplainErrors] = useState<Record<string, string>>({});
  const [checkedActions, setCheckedActions] = useState<Record<string, boolean>>({});

  // --- Jury API Diagnostics (/health, /v1/live/doctor-scope, /v1/sync/audit-access) ---
  const diagAbort = useRef<AbortController | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagLoaded, setDiagLoaded] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [health, setHealth] = useState<GatewayHealthPayload | null>(null);
  const [doctorScope, setDoctorScope] = useState<DoctorScopeEntry[]>([]);
  const [rbacBusy, setRbacBusy] = useState(false);
  const [rbacError, setRbacError] = useState<string | null>(null);
  const [rbacResult, setRbacResult] = useState<RbacAuditResult | null>(null);

  // --- Operator Readback / Controlled 1-Shot Write state ---
  const code = useRef('');
  const current = useRef<AbortController | null>(null);
  const [valid, setValid] = useState(false);
  const [pilot, setPilot] = useState<Pilot | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const writing = busy && !!pilot;

  const beginLiveRequest = useCallback(() => {
    liveAbort.current?.abort();
    const controller = new AbortController();
    liveAbort.current = controller;
    setLiveLoading(true);
    setLiveError(null);
    return controller;
  }, []);

  const loadCashboxes = useCallback(async (branchId: number) => {
    if (!origin) return;
    cashboxAbort.current?.abort();
    const controller = new AbortController();
    cashboxAbort.current = controller;
    setCashboxesLoading(true);
    setCashboxesError(null);
    setCashboxes([]);
    try {
      const res = await fetchLiveCashboxes(origin, branchId, controller.signal);
      if (cashboxAbort.current !== controller) return;
      setCashboxes(res.cashboxes);
      setCashboxesBranchName(res.branchName);
      setCashboxesLoading(false);
    } catch (err) {
      if (cashboxAbort.current !== controller || controller.signal.aborted) return;
      setCashboxesLoading(false);
      setCashboxesError(err instanceof Error ? err.message : 'Не удалось загрузить кассы филиала.');
    }
  }, []);

  const loadAvailability = useCallback(async (
    branchId: number,
    service: LiveService,
    staffMember: LiveStaffMember,
    dateOverride?: string,
  ) => {
    if (!origin) return;
    retryAction.current = () => { void loadAvailability(branchId, service, staffMember, dateOverride); };
    const controller = beginLiveRequest();
    const durationSec = staffMember.duration ?? service.duration;
    try {
      const res = await fetchLiveAvailability(
        origin,
        { branchId, serviceId: service.id, staffId: staffMember.id, date: dateOverride, durationSeconds: durationSec },
        controller.signal,
      );
      if (liveAbort.current !== controller) return;
      setAvailability(res);
      setSelectedDate(res.date ?? dateOverride);
      setUpdatedAtUtc5(res.updatedAtUtc5);
      setCachedHit(res.cached);
      setLiveLoading(false);
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setAvailability(null);
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Не удалось загрузить окна расписания MyDoc.');
    }
  }, [beginLiveRequest]);

  const loadStaffAndSlots = useCallback(async (branchId: number, service: LiveService, scrollToSlots = false) => {
    if (!origin) return;
    retryAction.current = () => { void loadStaffAndSlots(branchId, service, scrollToSlots); };
    const controller = beginLiveRequest();
    setSelectedService(service);
    setStaffList([]);
    setSelectedStaff(null);
    setAvailability(null);
    setSelectedDate(undefined);
    try {
      const staffRes = await fetchLiveStaff(origin, branchId, service.id, controller.signal);
      if (liveAbort.current !== controller) return;
      setStaffList(staffRes.staff);
      setUpdatedAtUtc5(staffRes.updatedAtUtc5);
      setCachedHit(staffRes.cached);
      const firstStaff = staffRes.staff[0] ?? null;
      setSelectedStaff(firstStaff);
      if (!firstStaff) {
        setLiveLoading(false);
        return;
      }
      const durationSec = firstStaff.duration ?? service.duration;
      const availRes = await fetchLiveAvailability(
        origin,
        { branchId, serviceId: service.id, staffId: firstStaff.id, date: service.first_date, durationSeconds: durationSec },
        controller.signal,
      );
      if (liveAbort.current !== controller) return;
      setAvailability(availRes);
      setSelectedDate(availRes.date ?? service.first_date);
      setUpdatedAtUtc5(availRes.updatedAtUtc5);
      setCachedHit(availRes.cached);
      setLiveLoading(false);
      if (scrollToSlots && slotsYRef.current > 0) {
        setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, slotsYRef.current - 12), animated: true }), 80);
      }
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Не удалось загрузить специалистов MyDoc.');
    }
  }, [beginLiveRequest]);

  const loadBranchCatalog = useCallback(async (
    branchId: number,
    existingBranches?: LiveBranch[],
    preferredServiceId?: number,
    scrollToSlots = false,
  ) => {
    if (!origin) return;
    retryAction.current = () => { void loadBranchCatalog(branchId, existingBranches, preferredServiceId, scrollToSlots); };
    const controller = beginLiveRequest();
    setSelectedBranchId(branchId);
    setServices([]);
    setSelectedService(null);
    setStaffList([]);
    setSelectedStaff(null);
    setAvailability(null);
    setSelectedDate(undefined);
    void loadCashboxes(branchId);
    try {
      const svcRes = await fetchLiveServices(origin, branchId, controller.signal);
      if (liveAbort.current !== controller) return;
      const catNames: Record<number, string> = {};
      for (const c of svcRes.categories) catNames[c.id] = c.name;
      setCategoriesMap(catNames);
      setServices(svcRes.services);
      setUpdatedAtUtc5(svcRes.updatedAtUtc5);
      setCachedHit(svcRes.cached);
      const targetSvc = (preferredServiceId !== undefined
        ? svcRes.services.find(item => item.id === preferredServiceId)
        : null) ?? svcRes.services[0] ?? null;
      setSelectedService(targetSvc);
      if (!targetSvc) {
        setLiveLoading(false);
        return;
      }
      const staffRes = await fetchLiveStaff(origin, branchId, targetSvc.id, controller.signal);
      if (liveAbort.current !== controller) return;
      setStaffList(staffRes.staff);
      const firstStaff = staffRes.staff[0] ?? null;
      setSelectedStaff(firstStaff);
      if (!firstStaff) {
        setLiveLoading(false);
        return;
      }
      const durationSec = firstStaff.duration ?? targetSvc.duration;
      const availRes = await fetchLiveAvailability(
        origin,
        { branchId, serviceId: targetSvc.id, staffId: firstStaff.id, date: targetSvc.first_date, durationSeconds: durationSec },
        controller.signal,
      );
      if (liveAbort.current !== controller) return;
      setAvailability(availRes);
      setSelectedDate(availRes.date ?? targetSvc.first_date);
      setUpdatedAtUtc5(availRes.updatedAtUtc5);
      setCachedHit(availRes.cached);
      setLiveLoading(false);
      if (scrollToSlots && slotsYRef.current > 0) {
        setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, slotsYRef.current - 12), animated: true }), 80);
      }
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Не удалось загрузить онлайн-услуги филиала.');
    }
  }, [beginLiveRequest, loadCashboxes]);

  const loadInitialCatalog = useCallback(async () => {
    if (!origin) return;
    retryAction.current = () => { void loadInitialCatalog(); };
    const controller = beginLiveRequest();
    try {
      const branchRes = await fetchLiveBranches(origin, controller.signal);
      if (liveAbort.current !== controller) return;
      setBranches(branchRes.branches);
      setUpdatedAtUtc5(branchRes.updatedAtUtc5);
      setCachedHit(branchRes.cached);
      const firstBranch = branchRes.branches[0];
      if (!firstBranch) {
        setLiveLoading(false);
        return;
      }
      await loadBranchCatalog(firstBranch.id, branchRes.branches);
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Нет связи с HTTPS-шлюзом живого MyDoc API.');
    }
  }, [beginLiveRequest, loadBranchCatalog]);

  const submitTriage = useCallback(async (overrideQuery?: string) => {
    if (!origin) return;
    const text = (overrideQuery ?? triageQuery).trim();
    if (!text) {
      setTriageError('Введите симптом или нажмите на один из быстрых вариантов.');
      return;
    }
    Keyboard.dismiss();
    triageAbort.current?.abort();
    const controller = new AbortController();
    triageAbort.current = controller;
    setTriageLoading(true);
    setTriageError(null);
    try {
      const res = await runAiTriage(origin, text, undefined, controller.signal);
      if (triageAbort.current !== controller) return;
      setTriageResult(res);
      setTriageLoading(false);
    } catch (err) {
      if (triageAbort.current !== controller || controller.signal.aborted) return;
      setTriageLoading(false);
      setTriageError(err instanceof Error ? err.message : 'Не удалось выполнить AI-подбор услуги.');
    }
  }, [triageQuery]);

  const openRecommendedService = useCallback((branchId: number, serviceId: number) => {
    if (selectedBranchId === branchId) {
      const found = services.find(item => item.id === serviceId);
      if (found) {
        void loadStaffAndSlots(branchId, found, true);
        return;
      }
    }
    void loadBranchCatalog(branchId, branches, serviceId, true);
  }, [branches, loadBranchCatalog, loadStaffAndSlots, selectedBranchId, services]);

  const loadProtocols = useCallback(async () => {
    if (!origin) return;
    protocolsAbort.current?.abort();
    const controller = new AbortController();
    protocolsAbort.current = controller;
    setProtocolsLoading(true);
    setProtocolsError(null);
    try {
      const res = await fetchLiveProtocols(origin, controller.signal);
      if (protocolsAbort.current !== controller) return;
      setProtocols(res.protocols);
      setProtocolsMeta({ updatedAt: res.updatedAt, cached: res.cached });
      setProtocolsLoaded(true);
      setProtocolsLoading(false);
      if (res.protocols[0] && !expandedProtoId) {
        setExpandedProtoId(res.protocols[0].id);
      }
    } catch (err) {
      if (protocolsAbort.current !== controller || controller.signal.aborted) return;
      setProtocolsLoading(false);
      setProtocolsError(err instanceof Error ? err.message : 'Не удалось загрузить живые протоколы MyDoc.');
    }
  }, [expandedProtoId]);

  const explainProtocol = useCallback(async (proto: LiveClinicalProtocol) => {
    if (!origin) return;
    setAiExplainBusyId(proto.id);
    setAiExplainErrors(prev => {
      const next = { ...prev };
      delete next[proto.id];
      return next;
    });
    try {
      const res = await runAiExplainProtocol(origin, {
        title: proto.title,
        sections: proto.sections.map(sec => ({
          title: sec.title,
          fields: sec.fields,
        })),
      });
      setAiExplains(prev => ({ ...prev, [proto.id]: res }));
    } catch (err) {
      setAiExplainErrors(prev => ({
        ...prev,
        [proto.id]: err instanceof Error ? err.message : 'Не удалось получить AI-объяснение протокола.',
      }));
    } finally {
      setAiExplainBusyId(curr => (curr === proto.id ? null : curr));
    }
  }, []);

  const loadDiagnostics = useCallback(async () => {
    if (!origin) return;
    diagAbort.current?.abort();
    const controller = new AbortController();
    diagAbort.current = controller;
    setDiagLoading(true);
    setDiagError(null);
    try {
      const [h, scope] = await Promise.all([
        fetchGatewayHealth(origin, controller.signal),
        fetchDoctorScope(origin, controller.signal),
      ]);
      if (diagAbort.current !== controller) return;
      setHealth(h);
      setDoctorScope(scope.doctors);
      setDiagLoaded(true);
      setDiagLoading(false);
    } catch (err) {
      if (diagAbort.current !== controller || controller.signal.aborted) return;
      setDiagLoading(false);
      setDiagError(err instanceof Error ? err.message : 'Не удалось загрузить диагностику шлюза MyDoc.');
    }
  }, []);

  const triggerRbac403Test = useCallback(async () => {
    if (!origin) return;
    setRbacBusy(true);
    setRbacError(null);
    try {
      const res = await runRbacAudit403(origin);
      setRbacResult(res);
    } catch (err) {
      setRbacError(err instanceof Error ? err.message : 'Не удалось выполнить live-тест RBAC 403.');
    } finally {
      setRbacBusy(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialCatalog();
    return () => {
      code.current = '';
      current.current?.abort();
      current.current = null;
      liveAbort.current?.abort();
      liveAbort.current = null;
      cashboxAbort.current?.abort();
      cashboxAbort.current = null;
      triageAbort.current?.abort();
      triageAbort.current = null;
      protocolsAbort.current?.abort();
      protocolsAbort.current = null;
      diagAbort.current?.abort();
      diagAbort.current = null;
    };
  }, [loadInitialCatalog]);

  useEffect(() => {
    if (tab === 'protocols' && !protocolsLoaded && !protocolsLoading) {
      void loadProtocols();
    } else if (tab === 'diagnostics' && !diagLoaded && !diagLoading) {
      void loadDiagnostics();
    }
  }, [tab, protocolsLoaded, protocolsLoading, loadProtocols, diagLoaded, diagLoading, loadDiagnostics]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!writing) onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose, writing]);

  async function runOperator(offered: Pilot | null) {
    if (current.current || !operatorCode.test(code.current)) return;
    if (offered) {
      if (writeLocked || offered.status !== 'ready') return;
      writeLocked = true; // Lock before the first await, including a double tap.
    }
    Keyboard.dismiss();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setFailed(false);
    const timer = setTimeout(() => controller.abort(), offered ? 65_000 : 15_000);
    const result = await exchange(code.current, controller.signal, offered).catch(() => null);
    clearTimeout(timer);
    if (current.current !== controller) return;
    current.current = null;
    setBusy(false);
    setValid(false);
    if (!result || controller.signal.aborted) {
      code.current = '';
      if (offered) setPilot({ ...offered, status: 'uncertain' });
      else setFailed(true);
      return;
    }
    if (result.status === 'confirmed' || result.status === 'uncertain') writeLocked = true;
    if (result.status !== 'ready' || writeLocked) code.current = '';
    setPilot(writeLocked && result.status === 'ready' ? { ...result, status: 'uncertain' } : result);
  }

  const fixture = pilot?.mode === 'fixture';
  const slot = pilot?.slot;
  const warning = failed || pilot?.status === 'blocked' || pilot?.status === 'uncertain';
  const operatorStatus = busy ? (writing ? 'Ждём результат. Не закрывайте экран.' : 'Проверяем окно…')
    : failed ? 'Не удалось проверить окно. Проверьте подключение и введите код заново.'
    : pilot ? describe(pilot) : 'Проверка окна не создаёт запись.';

  const liveBadgeText = liveError
    ? 'Живой MyDoc API · ошибка соединения (без мок-заглушек)'
    : updatedAtUtc5
      ? `Живой MyDoc API · UTC+5 · обновлено ${updatedAtUtc5}${cachedHit ? ' · кэш 60 с' : ''}`
      : 'Живой MyDoc API · UTC+5 · подключение…';

  const heroTitle = tab === 'catalog'
    ? 'Живой каталог MyDoc'
    : tab === 'protocols'
      ? 'Медкарта MyDoc'
      : tab === 'diagnostics'
        ? 'Диагностика API'
        : pilot?.mode === 'mydoc-readback' ? 'Сверка визита' : 'Контроль записи';

  const heroBadge = tab === 'catalog'
    ? liveBadgeText
    : tab === 'protocols'
      ? protocolsError
        ? 'Живой MyDoc API · ошибка загрузки протоколов'
        : `Живой MyDoc API · /patientseeing · только status=1${protocolsMeta?.cached ? ' · кэш' : ''}`
      : tab === 'diagnostics'
        ? diagError
          ? 'Диагностика шлюза · ошибка соединения'
          : 'Живой MyDoc API · проверка безопасности для жюри'
        : !pilot ? 'Доступ по коду оператора'
        : fixture ? 'Симуляция · без обращения в MyDoc'
        : pilot.mode === 'mydoc-readback' ? 'MyDoc · только чтение журнала' : 'MyDoc · защищённый тестовый контур';

  const suggestedDates = availability
    ? suggestAlternativeDates(selectedDate ?? availability.date, availability.availableDates)
    : [];

  const mdAllDoctors = doctorScope.filter(d => d.roleKey === 'doctor-all' || d.allowedBranchIds.length > 1);
  const mdOnlyDoctors = doctorScope.filter(d => d.roleKey !== 'doctor-all' && d.allowedBranchIds.length <= 1);

  return (
    <ScrollView ref={scrollRef} contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <View style={s.content}>
        <Pressable testID="pilot-back" accessibilityRole="button" disabled={writing}
          onPress={onClose} style={({ pressed }) => [s.back, (pressed || writing) && s.dim]}>
          <Text style={s.link}>‹  К выбору роли</Text>
        </Pressable>

        <View style={s.hero}>
          <Text style={s.kicker}>OMN10PUS  /  ЖИВОЙ MYDOC API v1.1.0 + AI</Text>
          <Text accessibilityRole="header" style={s.title}>{heroTitle}</Text>
          <Text
            testID="pilot-source-badge"
            style={[
              s.badge,
              ((tab === 'catalog' && liveError) || (tab === 'protocols' && protocolsError) || (tab === 'diagnostics' && diagError))
                ? s.badgeError
                : null,
            ]}
          >
            {heroBadge}
          </Text>
          <View style={s.tabsGrid}>
            <Pressable
              testID="tab-live-catalog"
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === 'catalog' }}
              disabled={writing}
              onPress={() => setTab('catalog')}
              style={({ pressed }) => [s.tabBtn, tab === 'catalog' && s.tabActive, pressed && s.dim]}
            >
              <Text style={[s.tabText, tab === 'catalog' && s.tabTextActive]}>Каталог + AI</Text>
            </Pressable>
            <Pressable
              testID="tab-live-protocols"
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === 'protocols' }}
              disabled={writing}
              onPress={() => setTab('protocols')}
              style={({ pressed }) => [s.tabBtn, tab === 'protocols' && s.tabActive, pressed && s.dim]}
            >
              <Text style={[s.tabText, tab === 'protocols' && s.tabTextActive]}>Медкарта</Text>
            </Pressable>
            <Pressable
              testID="tab-live-diagnostics"
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === 'diagnostics' }}
              disabled={writing}
              onPress={() => setTab('diagnostics')}
              style={({ pressed }) => [s.tabBtn, tab === 'diagnostics' && s.tabActive, pressed && s.dim]}
            >
              <Text style={[s.tabText, tab === 'diagnostics' && s.tabTextActive]}>Диагностика</Text>
            </Pressable>
            <Pressable
              testID="tab-operator-pilot"
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === 'operator' }}
              disabled={writing}
              onPress={() => setTab('operator')}
              style={({ pressed }) => [s.tabBtn, tab === 'operator' && s.tabActive, pressed && s.dim]}
            >
              <Text style={[s.tabText, tab === 'operator' && s.tabTextActive]}>Сверка / Запись</Text>
            </Pressable>
          </View>
        </View>

        {tab === 'catalog' && (
          <>
            {/* --- AI Smart Triage Card --- */}
            <View style={s.aiCard} testID="ai-triage-card">
              <View style={s.aiHeaderRow}>
                <Text style={s.aiKicker}>AI-ПОДБОР ВРАЧА ПО СИМПТОМАМ</Text>
                <Text style={s.aiSourcePill}>Живой прайс MyDoc</Text>
              </View>
              <Text style={s.sectionTitle}>Опишите симптом — подберём живую услугу</Text>
              <TextInput
                testID="ai-triage-input"
                accessibilityLabel="Опишите симптомы"
                value={triageQuery}
                onChangeText={text => { setTriageQuery(text); setTriageError(null); }}
                placeholder="Например: тянет поясницу, проверить почки"
                placeholderTextColor="#668087"
                returnKeyType="search"
                onSubmitEditing={() => void submitTriage()}
                style={s.aiInput}
              />
              <View style={s.chipsRow}>
                {TRIAGE_CHIPS.map(chip => (
                  <Pressable
                    key={chip}
                    testID={`ai-chip-${chip}`}
                    accessibilityRole="button"
                    disabled={triageLoading}
                    onPress={() => {
                      setTriageQuery(chip);
                      void submitTriage(chip);
                    }}
                    style={({ pressed }) => [s.aiQuickChip, pressed && s.dim]}
                  >
                    <Text style={s.aiQuickChipText}>{chip}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable
                testID="ai-triage-submit"
                accessibilityRole="button"
                disabled={triageLoading}
                onPress={() => void submitTriage()}
                style={({ pressed }) => [s.aiSubmitBtn, triageLoading && s.inactive, pressed && s.dim]}
              >
                {triageLoading ? (
                  <View style={s.inlineRow}>
                    <ActivityIndicator color="#FFFFFF" size="small" />
                    <Text style={s.buttonText}>Подбираем по живому каталогу…</Text>
                  </View>
                ) : (
                  <Text style={s.buttonText}>Подобрать услугу</Text>
                )}
              </Pressable>

              {triageError ? (
                <View accessibilityRole="alert" style={s.inlineErrorBox}>
                  <Text style={s.inlineErrorText}>{triageError}</Text>
                  <Pressable accessibilityRole="button" onPress={() => void submitTriage()} style={s.inlineRetryBtn}>
                    <Text style={s.inlineRetryText}>Повторить</Text>
                  </Pressable>
                </View>
              ) : null}

              {triageResult && (
                <View style={s.aiResultBox} testID="ai-triage-result">
                  <View
                    style={[
                      s.urgencyBadge,
                      triageResult.urgency === 'urgent'
                        ? s.urgencyUrgent
                        : triageResult.urgency === 'soon'
                          ? s.urgencySoon
                          : s.urgencyRoutine,
                    ]}
                  >
                    <Text
                      style={[
                        s.urgencyText,
                        triageResult.urgency === 'urgent'
                          ? s.urgencyUrgentText
                          : triageResult.urgency === 'soon'
                            ? s.urgencySoonText
                            : s.urgencyRoutineText,
                      ]}
                    >
                      {triageResult.urgency === 'urgent'
                        ? 'СРОЧНО · ПРИ ОСТРОМ СОСТОЯНИИ ЗВОНИТЕ 103'
                        : triageResult.urgency === 'soon'
                          ? 'Рекомендуется приём в ближайшие дни'
                          : 'Плановая консультация / диагностика'}
                    </Text>
                  </View>
                  {!!triageResult.summary && <Text style={s.caption}>{triageResult.summary}</Text>}
                  {triageResult.recommendations.length > 0 ? (
                    <View style={s.listStack}>
                      {triageResult.recommendations.map(rec => (
                        <View key={`${rec.branchId}-${rec.serviceId}`} style={s.aiRecRow}>
                          <View style={s.aiRecTop}>
                            <Text style={s.aiBranchTag}>{rec.branchName}</Text>
                            <View style={s.metaRow}>
                              <Text style={s.pricePill}>{formatTenge(rec.cost)}</Text>
                              {rec.durationMin !== null && (
                                <Text style={s.durationPill}>{rec.durationMin} мин</Text>
                              )}
                            </View>
                          </View>
                          <Text style={s.itemName}>{rec.name}</Text>
                          <Text style={s.caption}>{rec.rationale}</Text>
                          <Pressable
                            testID={`ai-triage-open-${rec.branchId}-${rec.serviceId}`}
                            accessibilityRole="button"
                            disabled={liveLoading}
                            onPress={() => openRecommendedService(rec.branchId, rec.serviceId)}
                            style={({ pressed }) => [s.openSlotsBtn, pressed && s.dim]}
                          >
                            <Text style={s.openSlotsBtnText}>Открыть окна ›</Text>
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text style={s.caption}>Подходящие услуги в текущем списке не найдены — уточните запрос.</Text>
                  )}
                  <Text style={s.disclaimerText}>{triageResult.disclaimer}</Text>
                </View>
              )}
            </View>

            {liveError ? (
              <View testID="live-error-card" accessibilityRole="alert" style={s.errorCard}>
                <Text style={s.errorTitle}>Не удалось получить данные живого MyDoc API</Text>
                <Text style={s.errorBody}>{liveError}</Text>
                <Text style={s.errorHonesty}>
                  Учебные данные и мок-ответы в этом режиме НЕ подставляются. Проверьте сеть и повторите запрос.
                </Text>
                <Pressable
                  testID="live-retry"
                  accessibilityRole="button"
                  onPress={() => { if (retryAction.current) retryAction.current(); else void loadInitialCatalog(); }}
                  style={({ pressed }) => [s.retryButton, pressed && s.dim]}
                >
                  <Text style={s.buttonText}>Повторить</Text>
                </Pressable>
              </View>
            ) : null}

            {branches.length > 0 && (
              <View style={s.card}>
                <Text style={s.sectionTitle}>1. Тестовый филиал</Text>
                <Text style={s.caption}>Токен подписчика хранится на сервере. Очередь: не чаще 1 запроса / 2 с.</Text>
                <View style={s.chipsRow}>
                  {branches.map(branch => {
                    const active = branch.id === selectedBranchId;
                    return (
                      <Pressable
                        key={branch.id}
                        testID={`live-branch-${branch.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        disabled={liveLoading}
                        onPress={() => { if (!active) void loadBranchCatalog(branch.id, branches); }}
                        style={({ pressed }) => [s.chip, active && s.chipActive, pressed && s.dim]}
                      >
                        <Text style={[s.chipTitle, active && s.chipTitleActive]}>{branch.alias}</Text>
                        <Text style={[s.chipSub, active && s.chipSubActive]}>{branch.short_name}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                {/* --- Live Branch Cashboxes (§ 11.3) --- */}
                {selectedBranchId !== null && (
                  <View style={s.cashboxStrip} testID={`live-cashboxes-${selectedBranchId}`}>
                    <View style={s.aiHeaderRow}>
                      <Text style={s.cashboxTitle}>Кассы филиала · живой MyDoc</Text>
                      <Text style={s.cashboxTag}>§ 11.3 изоляция</Text>
                    </View>
                    {cashboxesLoading ? (
                      <View style={s.inlineRow}>
                        <ActivityIndicator size="small" color="#087D73" />
                        <Text style={s.caption}>Загружаем кассы филиала…</Text>
                      </View>
                    ) : cashboxesError ? (
                      <View style={s.inlineErrorBox}>
                        <Text style={s.inlineErrorText}>{cashboxesError}</Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void loadCashboxes(selectedBranchId)}
                          style={s.inlineRetryBtn}
                        >
                          <Text style={s.inlineRetryText}>Повторить</Text>
                        </Pressable>
                      </View>
                    ) : cashboxes.length > 0 ? (
                      <>
                        <View style={s.chipsRow}>
                          {cashboxes.map(cb => {
                            const paletteCb = cashboxKindStyle(cb.kind);
                            return (
                              <View key={cb.id} style={[s.cashboxPill, paletteCb.box]}>
                                <Text style={[s.cashboxPillName, paletteCb.text]}>{cb.name}</Text>
                                <Text style={[s.cashboxPillKind, paletteCb.text]}>· {formatCashboxKind(cb.kind)}</Text>
                              </View>
                            );
                          })}
                        </View>
                        <Text style={s.cashboxFoot}>
                          {cashboxesBranchName || `Филиал #${selectedBranchId}`}: активных касс — {cashboxes.length} (без БИН и реквизитов).
                        </Text>
                      </>
                    ) : (
                      <Text style={s.caption}>Для выбранного филиала кассы не возвращены.</Text>
                    )}
                  </View>
                )}
              </View>
            )}

            {services.length > 0 && selectedBranchId !== null && (
              <View style={s.card}>
                <Text style={s.sectionTitle}>2. Онлайн-услуги ({services.length})</Text>
                <Text style={s.caption}>Цены в тенге и длительность приёма из метода bookingservices</Text>
                <View style={s.listStack}>
                  {services.map(svc => {
                    const active = selectedService?.id === svc.id;
                    const catName = categoriesMap[svc.cat_id];
                    return (
                      <Pressable
                        key={svc.id}
                        testID={`live-service-${svc.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        disabled={liveLoading}
                        onPress={() => { if (!active) void loadStaffAndSlots(selectedBranchId, svc); }}
                        style={({ pressed }) => [s.itemRow, active && s.itemRowActive, pressed && s.dim]}
                      >
                        <View style={s.itemMain}>
                          {catName ? <Text style={s.itemCategory}>{catName}</Text> : null}
                          <Text style={[s.itemName, active && s.itemNameActive]}>{svc.name}</Text>
                        </View>
                        <View style={s.metaRow}>
                          <Text style={s.pricePill}>{formatTenge(svc.cost, svc.minCost, svc.maxCost)}</Text>
                          <Text style={s.durationPill}>{formatDurationMinutes(svc.duration)}</Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {staffList.length > 0 && selectedBranchId !== null && selectedService !== null && (
              <View style={s.card}>
                <Text style={s.sectionTitle}>3. Специалисты ({staffList.length})</Text>
                <Text style={s.caption}>ФИО реальных врачей обезличены на сервере шлюза</Text>
                <View style={s.listStack}>
                  {staffList.map(member => {
                    const active = selectedStaff?.id === member.id;
                    return (
                      <Pressable
                        key={member.id}
                        testID={`live-staff-${member.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        disabled={liveLoading}
                        onPress={() => {
                          if (!active) {
                            setSelectedStaff(member);
                            void loadAvailability(selectedBranchId, selectedService, member, selectedDate);
                          }
                        }}
                        style={({ pressed }) => [s.itemRow, active && s.itemRowActive, pressed && s.dim]}
                      >
                        <Text style={[s.itemName, active && s.itemNameActive]}>{member.displayName}</Text>
                        <Text style={s.caption}>{member.position}</Text>
                        <View style={s.metaRow}>
                          <Text style={s.durationPill}>
                            {formatDurationMinutes(member.duration ?? selectedService.duration)}
                          </Text>
                          {member.cost !== null ? <Text style={s.pricePill}>{formatTenge(member.cost)}</Text> : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {availability && selectedBranchId !== null && selectedService !== null && selectedStaff !== null && (
              <View
                style={s.card}
                onLayout={e => { slotsYRef.current = e.nativeEvent.layout.y; }}
              >
                <Text style={s.sectionTitle}>4. Свободные окна · UTC+5</Text>
                <Text style={s.caption}>
                  Выбрана дата: {formatRuDate(selectedDate ?? availability.date)} · требуемая длительность{' '}
                  {formatDurationMinutes(availability.requiredDurationSeconds ?? selectedService.duration)}
                </Text>

                {availability.availableDates.length > 0 && (
                  <View style={s.datesSection}>
                    <Text style={s.datesHeading}>Даты с расписанием (availableDates):</Text>
                    <View style={s.chipsRow}>
                      {availability.availableDates.map(d => {
                        const active = d === (selectedDate ?? availability.date);
                        const highlightHint = availability.fittingSlots.length === 0 && !active;
                        return (
                          <Pressable
                            key={d}
                            testID={`live-date-${d}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            disabled={liveLoading}
                            onPress={() => {
                              setSelectedDate(d);
                              void loadAvailability(selectedBranchId, selectedService, selectedStaff, d);
                            }}
                            style={({ pressed }) => [
                              s.dateChip,
                              active && s.chipActive,
                              highlightHint && s.dateChipSuggested,
                              pressed && s.dim,
                            ]}
                          >
                            <Text style={[
                              s.dateChipText,
                              active && s.chipTitleActive,
                              highlightHint && s.dateChipSuggestedText,
                            ]}>
                              {formatRuDate(d)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}

                {availability.fittingSlots.length > 0 ? (
                  <View style={s.slotsGrid}>
                    {availability.fittingSlots.map(win => (
                      <View key={`${win.from}-${win.to}`} style={s.slotBadge}>
                        <Text style={s.slotTime}>{win.from_time} – {win.to_time}</Text>
                        <Text style={s.slotSub}>
                          окно {formatDurationMinutes(win.to - win.from)} · UTC+5
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : (
                  <View testID="live-empty-slots" style={s.emptySlotsBox}>
                    <Text style={s.emptySlotsTitle}>
                      На {formatRuDate(selectedDate ?? availability.date)} подходящих слотов: 0
                    </Text>
                    <Text style={s.emptySlotsText}>
                      {suggestedDates.length > 0
                        ? 'Нажмите на подсвеченную доступную дату выше, чтобы открыть свободные окна.'
                        : 'Для выбранного специалиста и длительности услуги свободных интервалов сейчас нет.'}
                    </Text>
                  </View>
                )}
              </View>
            )}

            {liveLoading && (
              <View style={s.loadingBar}>
                <ActivityIndicator color="#087D73" />
                <Text style={s.loadingText}>Запрос к шлюзу MyDoc API (очередь 1 req / 2 с)…</Text>
              </View>
            )}
          </>
        )}

        {tab === 'protocols' && (
          <>
            <View style={s.card}>
              <View style={s.aiHeaderRow}>
                <Text style={s.sectionTitle}>Медкарта MyDoc (status=1)</Text>
                <Pressable
                  testID="live-protocols-refresh"
                  accessibilityRole="button"
                  disabled={protocolsLoading}
                  onPress={() => void loadProtocols()}
                  style={({ pressed }) => [s.smallActionBtn, pressed && s.dim]}
                >
                  <Text style={s.smallActionText}>{protocolsLoading ? 'Загрузка…' : 'Обновить'}</Text>
                </Pressable>
              </View>
              <Text style={s.caption}>
                Живые протоколы из метода GET /patientseeing, разобранные UTF-8 PHP serialize() парсером.
                Черновики (status=0), ИИН/БИН, ФИО и телефоны удаляются на сервере.
              </Text>
              {protocolsMeta && (
                <Text style={s.metaNote}>
                  Найдено опубликованных протоколов: {protocols.length}
                  {protocolsMeta.updatedAt ? ` · обновлено ${formatUtc5Clock(protocolsMeta.updatedAt)}` : ''}
                  {protocolsMeta.cached ? ' · кэш 120 с' : ''}
                </Text>
              )}
            </View>

            {protocolsError ? (
              <View testID="live-protocols-error" accessibilityRole="alert" style={s.errorCard}>
                <Text style={s.errorTitle}>Не удалось загрузить живые протоколы MyDoc</Text>
                <Text style={s.errorBody}>{protocolsError}</Text>
                <Text style={s.errorHonesty}>
                  Мок-протоколы в этом разделе НЕ подставляются. Проверьте подключение и повторите запрос.
                </Text>
                <Pressable accessibilityRole="button" onPress={() => void loadProtocols()} style={s.retryButton}>
                  <Text style={s.buttonText}>Повторить</Text>
                </Pressable>
              </View>
            ) : null}

            {protocolsLoading && protocols.length === 0 && (
              <View style={s.loadingBar}>
                <ActivityIndicator color="#087D73" />
                <Text style={s.loadingText}>Читаем и обезличиваем живые протоколы MyDoc…</Text>
              </View>
            )}

            {!protocolsLoading && !protocolsError && protocolsLoaded && protocols.length === 0 && (
              <View style={s.card}>
                <Text style={s.caption}>Опубликованных протоколов (status=1) сейчас нет.</Text>
              </View>
            )}

            {protocols.map(proto => {
              const isOpen = expandedProtoId === proto.id;
              const aiRes = aiExplains[proto.id];
              const aiBusy = aiExplainBusyId === proto.id;
              const aiErr = aiExplainErrors[proto.id];
              return (
                <View key={proto.id} testID={`live-protocol-${proto.id}`} style={s.card}>
                  <View style={s.metaRow}>
                    <Text style={s.statusPublishedPill}>status=1 · Опубликован</Text>
                    {proto.piiScrubbed && <Text style={s.shieldMiniPill}>ПДн очищено</Text>}
                    {!!proto.category && <Text style={s.durationPill}>{proto.category}</Text>}
                  </View>
                  <Text style={s.itemName}>{proto.title}</Text>
                  <Text style={s.caption}>{proto.branchLabel} · {proto.dateLabel} · разделов: {proto.sections.length}</Text>

                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setExpandedProtoId(isOpen ? null : proto.id)}
                    style={({ pressed }) => [s.toggleSectionsBtn, pressed && s.dim]}
                  >
                    <Text style={s.toggleSectionsText}>
                      {isOpen ? 'Скрыть разделы протокола ▲' : `Показать разделы (${proto.sections.length}) ▼`}
                    </Text>
                  </Pressable>

                  {isOpen && (
                    <View style={s.sectionsStack}>
                      {proto.sections.map((sec, idx) => (
                        <View key={`${proto.id}-sec-${idx}`} style={s.sectionBlock}>
                          <Text style={s.sectionBlockTitle}>{sec.title}</Text>
                          {sec.fields.length === 0 ? (
                            <Text style={s.emptySectionHint}>Заголовок раздела (a:0:{'{}'} — без вложенных полей)</Text>
                          ) : (
                            sec.fields.map((field, fIdx) => (
                              <View key={`${proto.id}-sec-${idx}-f-${fIdx}`} style={s.fieldRow}>
                                <Text style={s.fieldLabel}>{field.label}</Text>
                                {!!field.value && <Text style={s.fieldValue}>{field.value}</Text>}
                              </View>
                            ))
                          )}
                        </View>
                      ))}
                    </View>
                  )}

                  <Pressable
                    testID={`live-protocol-ai-${proto.id}`}
                    accessibilityRole="button"
                    disabled={aiBusy}
                    onPress={() => void explainProtocol(proto)}
                    style={({ pressed }) => [s.aiExplainBtn, aiBusy && s.inactive, pressed && s.dim]}
                  >
                    {aiBusy ? (
                      <View style={s.inlineRow}>
                        <ActivityIndicator color="#FFFFFF" size="small" />
                        <Text style={s.buttonText}>AI переводит на понятный язык…</Text>
                      </View>
                    ) : (
                      <Text style={s.buttonText}>
                        {aiRes ? 'Обновить AI-объяснение' : 'AI: объяснить простым языком'}
                      </Text>
                    )}
                  </Pressable>

                  {aiErr ? (
                    <View style={s.inlineErrorBox}>
                      <Text style={s.inlineErrorText}>{aiErr}</Text>
                      <Pressable accessibilityRole="button" onPress={() => void explainProtocol(proto)} style={s.inlineRetryBtn}>
                        <Text style={s.inlineRetryText}>Повторить</Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {aiRes && (
                    <View style={s.aiExplainBox} testID={`live-protocol-ai-result-${proto.id}`}>
                      <View style={s.piiShieldBox}>
                        <Text style={s.piiShieldTitle}>Щит обезличивания ПДн активен</Text>
                        <View style={s.chipsRow}>
                          {aiRes.anonymization.badges.map(b => (
                            <Text key={b} style={s.piiBadgePill}>{b}</Text>
                          ))}
                        </View>
                      </View>
                      <Text style={s.aiExplainSummary}>{aiRes.plainSummary}</Text>
                      {aiRes.checklist.length > 0 && (
                        <View style={s.checklistWrap}>
                          <Text style={s.checklistHeading}>Понятный план действий (отмечайте выполнение):</Text>
                          {aiRes.checklist.map(item => {
                            const key = `${proto.id}:${item.id}`;
                            const done = !!checkedActions[key];
                            return (
                              <Pressable
                                key={key}
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: done }}
                                onPress={() => setCheckedActions(prev => ({ ...prev, [key]: !prev[key] }))}
                                style={[s.checkRow, done && s.checkRowDone]}
                              >
                                <View style={[s.checkbox, done && s.checkboxDone]}>
                                  {done && <Text style={s.checkboxTick}>✓</Text>}
                                </View>
                                <View style={s.flex}>
                                  <Text style={[s.checkText, done && s.checkTextDone]}>{item.text}</Text>
                                  {!!item.tag && <Text style={s.checkTag}>{formatChecklistTag(item.tag)}</Text>}
                                </View>
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                      {aiRes.redFlags.length > 0 && (
                        <View style={s.redFlagsBox}>
                          <Text style={s.redFlagsTitle}>Когда срочно обратиться к врачу:</Text>
                          {aiRes.redFlags.map((flag, i) => (
                            <Text key={i} style={s.redFlagItem}>• {flag}</Text>
                          ))}
                        </View>
                      )}
                      <Text style={s.disclaimerText}>{aiRes.disclaimer}</Text>
                    </View>
                  )}
                </View>
              );
            })}
          </>
        )}

        {tab === 'diagnostics' && (
          <>
            <View style={s.card} testID="jury-diagnostics-card">
              <View style={s.aiHeaderRow}>
                <Text style={s.sectionTitle}>Диагностика API (для жюри)</Text>
                <Pressable
                  testID="jury-diag-refresh"
                  accessibilityRole="button"
                  disabled={diagLoading}
                  onPress={() => void loadDiagnostics()}
                  style={({ pressed }) => [s.smallActionBtn, pressed && s.dim]}
                >
                  <Text style={s.smallActionText}>{diagLoading ? 'Проверка…' : 'Обновить'}</Text>
                </Pressable>
              </View>
              <Text style={s.caption}>
                Проверка в реальном времени: единый BFF-шлюз, защита токена на сервере, FIFO-лимитер и изоляция прав врачей.
              </Text>

              {diagError ? (
                <View style={s.errorCard}>
                  <Text style={s.errorTitle}>Ошибка диагностики шлюза</Text>
                  <Text style={s.errorBody}>{diagError}</Text>
                  <Pressable accessibilityRole="button" onPress={() => void loadDiagnostics()} style={s.retryButton}>
                    <Text style={s.buttonText}>Повторить</Text>
                  </Pressable>
                </View>
              ) : null}

              {diagLoading && !health && (
                <View style={s.loadingBar}>
                  <ActivityIndicator color="#087D73" />
                  <Text style={s.loadingText}>Запрашиваем /health и /v1/live/doctor-scope…</Text>
                </View>
              )}

              {health && (
                <View style={s.diagGrid}>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Запись в MyDoc</Text>
                    <Text style={[s.diagVal, !health.writeEnabled && s.diagValSafe]}>
                      {health.writeEnabled ? 'writeEnabled=true' : 'writeEnabled=false'}
                    </Text>
                  </View>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Лимитер FIFO</Text>
                    <Text style={s.diagVal}>1 req / {Math.round(health.minRequestIntervalMs / 1000)} с</Text>
                  </View>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Кэш-слой</Text>
                    <Text style={s.diagVal}>{health.cacheTtlSeconds} с TTL</Text>
                  </View>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Филиалы allowlist</Text>
                    <Text style={s.diagVal}>[{health.allowedBranchIds.join(', ')}]</Text>
                  </View>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Снимок каталога</Text>
                    <Text style={s.diagVal}>
                      {branches.length} фил. · {cashboxes.length} касс · {protocols.length || '—'} прот.
                    </Text>
                  </View>
                  <View style={s.diagMetric}>
                    <Text style={s.diagLabel}>Часовой пояс</Text>
                    <Text style={s.diagVal}>{health.timezone} ({health.utcOffset})</Text>
                  </View>
                </View>
              )}
            </View>

            {/* --- Anonymized Doctor Scope Matrix --- */}
            <View style={s.card} testID="jury-doctor-scope-card">
              <Text style={s.sectionTitle}>Обезличенный доступ врачей (doctor-scope)</Text>
              <Text style={s.caption}>
                Вычисляется из живого bookingstaff по филиалам MD (2) и MD-2 (19). Поля fullname и photo удаляются на сервере.
              </Text>
              <View style={s.metaRow}>
                <Text style={s.statusPublishedPill}>Врач MD+MD-2: {mdAllDoctors.length}</Text>
                <Text style={s.scopeWarnPill}>Врач только MD: {mdOnlyDoctors.length}</Text>
              </View>
              {doctorScope.length > 0 ? (
                <View style={s.listStack}>
                  {doctorScope.map(doc => {
                    const isMulti = doc.roleKey === 'doctor-all' || doc.allowedBranchIds.length > 1;
                    return (
                      <View key={doc.id} style={s.scopeRow}>
                        <View style={s.aiHeaderRow}>
                          <Text style={s.itemName}>{doc.label}</Text>
                          <Text style={isMulti ? s.statusPublishedPill : s.scopeWarnPill}>
                            {isMulti ? 'MD + MD-2' : 'Только MD'}
                          </Text>
                        </View>
                        <Text style={s.caption}>
                          Роль: {doc.roleKey} · филиалы: {doc.branchNames.join(', ') || doc.allowedBranchIds.join(', ')}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : !diagLoading ? (
                <Text style={s.caption}>Нажмите «Обновить», чтобы загрузить обезличенную матрицу врачей.</Text>
              ) : null}
            </View>

            {/* --- Live 1-Tap HTTP 403 RBAC Audit Proof --- */}
            <View style={s.card} testID="jury-rbac-card">
              <Text style={s.sectionTitle}>Живой тест RBAC-изоляции филиалов</Text>
              <Text style={s.caption}>
                Отправляет реальный запрос GET /v1/sync/audit-access от роли «Врач только MD» (doctor-md-only)
                к чужому филиалу MD-2 (branch_id=19).
              </Text>
              <Pressable
                testID="jury-rbac-403-test"
                accessibilityRole="button"
                disabled={rbacBusy}
                onPress={() => void triggerRbac403Test()}
                style={({ pressed }) => [s.rbacTestBtn, rbacBusy && s.inactive, pressed && s.dim]}
              >
                {rbacBusy ? (
                  <View style={s.inlineRow}>
                    <ActivityIndicator color="#FFFFFF" size="small" />
                    <Text style={s.buttonText}>Проверяем права на сервере…</Text>
                  </View>
                ) : (
                  <Text style={s.buttonText}>Тест прав: Врач MD → филиал MD-2</Text>
                )}
              </Pressable>

              {rbacError ? (
                <View style={s.inlineErrorBox}>
                  <Text style={s.inlineErrorText}>{rbacError}</Text>
                  <Pressable accessibilityRole="button" onPress={() => void triggerRbac403Test()} style={s.inlineRetryBtn}>
                    <Text style={s.inlineRetryText}>Повторить</Text>
                  </Pressable>
                </View>
              ) : null}

              {rbacResult && (
                <View
                  testID="jury-rbac-result"
                  style={[s.rbacResultBox, rbacResult.status === 403 ? s.rbacResult403 : s.rbacResultOther]}
                >
                  <View style={s.metaRow}>
                    <Text style={s.http403Badge}>HTTP {rbacResult.status}</Text>
                    {!!rbacResult.body.error && (
                      <Text style={s.http403Code}>{rbacResult.body.error}</Text>
                    )}
                  </View>
                  {!!rbacResult.body.proof && (
                    <Text style={s.rbacProofText}>{rbacResult.body.proof}</Text>
                  )}
                  <Text style={s.rbacMono}>
                    {JSON.stringify({
                      status: rbacResult.status,
                      error: rbacResult.body.error,
                      role: rbacResult.body.role,
                      requestedBranchId: rbacResult.body.requestedBranchId,
                      allowedBranchIds: rbacResult.body.allowedBranchIds,
                    }, null, 2)}
                  </Text>
                </View>
              )}
            </View>
          </>
        )}

        {tab === 'operator' && (
          <View style={s.card}>
            {slot ? (
              <>
                <Text style={s.caption}>Время клиники · UTC+5</Text>
                <Text style={s.time}>{slot.start} – {slot.end}</Text>
                <Text style={s.value}>{slot.date.split('-').reverse().join('.')}</Text>
                <View style={s.rule} />
                <Text style={s.caption}>Филиал</Text>
                <Text style={s.value}>{slot.branch}</Text>
                <Text style={[s.caption, s.service]}>Услуга</Text>
                <Text style={s.value}>{slot.service}</Text>
              </>
            ) : !busy && (
              <>
                <Text style={s.value}>Код оператора (сверка или 1 тест-запись)</Text>
                <Text style={s.caption}>
                  Введите отдельный Bearer-код (24–128 символов). Токен подписчика MyDoc никогда не вводится на телефоне.
                </Text>
                <TextInput testID="pilot-code" accessibilityLabel="Код оператора" style={s.input}
                  secureTextEntry autoComplete="off" importantForAutofill="no" textContentType="none"
                  autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={129} returnKeyType="go"
                  onChangeText={text => { code.current = text; setValid(operatorCode.test(text)); setFailed(false); }}
                  onSubmitEditing={() => void runOperator(null)} />
              </>
            )}
            <Text testID="pilot-status" accessibilityRole={warning ? 'alert' : 'text'} accessibilityLiveRegion="polite"
              style={[s.status, warning && s.warning]}>{operatorStatus}</Text>
            {!busy && (!pilot || pilot.status === 'ready') && (
              <Pressable testID={pilot ? 'pilot-book' : 'pilot-load'} accessibilityRole="button"
                disabled={!pilot && !valid} onPress={() => void runOperator(pilot)}
                style={({ pressed }) => [s.button, !pilot && !valid && s.inactive, pressed && s.dim]}>
                <Text style={s.buttonText}>{!pilot ? 'Проверить окно / сверку' :
                  fixture ? 'Подтвердить симуляцию' : 'Подтвердить 1 контрольную запись'}</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scroll: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 34 },
  content: { width: '100%', maxWidth: 540, alignSelf: 'center', gap: 12 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  link: { color: '#07665F', fontWeight: '700', fontSize: 16 },
  hero: { backgroundColor: '#0D353B', padding: 20, gap: 10, borderRadius: 22 },
  kicker: { fontSize: 12, lineHeight: 17, letterSpacing: 0.8, fontWeight: '600', color: '#B0DCD6' },
  title: { fontSize: 26, color: '#FFFFFF', fontWeight: '700', letterSpacing: -0.6 },
  badge: { alignSelf: 'flex-start', borderRadius: 10, overflow: 'hidden', fontSize: 13, lineHeight: 19,
    fontWeight: '600', color: '#FFE3AC', backgroundColor: '#254C52', paddingVertical: 6, paddingHorizontal: 10 },
  badgeError: { color: '#FFD9DF', backgroundColor: '#692330' },
  tabsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  tabBtn: { flexGrow: 1, flexBasis: '46%', minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#1B4950', paddingHorizontal: 10, paddingVertical: 8 },
  tabActive: { backgroundColor: '#E6F7F2' },
  tabText: { color: '#C8E6E2', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  tabTextActive: { color: '#09383E', fontWeight: '700' },

  card: { backgroundColor: '#FFFFFF', padding: 18, borderRadius: 20, borderWidth: 1, borderColor: '#DCE9E8', gap: 8 },
  aiCard: { backgroundColor: '#F3FBFA', padding: 18, borderRadius: 20, borderWidth: 1.5, borderColor: '#9CD8CE', gap: 10 },
  aiHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  aiKicker: { fontSize: 11, fontWeight: '700', letterSpacing: 0.7, color: '#07665F' },
  aiSourcePill: { fontSize: 12, fontWeight: '600', color: '#07574F', backgroundColor: '#D6F2EC',
    paddingHorizontal: 9, paddingVertical: 3, borderRadius: 8, overflow: 'hidden' },
  aiInput: { minHeight: 48, backgroundColor: '#FFFFFF', color: '#102B35', borderRadius: 12, borderWidth: 1,
    borderColor: '#9AC5C0', paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  aiQuickChip: { minHeight: 38, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 11,
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#B3DBD4', justifyContent: 'center' },
  aiQuickChipText: { fontSize: 13, fontWeight: '600', color: '#0B4E47' },
  aiSubmitBtn: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13,
    backgroundColor: '#087D73', paddingHorizontal: 14, paddingVertical: 10 },
  aiResultBox: { backgroundColor: '#FFFFFF', borderRadius: 15, padding: 13, borderWidth: 1, borderColor: '#CBE6E1', gap: 8 },
  urgencyBadge: { alignSelf: 'flex-start', borderRadius: 9, paddingHorizontal: 10, paddingVertical: 5 },
  urgencyUrgent: { backgroundColor: '#FFE4E6', borderWidth: 1, borderColor: '#FDA4AF' },
  urgencySoon: { backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FCD34D' },
  urgencyRoutine: { backgroundColor: '#E6F7F2', borderWidth: 1, borderColor: '#A7E3CE' },
  urgencyText: { fontSize: 12, fontWeight: '700' },
  urgencyUrgentText: { color: '#9F1239' },
  urgencySoonText: { color: '#92400E' },
  urgencyRoutineText: { color: '#065F46' },
  aiRecRow: { padding: 12, borderRadius: 13, backgroundColor: '#F7FCFB', borderWidth: 1, borderColor: '#D3EAE5', gap: 6 },
  aiRecTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  aiBranchTag: { fontSize: 12, fontWeight: '700', color: '#1755B5', backgroundColor: '#E8F2FF',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, overflow: 'hidden' },
  openSlotsBtn: { marginTop: 2, alignSelf: 'flex-start', minHeight: 40, paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 10, backgroundColor: '#087D73', justifyContent: 'center' },
  openSlotsBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  disclaimerText: { fontSize: 12, lineHeight: 17, color: '#587279' },

  cashboxStrip: { marginTop: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#E2EFEF', gap: 8 },
  cashboxTitle: { fontSize: 14, fontWeight: '700', color: '#102B35' },
  cashboxTag: { fontSize: 11, fontWeight: '700', color: '#1755B5', backgroundColor: '#E8F2FF',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, overflow: 'hidden' },
  cashboxPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6,
    borderRadius: 10, borderWidth: 1 },
  cashboxPillName: { fontSize: 13, fontWeight: '700' },
  cashboxPillKind: { fontSize: 12, fontWeight: '500' },
  cashboxFoot: { fontSize: 12, color: '#4B676E' },
  cbKaspi: { backgroundColor: '#FFF0F5', borderColor: '#FBCFE8' },
  cbKaspiText: { color: '#9D174D' },
  cbBonus: { backgroundColor: '#FFF7E0', borderColor: '#FDE68A' },
  cbBonusText: { color: '#92400E' },
  cbCash: { backgroundColor: '#E6F7F2', borderColor: '#A7E3CE' },
  cbCashText: { color: '#065F46' },
  cbCard: { backgroundColor: '#E8F2FF', borderColor: '#BFDBFE' },
  cbCardText: { color: '#1E40AF' },
  cbOther: { backgroundColor: '#F1F5F9', borderColor: '#CBD5E1' },
  cbOtherText: { color: '#334155' },

  sectionTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', color: '#0F2A34' },
  caption: { fontSize: 14, lineHeight: 20, color: '#48636B' },
  metaNote: { fontSize: 13, fontWeight: '600', color: '#0B534B' },
  value: { fontSize: 17, lineHeight: 24, fontWeight: '600', color: '#102B35' },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  chip: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, borderWidth: 1,
    borderColor: '#C5DCDA', backgroundColor: '#F6FAFA', justifyContent: 'center' },
  chipActive: { backgroundColor: '#087D73', borderColor: '#087D73' },
  chipTitle: { fontSize: 15, fontWeight: '700', color: '#102B35' },
  chipTitleActive: { color: '#FFFFFF' },
  chipSub: { fontSize: 12, color: '#48636B', marginTop: 1 },
  chipSubActive: { color: '#D7F5F0' },
  listStack: { gap: 8, marginTop: 4 },
  itemRow: { padding: 13, borderRadius: 14, borderWidth: 1, borderColor: '#DCE9E8', backgroundColor: '#F9FCFC', gap: 6 },
  itemRowActive: { borderColor: '#087D73', backgroundColor: '#EAF8F5' },
  itemMain: { gap: 2 },
  itemCategory: { fontSize: 12, fontWeight: '600', color: '#087D73' },
  itemName: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: '#102B35' },
  itemNameActive: { color: '#064E47', fontWeight: '700' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  pricePill: { fontSize: 14, fontWeight: '700', color: '#0B534B', backgroundColor: '#DDF3EE',
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  durationPill: { fontSize: 13, fontWeight: '600', color: '#33525B', backgroundColor: '#EBF2F4',
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  datesSection: { marginTop: 4, gap: 6 },
  datesHeading: { fontSize: 13, fontWeight: '600', color: '#2F4D56' },
  dateChip: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1,
    borderColor: '#C5DCDA', backgroundColor: '#F6FAFA', justifyContent: 'center' },
  dateChipSuggested: { borderColor: '#D97706', backgroundColor: '#FEF3C7', borderWidth: 2 },
  dateChipText: { fontSize: 14, fontWeight: '600', color: '#102B35' },
  dateChipSuggestedText: { color: '#92400E', fontWeight: '700' },
  slotsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  slotBadge: { paddingHorizontal: 13, paddingVertical: 10, borderRadius: 13, backgroundColor: '#E6F7F2',
    borderWidth: 1, borderColor: '#B5E4D8', minWidth: 136 },
  slotTime: { fontSize: 17, fontWeight: '700', color: '#064E47', fontVariant: ['tabular-nums'] },
  slotSub: { fontSize: 12, color: '#2E625C', marginTop: 2 },
  emptySlotsBox: { marginTop: 6, padding: 14, borderRadius: 14, backgroundColor: '#FFF8EB',
    borderWidth: 1, borderColor: '#F5D08A', gap: 4 },
  emptySlotsTitle: { fontSize: 15, fontWeight: '700', color: '#78440B' },
  emptySlotsText: { fontSize: 14, lineHeight: 20, color: '#854D0E' },

  statusPublishedPill: { fontSize: 12, fontWeight: '700', color: '#065F46', backgroundColor: '#DCFCE7',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  shieldMiniPill: { fontSize: 12, fontWeight: '700', color: '#1E40AF', backgroundColor: '#DBEAFE',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  scopeWarnPill: { fontSize: 12, fontWeight: '700', color: '#92400E', backgroundColor: '#FEF3C7',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  smallActionBtn: { minHeight: 38, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10,
    backgroundColor: '#EAF6F4', borderWidth: 1, borderColor: '#B5DDD6', justifyContent: 'center' },
  smallActionText: { fontSize: 13, fontWeight: '700', color: '#07665F' },
  toggleSectionsBtn: { minHeight: 40, justifyContent: 'center', paddingVertical: 4 },
  toggleSectionsText: { fontSize: 14, fontWeight: '700', color: '#087D73' },
  sectionsStack: { gap: 8, marginTop: 2 },
  sectionBlock: { padding: 12, borderRadius: 13, backgroundColor: '#F7FAFA', borderWidth: 1, borderColor: '#DCE9E8', gap: 5 },
  sectionBlockTitle: { fontSize: 14, fontWeight: '700', color: '#0D353B' },
  emptySectionHint: { fontSize: 12, fontStyle: 'italic', color: '#5D747B' },
  fieldRow: { gap: 1, paddingTop: 3, borderTopWidth: 1, borderTopColor: '#EAF2F2' },
  fieldLabel: { fontSize: 12, fontWeight: '600', color: '#4B676E' },
  fieldValue: { fontSize: 14, lineHeight: 20, color: '#102B35' },
  aiExplainBtn: { marginTop: 4, minHeight: 46, borderRadius: 12, backgroundColor: '#1755B5',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  aiExplainBox: { marginTop: 4, padding: 14, borderRadius: 15, backgroundColor: '#F3F8FF',
    borderWidth: 1, borderColor: '#BFDBFE', gap: 10 },
  piiShieldBox: { padding: 10, borderRadius: 11, backgroundColor: '#E0F2FE', borderWidth: 1, borderColor: '#93C5FD', gap: 4 },
  piiShieldTitle: { fontSize: 12, fontWeight: '700', color: '#0C4A6E' },
  piiBadgePill: { fontSize: 11, fontWeight: '700', color: '#0369A1', backgroundColor: '#FFFFFF',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, overflow: 'hidden' },
  aiExplainSummary: { fontSize: 15, lineHeight: 22, color: '#0F2A34', fontWeight: '500' },
  checklistWrap: { gap: 6 },
  checklistHeading: { fontSize: 13, fontWeight: '700', color: '#1E3A8A' },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 10, borderRadius: 11,
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DBEAFE' },
  checkRowDone: { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  checkbox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: '#1755B5',
    alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkboxDone: { backgroundColor: '#107553', borderColor: '#107553' },
  checkboxTick: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  checkText: { fontSize: 14, lineHeight: 20, color: '#102B35', fontWeight: '500' },
  checkTextDone: { color: '#4B676E', textDecorationLine: 'line-through' },
  checkTag: { fontSize: 11, fontWeight: '600', color: '#1755B5', marginTop: 2 },
  redFlagsBox: { padding: 11, borderRadius: 11, backgroundColor: '#FFF1F2', borderWidth: 1, borderColor: '#FECDD3', gap: 4 },
  redFlagsTitle: { fontSize: 13, fontWeight: '700', color: '#9F1239' },
  redFlagItem: { fontSize: 13, lineHeight: 19, color: '#881337' },

  diagGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  diagMetric: { flexGrow: 1, flexBasis: '45%', padding: 11, borderRadius: 13, backgroundColor: '#F6FAFA',
    borderWidth: 1, borderColor: '#DCE9E8', gap: 2 },
  diagLabel: { fontSize: 12, fontWeight: '600', color: '#4B676E' },
  diagVal: { fontSize: 14, fontWeight: '700', color: '#0F2A34' },
  diagValSafe: { color: '#065F46' },
  scopeRow: { padding: 12, borderRadius: 13, backgroundColor: '#F9FCFC', borderWidth: 1, borderColor: '#DCE9E8', gap: 4 },
  rbacTestBtn: { minHeight: 50, borderRadius: 13, backgroundColor: '#9F1239',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  rbacResultBox: { padding: 13, borderRadius: 14, borderWidth: 1.5, gap: 8 },
  rbacResult403: { backgroundColor: '#FFF1F2', borderColor: '#FB7185' },
  rbacResultOther: { backgroundColor: '#F0FDF4', borderColor: '#86EFAC' },
  http403Badge: { fontSize: 13, fontWeight: '700', color: '#FFFFFF', backgroundColor: '#BE123C',
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  http403Code: { fontSize: 13, fontWeight: '700', color: '#9F1239' },
  rbacProofText: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: '#881337' },
  rbacMono: { fontSize: 12, lineHeight: 17, color: '#334155', backgroundColor: '#FFFFFF',
    padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' },

  inlineErrorBox: { padding: 11, borderRadius: 12, backgroundColor: '#FFF1F2', borderWidth: 1,
    borderColor: '#FECDD3', gap: 8 },
  inlineErrorText: { fontSize: 13, lineHeight: 19, color: '#9F1239', fontWeight: '600' },
  inlineRetryBtn: { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9,
    backgroundColor: '#BE123C' },
  inlineRetryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },

  loadingBar: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 16,
    backgroundColor: '#EAF8F5', borderWidth: 1, borderColor: '#BCE5DC' },
  loadingText: { flex: 1, fontSize: 14, color: '#07574F', fontWeight: '600' },
  errorCard: { backgroundColor: '#FFF1F2', padding: 18, borderRadius: 20, borderWidth: 1, borderColor: '#FECDD3', gap: 8 },
  errorTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', color: '#9F1239' },
  errorBody: { fontSize: 15, lineHeight: 21, color: '#881337', fontWeight: '600' },
  errorHonesty: { fontSize: 13, lineHeight: 19, color: '#9F1239' },
  retryButton: { marginTop: 4, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13,
    backgroundColor: '#BE123C', paddingHorizontal: 14, paddingVertical: 10 },
  time: { fontSize: 26, color: '#075E56', fontWeight: '700', fontVariant: ['tabular-nums'] },
  rule: { backgroundColor: '#DCE9E8', height: 1, marginVertical: 10 },
  service: { marginTop: 8 },
  input: { minHeight: 50, marginTop: 9, backgroundColor: '#F8FBFB', color: '#102B35', borderRadius: 12,
    borderWidth: 1, borderColor: '#708D91', paddingHorizontal: 12, fontSize: 17 },
  status: { color: '#07574F', backgroundColor: '#E6F7F2', padding: 12, marginTop: 8, borderRadius: 12,
    overflow: 'hidden', fontSize: 15, lineHeight: 22 },
  warning: { color: '#78440B', backgroundColor: '#FFF1DB' },
  button: { marginTop: 6, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 13,
    backgroundColor: '#087D73', paddingHorizontal: 12, paddingVertical: 10 },
  inactive: { backgroundColor: '#526E72' },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  dim: { opacity: 0.65 },
});
