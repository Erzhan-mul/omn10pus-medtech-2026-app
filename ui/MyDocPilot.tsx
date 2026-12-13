import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import {
  fetchLiveAvailability, fetchLiveBranches, fetchLiveServices, fetchLiveStaff,
  formatDurationMinutes, formatRuDate, formatTenge, suggestAlternativeDates, trustedPilotOrigin,
  type LiveAvailabilityPayload, type LiveBranch, type LiveService, type LiveStaffMember,
} from './mydoc-live-client';

declare const process: { env: { EXPO_PUBLIC_MYDOC_PILOT_ORIGIN?: string } };

// Build configuration only. Neither the demo URL editor nor an invitation link can
// change the destination of live catalog requests or operator codes.
const origin = trustedPilotOrigin(process.env.EXPO_PUBLIC_MYDOC_PILOT_ORIGIN);
export const pilotEnabled = !!origin;

type TabMode = 'catalog' | 'operator';
type Slot = { branch: string; service: string; date: string; start: string; end: string };
type Pilot = { mode: 'fixture' | 'mydoc-test' | 'mydoc-readback'; status: 'ready' | 'confirmed' | 'blocked' | 'uncertain'; slot: Slot };
const fields = ['branch', 'service', 'date', 'start', 'end'] as const;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const operatorCode = /^[A-Za-z0-9_-]{24,128}$/;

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

export default function MyDocPilot({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<TabMode>('catalog');

  // --- Live Read Catalog state (Wave 1 + Wave 2B) ---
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

  // --- Operator Readback / Controlled 1-Shot Write state (Wave 2A) ---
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

  const loadStaffAndSlots = useCallback(async (branchId: number, service: LiveService) => {
    if (!origin) return;
    retryAction.current = () => { void loadStaffAndSlots(branchId, service); };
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
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Не удалось загрузить специалистов MyDoc.');
    }
  }, [beginLiveRequest]);

  const loadBranchCatalog = useCallback(async (branchId: number, existingBranches?: LiveBranch[]) => {
    if (!origin) return;
    retryAction.current = () => { void loadBranchCatalog(branchId, existingBranches); };
    const controller = beginLiveRequest();
    setSelectedBranchId(branchId);
    setServices([]);
    setSelectedService(null);
    setStaffList([]);
    setSelectedStaff(null);
    setAvailability(null);
    setSelectedDate(undefined);
    try {
      const svcRes = await fetchLiveServices(origin, branchId, controller.signal);
      if (liveAbort.current !== controller) return;
      const catNames: Record<number, string> = {};
      for (const c of svcRes.categories) catNames[c.id] = c.name;
      setCategoriesMap(catNames);
      setServices(svcRes.services);
      setUpdatedAtUtc5(svcRes.updatedAtUtc5);
      setCachedHit(svcRes.cached);
      const firstSvc = svcRes.services[0] ?? null;
      setSelectedService(firstSvc);
      if (!firstSvc) {
        setLiveLoading(false);
        return;
      }
      const staffRes = await fetchLiveStaff(origin, branchId, firstSvc.id, controller.signal);
      if (liveAbort.current !== controller) return;
      setStaffList(staffRes.staff);
      const firstStaff = staffRes.staff[0] ?? null;
      setSelectedStaff(firstStaff);
      if (!firstStaff) {
        setLiveLoading(false);
        return;
      }
      const durationSec = firstStaff.duration ?? firstSvc.duration;
      const availRes = await fetchLiveAvailability(
        origin,
        { branchId, serviceId: firstSvc.id, staffId: firstStaff.id, date: firstSvc.first_date, durationSeconds: durationSec },
        controller.signal,
      );
      if (liveAbort.current !== controller) return;
      setAvailability(availRes);
      setSelectedDate(availRes.date ?? firstSvc.first_date);
      setUpdatedAtUtc5(availRes.updatedAtUtc5);
      setCachedHit(availRes.cached);
      setLiveLoading(false);
    } catch (err) {
      if (liveAbort.current !== controller || controller.signal.aborted) return;
      setLiveLoading(false);
      setLiveError(err instanceof Error ? err.message : 'Не удалось загрузить онлайн-услуги филиала.');
    }
  }, [beginLiveRequest]);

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

  useEffect(() => {
    void loadInitialCatalog();
    return () => {
      code.current = '';
      current.current?.abort();
      current.current = null;
      liveAbort.current?.abort();
      liveAbort.current = null;
    };
  }, [loadInitialCatalog]);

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

  const suggestedDates = availability
    ? suggestAlternativeDates(selectedDate ?? availability.date, availability.availableDates)
    : [];

  return (
    <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <View style={s.content}>
        <Pressable testID="pilot-back" accessibilityRole="button" disabled={writing}
          onPress={onClose} style={({ pressed }) => [s.back, (pressed || writing) && s.dim]}>
          <Text style={s.link}>‹  К выбору роли</Text>
        </Pressable>

        <View style={s.hero}>
          <Text style={s.kicker}>OMN10PUS  /  ИНТЕГРАЦИЯ MYDOC API v1.1.0</Text>
          <Text accessibilityRole="header" style={s.title}>
            {tab === 'catalog'
              ? 'Живой каталог MyDoc'
              : pilot?.mode === 'mydoc-readback' ? 'Сверка визита' : 'Контроль записи'}
          </Text>
          <Text testID="pilot-source-badge" style={[s.badge, tab === 'catalog' && liveError ? s.badgeError : null]}>
            {tab === 'catalog'
              ? liveBadgeText
              : !pilot ? 'Доступ по коду оператора'
              : fixture ? 'Симуляция · без обращения в MyDoc'
              : pilot.mode === 'mydoc-readback' ? 'MyDoc · только чтение журнала' : 'MyDoc · защищённый тестовый контур'}
          </Text>
          <View style={s.tabs}>
            <Pressable
              testID="tab-live-catalog"
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === 'catalog' }}
              disabled={writing}
              onPress={() => setTab('catalog')}
              style={({ pressed }) => [s.tabBtn, tab === 'catalog' && s.tabActive, pressed && s.dim]}
            >
              <Text style={[s.tabText, tab === 'catalog' && s.tabTextActive]}>Живой каталог (GET)</Text>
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

        {tab === 'catalog' ? (
          <>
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
              <View style={s.card}>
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
        ) : (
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
  scroll: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 30 },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center', gap: 12 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  link: { color: '#07665F', fontWeight: '700', fontSize: 16 },
  hero: { backgroundColor: '#0D353B', padding: 20, gap: 10, borderRadius: 22 },
  kicker: { fontSize: 12, lineHeight: 17, letterSpacing: 0.8, fontWeight: '600', color: '#B0DCD6' },
  title: { fontSize: 26, color: '#FFFFFF', fontWeight: '700', letterSpacing: -0.6 },
  badge: { alignSelf: 'flex-start', borderRadius: 10, overflow: 'hidden', fontSize: 13, lineHeight: 19,
    fontWeight: '600', color: '#FFE3AC', backgroundColor: '#254C52', paddingVertical: 6, paddingHorizontal: 10 },
  badgeError: { color: '#FFD9DF', backgroundColor: '#692330' },
  tabs: { flexDirection: 'row', gap: 8, marginTop: 4 },
  tabBtn: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#1B4950', paddingHorizontal: 10, paddingVertical: 8 },
  tabActive: { backgroundColor: '#E6F7F2' },
  tabText: { color: '#C8E6E2', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  tabTextActive: { color: '#09383E', fontWeight: '700' },
  card: { backgroundColor: '#FFFFFF', padding: 18, borderRadius: 20, borderWidth: 1, borderColor: '#DCE9E8', gap: 8 },
  sectionTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', color: '#0F2A34' },
  caption: { fontSize: 14, lineHeight: 20, color: '#48636B' },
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
