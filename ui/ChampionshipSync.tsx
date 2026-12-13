import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, Modal, Pressable, RefreshControl,
  ScrollView, StyleSheet, View,
} from 'react-native';
import { Text, TextInput } from './typography';
import {
  fetchLiveServices, formatRuDate, formatTenge, trustedPilotOrigin,
  type LiveService,
} from './mydoc-live-client';
import {
  ChampionshipApiError, createSyncVisit, fetchLiveCashboxes, fetchLiveTemplates,
  fetchSyncState, formatCashboxKind, formatChecklistTag, formatIcd10, formatSyncRoleLabel,
  runAiExplainProtocol, runAiStructureNote, saveSyncProtocol,
  type AiExplainProtocolResult, type AiStructureNoteResult, type CashboxKind,
  type Icd10Suggestion, type LiveCashbox, type LiveClinicalTemplate,
  type SyncProtocolSection, type SyncRole, type SyncStatePayload, type SyncVisit,
} from './mydoc-championship-client';

declare const process: { env: { EXPO_PUBLIC_MYDOC_PILOT_ORIGIN?: string } };

const origin = trustedPilotOrigin(process.env.EXPO_PUBLIC_MYDOC_PILOT_ORIGIN);
export const championshipSyncEnabled = !!origin;

const BRANCHES = [
  { id: 2, code: 'MD', title: 'MD · Первый филиал', subtitle: 'Kaspi · Бонусы · Наличные' },
  { id: 19, code: 'MD-2', title: 'MD-2 · Второй Филиал', subtitle: 'Наличные · Безналичный' },
] as const;

const ROLES: readonly { key: SyncRole; title: string; badge: string }[] = [
  { key: 'patient', title: 'Пациент', badge: 'Запись + медкарта' },
  { key: 'doctor-all', title: 'Врач · MD+MD-2', badge: 'Оба филиала' },
  { key: 'doctor-md-only', title: 'Врач · только MD', badge: 'RBAC-изоляция' },
];

const QUICK_SLOTS = [
  { from: '10:00', to: '10:30' },
  { from: '11:30', to: '12:00' },
  { from: '14:00', to: '14:30' },
  { from: '16:00', to: '16:30' },
] as const;

function tomorrowUtc5Date(): string {
  const shifted = new Date(Date.now() + 5 * 3600_000 + 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

function cashboxTone(kind: CashboxKind) {
  switch (kind) {
    case 'kaspi': return { box: s.cbKaspi, text: s.cbKaspiText };
    case 'bonus': return { box: s.cbBonus, text: s.cbBonusText };
    case 'cash': return { box: s.cbCash, text: s.cbCashText };
    case 'card': return { box: s.cbCard, text: s.cbCardText };
    default: return { box: s.cbOther, text: s.cbOtherText };
  }
}

function maskDemoDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return '••••';
  return '••••' + digits.slice(-4);
}

type RbacBlockInfo = {
  status: number;
  code: string;
  proof: string;
  role: string;
  requestedBranchId: number;
  allowedBranchIds: number[];
};

export default function ChampionshipSync({ onClose }: { onClose: () => void }) {
  const [role, setRole] = useState<SyncRole>('patient');
  const [branchId, setBranchId] = useState<number>(2);

  // Optional collapsible manual auth (strictly non-blocking; 1-tap works immediately)
  const [authOpen, setAuthOpen] = useState(false);
  const [authInput, setAuthInput] = useState('');
  const [authTag, setAuthTag] = useState('');

  // Shared server sync state
  const stateAbort = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncState, setSyncState] = useState<SyncStatePayload | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [rbacBlock, setRbacBlock] = useState<RbacBlockInfo | null>(null);

  // Per-branch live cashboxes & services for patient 1-tap booking
  const [cashboxes, setCashboxes] = useState<LiveCashbox[]>([]);
  const [liveServices, setLiveServices] = useState<LiveService[]>([]);
  const [selectedLiveSvcId, setSelectedLiveSvcId] = useState<number | null>(null);
  const [selectedSlotIdx, setSelectedSlotIdx] = useState(0);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingFeedback, setBookingFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Patient AI protocol explanation + interactive checklist
  const [aiExplains, setAiExplains] = useState<Record<string, AiExplainProtocolResult>>({});
  const [aiExplainBusyId, setAiExplainBusyId] = useState<string | null>(null);
  const [aiExplainErrs, setAiExplainErrs] = useState<Record<string, string>>({});
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});

  // Doctor protocol templates & editor state
  const [templates, setTemplates] = useState<LiveClinicalTemplate[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [noteSummary, setNoteSummary] = useState('');
  const [noteNextStep, setNoteNextStep] = useState('');
  const [noteIcd10, setNoteIcd10] = useState<Icd10Suggestion | null>(null);
  const [noteSections, setNoteSections] = useState<SyncProtocolSection[]>([]);
  const [aiStructBusy, setAiStructBusy] = useState(false);
  const [aiStructResult, setAiStructResult] = useState<AiStructureNoteResult | null>(null);
  const [aiStructError, setAiStructError] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ kind: 'draft' | 'published' | 'err'; text: string } | null>(null);
  const [confirmPublishModal, setConfirmPublishModal] = useState(false);

  const isDoctor = role === 'doctor-all' || role === 'doctor-md-only';
  const bookingDate = useMemo(() => tomorrowUtc5Date(), []);

  const loadSyncData = useCallback(async (targetRole: SyncRole, targetBranchId: number) => {
    if (!origin) return;
    stateAbort.current?.abort();
    const controller = new AbortController();
    stateAbort.current = controller;
    setLoading(true);
    setNetworkError(null);
    setRbacBlock(null);
    try {
      const stateRes = await fetchSyncState(origin, targetRole, targetBranchId, controller.signal);
      if (stateAbort.current !== controller) return;
      setSyncState(stateRes);
      setLoading(false);

      // Load live branch cashboxes non-blocking for visual § 11.3 branch isolation proof
      fetchLiveCashboxes(origin, targetBranchId, controller.signal)
        .then(cbRes => {
          if (stateAbort.current === controller) setCashboxes(cbRes.cashboxes);
        })
        .catch(() => {
          if (stateAbort.current === controller) setCashboxes([]);
        });

      // Load real branch services for patient booking
      if (targetRole === 'patient') {
        fetchLiveServices(origin, targetBranchId, controller.signal)
          .then(svcRes => {
            if (stateAbort.current !== controller) return;
            setLiveServices(svcRes.services);
            setSelectedLiveSvcId(prev =>
              svcRes.services.some(item => item.id === prev) ? prev : (svcRes.services[0]?.id ?? null),
            );
          })
          .catch(() => {
            if (stateAbort.current === controller) setLiveServices([]);
          });
      }
    } catch (err) {
      if (stateAbort.current !== controller || controller.signal.aborted) return;
      setLoading(false);
      if (err instanceof ChampionshipApiError && err.status === 403) {
        const p = err.payload ?? {};
        setSyncState(null);
        setCashboxes([]);
        setRbacBlock({
          status: 403,
          code: err.code || 'BRANCH_ACCESS_DENIED',
          proof: err.message,
          role: typeof p.role === 'string' ? p.role : targetRole,
          requestedBranchId: typeof p.requestedBranchId === 'number' ? p.requestedBranchId : targetBranchId,
          allowedBranchIds: Array.isArray(p.allowedBranchIds)
            ? p.allowedBranchIds.filter((n): n is number => typeof n === 'number')
            : [2],
        });
        return;
      }
      setNetworkError(
        err instanceof Error ? err.message : 'Нет связи с сервером синхронизации Omn10pus.',
      );
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    if (!origin) return;
    setTemplatesError(null);
    try {
      const res = await fetchLiveTemplates(origin);
      setTemplates(res.templates);
      setTemplatesLoaded(true);
    } catch (err) {
      setTemplatesError(err instanceof Error ? err.message : 'Не удалось загрузить шаблоны протоколов MyDoc.');
    }
  }, []);

  useEffect(() => {
    void loadSyncData(role, branchId);
    return () => {
      stateAbort.current?.abort();
      stateAbort.current = null;
    };
  }, [role, branchId, loadSyncData]);

  useEffect(() => {
    if (isDoctor && !templatesLoaded) {
      void loadTemplates();
    }
  }, [isDoctor, templatesLoaded, loadTemplates]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (confirmPublishModal) {
        setConfirmPublishModal(false);
        return true;
      }
      if (editingVisitId) {
        setEditingVisitId(null);
        return true;
      }
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [confirmPublishModal, editingVisitId, onClose]);

  function switchRole(nextRole: SyncRole) {
    Keyboard.dismiss();
    setEditingVisitId(null);
    setConfirmPublishModal(false);
    setBookingFeedback(null);
    setSaveFeedback(null);
    setRole(nextRole);
  }

  function switchBranch(nextBranchId: number) {
    Keyboard.dismiss();
    setEditingVisitId(null);
    setConfirmPublishModal(false);
    setBookingFeedback(null);
    setSaveFeedback(null);
    setSelectedLiveSvcId(null);
    setBranchId(nextBranchId);
  }

  function openVisitEditor(visit: SyncVisit) {
    setEditingVisitId(visit.id);
    setSaveFeedback(null);
    setAiStructError(null);
    setAiStructResult(null);
    setConfirmPublishModal(false);
    const proto = visit.protocol;
    const defaultTplId = proto?.templateId || templates[0]?.id || '';
    setSelectedTemplateId(defaultTplId);
    setNoteSummary(proto?.summary || '');
    setNoteNextStep(proto?.nextStep || '');
    setNoteIcd10(proto?.icd10 || null);
    setNoteSections(proto?.sections || []);
  }

  async function handleCreateSyncedVisit() {
    if (!origin || bookingBusy) return;
    Keyboard.dismiss();
    setBookingBusy(true);
    setBookingFeedback(null);
    const chosenSvc = liveServices.find(item => item.id === selectedLiveSvcId) ?? liveServices[0] ?? null;
    const slot = QUICK_SLOTS[selectedSlotIdx] ?? QUICK_SLOTS[0];
    try {
      const { visit } = await createSyncVisit(origin, 'patient', {
        branchId,
        serviceName: chosenSvc?.name ?? (branchId === 19 ? 'Консультация специалиста (MD-2)' : 'Первичный приём специалиста (MD)'),
        priceKzt: chosenSvc?.cost ?? 7500,
        durationMin: chosenSvc?.durationMinutes ?? 30,
        specialistLabel: 'Специалист #1',
        date: bookingDate,
        timeFrom: slot.from,
        timeTo: slot.to,
      });
      setBookingFeedback({
        kind: 'ok',
        text: `Запись № ${visit.number} создана на сервере! Откройте роль «Врач» на втором телефоне и нажмите «Обновить».`,
      });
      await loadSyncData(role, branchId);
    } catch (err) {
      setBookingFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось создать синхронизированную запись.',
      });
    } finally {
      setBookingBusy(false);
    }
  }

  async function handleExplainVisitProtocol(visit: SyncVisit) {
    if (!origin || !visit.protocol) return;
    setAiExplainBusyId(visit.id);
    setAiExplainErrs(prev => {
      const next = { ...prev };
      delete next[visit.id];
      return next;
    });
    try {
      const res = await runAiExplainProtocol(origin, {
        title: visit.protocol.templateTitle || visit.serviceName,
        summary: visit.protocol.summary,
        nextStep: visit.protocol.nextStep,
        sections: visit.protocol.sections.map(sec => ({ title: sec.title, value: sec.value })),
      });
      setAiExplains(prev => ({ ...prev, [visit.id]: res }));
    } catch (err) {
      setAiExplainErrs(prev => ({
        ...prev,
        [visit.id]: err instanceof Error ? err.message : 'Не удалось получить AI-объяснение протокола.',
      }));
    } finally {
      setAiExplainBusyId(curr => (curr === visit.id ? null : curr));
    }
  }

  async function handleAiStructureNote() {
    if (!origin || aiStructBusy) return;
    if (!noteSummary.trim()) {
      setAiStructError('Сначала введите клиническую заметку врача (например, с контрольным словом «Маяк»).');
      return;
    }
    Keyboard.dismiss();
    setAiStructBusy(true);
    setAiStructError(null);
    const activeTpl = templates.find(t => t.id === selectedTemplateId);
    try {
      const res = await runAiStructureNote(origin, {
        rawNote: noteSummary.trim(),
        templateTitle: activeTpl?.title,
      });
      setAiStructResult(res);
      setNoteSummary(res.summary);
      if (res.nextStep) setNoteNextStep(res.nextStep);
      setNoteIcd10(res.icd10);
      setNoteSections(res.sections);
    } catch (err) {
      setAiStructError(err instanceof Error ? err.message : 'Не удалось структурировать заметку через AI.');
    } finally {
      setAiStructBusy(false);
    }
  }

  async function handleSaveProtocol(publish: boolean) {
    if (!origin || !editingVisitId || saveBusy) return;
    if (!noteSummary.trim()) {
      setSaveFeedback({ kind: 'err', text: 'Введите текст протокола перед сохранением.' });
      return;
    }
    Keyboard.dismiss();
    setConfirmPublishModal(false);
    setSaveBusy(true);
    setSaveFeedback(null);
    const activeTpl = templates.find(t => t.id === selectedTemplateId);
    try {
      const { visit } = await saveSyncProtocol(origin, role, editingVisitId, {
        templateId: activeTpl?.id,
        templateTitle: activeTpl?.title || 'Клинический протокол приёма',
        summary: noteSummary.trim(),
        nextStep: noteNextStep.trim() || undefined,
        icd10: noteIcd10,
        sections: noteSections,
        publish,
        confirmPublish: publish ? true : undefined,
      });
      setSyncState(prev =>
        prev
          ? { ...prev, visits: prev.visits.map(v => (v.id === visit.id ? visit : v)) }
          : prev,
      );
      setSaveFeedback({
        kind: publish ? 'published' : 'draft',
        text: publish
          ? `Протокол опубликован (status=1)! На телефоне пациента нажмите «Обновить» — протокол сразу появится, а визит № ${visit.number} останется в «Предстоящих».`
          : `Черновик сохранён на сервере (status=0). Пациент НЕ видит черновик до публикации.`,
      });
    } catch (err) {
      setSaveFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось сохранить протокол на сервере.',
      });
    } finally {
      setSaveBusy(false);
    }
  }

  const editingVisit = syncState?.visits.find(v => v.id === editingVisitId) ?? null;
  const activeTemplate = templates.find(t => t.id === selectedTemplateId) ?? null;
  const visits = syncState?.visits ?? [];
  const upcomingVisits = visits.filter(v => v.appointmentStatus !== 'past');
  const pastVisits = visits.filter(v => v.appointmentStatus === 'past');

  return (
    <View style={s.flex}>
      <ScrollView
        contentContainerStyle={s.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={loading}
            tintColor="#1755B5"
            onRefresh={() => void loadSyncData(role, branchId)}
          />
        }
      >
        <View style={s.content}>
          <View style={s.topRow}>
            <Pressable
              testID="sync-back"
              accessibilityRole="button"
              onPress={() => {
                if (editingVisitId) setEditingVisitId(null);
                else onClose();
              }}
              style={({ pressed }) => [s.backBtn, pressed && s.dim]}
            >
              <Text style={s.backText}>{editingVisitId ? '‹  К списку визитов' : '‹  К выбору роли'}</Text>
            </Pressable>
            <Pressable
              testID="sync-refresh"
              accessibilityRole="button"
              disabled={loading}
              onPress={() => void loadSyncData(role, branchId)}
              style={({ pressed }) => [s.refreshBtn, pressed && s.dim]}
            >
              <Text style={s.refreshBtnText}>{loading ? 'Обновляем…' : 'Обновить'}</Text>
            </Pressable>
          </View>

          {/* --- Hero Banner --- */}
          <View style={s.hero}>
            <Text style={s.kicker}>OMN10PUS  /  ЖИВАЯ СИНХРОНИЗАЦИЯ ANDROID ↔ IPHONE</Text>
            <Text accessibilityRole="header" style={s.title}>
              {editingVisit ? `Протокол · № ${editingVisit.number}` : 'Живой сервер синхронизации'}
            </Text>
            <View style={s.badgeRow}>
              <Text testID="sync-source-badge" style={s.sourceBadge}>
                Сервер синхронизации Omn10pus · {formatSyncRoleLabel(role)}
              </Text>
              <Text style={s.safeBadge}>mydocWriteEnabled=false</Text>
            </View>
            {!!authTag && (
              <Text style={s.authTagText}>Демо-профиль сессии: {authTag} (1-тап режим)</Text>
            )}
          </View>

          {/* --- 1-Tap Role Bar + Optional Collapsible Auth --- */}
          {!editingVisit && (
            <View style={s.card}>
              <Text style={s.sectionTitle}>1. Роль на этом телефоне (1 тап)</Text>
              <View style={s.roleBar}>
                {ROLES.map(item => {
                  const active = role === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      testID={`sync-role-${item.key}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => switchRole(item.key)}
                      style={({ pressed }) => [
                        s.rolePill,
                        active && (item.key === 'patient' ? s.rolePillPatient : s.rolePillDoctor),
                        pressed && s.dim,
                      ]}
                    >
                      <Text style={[s.rolePillTitle, active && s.rolePillTitleActive]}>{item.title}</Text>
                      <Text style={[s.rolePillSub, active && s.rolePillSubActive]}>{item.badge}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                testID="sync-toggle-auth"
                accessibilityRole="button"
                accessibilityState={{ expanded: authOpen }}
                onPress={() => setAuthOpen(v => !v)}
                style={s.authToggle}
              >
                <Text style={s.authToggleText}>
                  {authOpen ? 'Скрыть форму входа по ИИН / телефону ▲' : 'Вход по ИИН / телефону (опционально) ▼'}
                </Text>
              </Pressable>
              {authOpen && (
                <View style={s.authBox}>
                  <Text style={s.caption}>
                    Необязательно: гостевой 1-тап вход уже активен. Реальные ИИН/ПДн не требуются и не передаются в MyDoc.
                  </Text>
                  <TextInput
                    testID="sync-auth-input"
                    accessibilityLabel="Телефон или учебный код"
                    value={authInput}
                    onChangeText={setAuthInput}
                    placeholder="+7 (700) 000-00-00 (учебный)"
                    placeholderTextColor="#6B7280"
                    keyboardType="phone-pad"
                    maxLength={24}
                    style={s.input}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const masked = maskDemoDigits(authInput);
                      setAuthTag(masked || 'Гость (1-тап)');
                      setAuthInput('');
                      setAuthOpen(false);
                      Keyboard.dismiss();
                    }}
                    style={s.secondaryBtn}
                  >
                    <Text style={s.secondaryBtnText}>Применить локальную метку</Text>
                  </Pressable>
                </View>
              )}
            </View>
          )}

          {/* --- Branch Switcher + Finance + Cashboxes --- */}
          {!editingVisit && (
            <View style={s.card}>
              <Text style={s.sectionTitle}>2. Филиал (изоляция записей, касс и баланса)</Text>
              <View style={s.chipsRow}>
                {BRANCHES.map(b => {
                  const active = branchId === b.id;
                  return (
                    <Pressable
                      key={b.id}
                      testID={`sync-branch-${b.id}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => switchBranch(b.id)}
                      style={({ pressed }) => [s.branchBtn, active && s.branchBtnActive, pressed && s.dim]}
                    >
                      <Text style={[s.branchTitle, active && s.branchTitleActive]}>{b.title}</Text>
                      <Text style={[s.branchSub, active && s.branchSubActive]}>{b.subtitle}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {syncState && !rbacBlock && (
                <View style={s.financeStrip}>
                  <View style={s.financeBox}>
                    <Text style={s.financeLabel}>Баланс филиала</Text>
                    <Text style={s.financeVal}>{formatTenge(syncState.balanceKzt)}</Text>
                  </View>
                  <View style={s.financeBox}>
                    <Text style={s.financeLabel}>Бонусы филиала</Text>
                    <Text style={s.financeVal}>{syncState.bonusPoints.toLocaleString('ru-RU')} Б</Text>
                  </View>
                </View>
              )}

              {cashboxes.length > 0 && !rbacBlock && (
                <View style={s.cashboxRow}>
                  <Text style={s.cashboxCaption}>Кассы филиала (живой MyDoc):</Text>
                  <View style={s.chipsRow}>
                    {cashboxes.map(cb => {
                      const tone = cashboxTone(cb.kind);
                      return (
                        <View key={cb.id} style={[s.cashboxPill, tone.box]}>
                          <Text style={[s.cashboxText, tone.text]}>
                            {cb.name} · {formatCashboxKind(cb.kind)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>
              )}
            </View>
          )}

          {/* --- Genuine Server HTTP 403 RBAC Guard Banner --- */}
          {rbacBlock && (
            <View testID="sync-rbac-403-banner" accessibilityRole="alert" style={s.rbacCard}>
              <View style={s.metaRow}>
                <Text style={s.http403Pill}>HTTP {rbacBlock.status}</Text>
                <Text style={s.http403Code}>{rbacBlock.code}</Text>
              </View>
              <Text style={s.rbacTitle}>Доступ к филиалу MD-2 заблокирован сервером</Text>
              <Text style={s.rbacBody}>{rbacBlock.proof}</Text>
              <Text style={s.rbacMeta}>
                role: {rbacBlock.role} · requestedBranchId: {rbacBlock.requestedBranchId} · allowedBranchIds: [{rbacBlock.allowedBranchIds.join(', ')}]
              </Text>
              <Pressable
                testID="sync-rbac-return-md"
                accessibilityRole="button"
                onPress={() => switchBranch(rbacBlock.allowedBranchIds[0] ?? 2)}
                style={({ pressed }) => [s.primaryBtn, pressed && s.dim]}
              >
                <Text style={s.primaryBtnText}>Вернуться в разрешённый филиал MD</Text>
              </Pressable>
            </View>
          )}

          {/* --- Honest Network Error Banner (ZERO silent mock fallback) --- */}
          {networkError && (
            <View testID="sync-network-error" accessibilityRole="alert" style={s.errorCard}>
              <Text style={s.errorTitle}>Нет связи с сервером синхронизации Omn10pus</Text>
              <Text style={s.errorBody}>{networkError}</Text>
              <Text style={s.errorNote}>
                Тихий откат в локальные моки отключён. Проверьте интернет и повторите запрос.
              </Text>
              <Pressable
                testID="sync-retry"
                accessibilityRole="button"
                onPress={() => void loadSyncData(role, branchId)}
                style={({ pressed }) => [s.retryBtn, pressed && s.dim]}
              >
                <Text style={s.primaryBtnText}>Повторить</Text>
              </Pressable>
            </View>
          )}

          {loading && !syncState && !rbacBlock && !networkError && (
            <View style={s.loadingBar}>
              <ActivityIndicator color="#1755B5" />
              <Text style={s.loadingText}>Синхронизируем с сервером Omn10pus…</Text>
            </View>
          )}

          {/* ===================== PATIENT VIEW ===================== */}
          {role === 'patient' && syncState && !rbacBlock && (
            <>
              <View style={s.bookCard} testID="sync-patient-book-card">
                <Text style={s.sectionTitle}>Новая запись (синхр. Android ↔ iPhone)</Text>
                <Text style={s.caption}>
                  Дата: {formatRuDate(bookingDate)} (UTC+5) · запись сразу появится у врача на втором телефоне.
                </Text>

                {liveServices.length > 0 && (
                  <View style={s.subSection}>
                    <Text style={s.smallHeading}>Живая услуга филиала ({liveServices.length}):</Text>
                    <View style={s.chipsRow}>
                      {liveServices.slice(0, 6).map(svc => {
                        const active = (selectedLiveSvcId ?? liveServices[0]?.id) === svc.id;
                        return (
                          <Pressable
                            key={svc.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setSelectedLiveSvcId(svc.id)}
                            style={({ pressed }) => [s.selectChip, active && s.selectChipPatient, pressed && s.dim]}
                          >
                            <Text style={[s.selectChipText, active && s.selectChipTextActive]} numberOfLines={2}>
                              {svc.name} · {formatTenge(svc.cost)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}

                <View style={s.subSection}>
                  <Text style={s.smallHeading}>Свободное время (UTC+5):</Text>
                  <View style={s.chipsRow}>
                    {QUICK_SLOTS.map((slot, idx) => {
                      const active = idx === selectedSlotIdx;
                      return (
                        <Pressable
                          key={slot.from}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => setSelectedSlotIdx(idx)}
                          style={({ pressed }) => [s.slotChip, active && s.slotChipPatient, pressed && s.dim]}
                        >
                          <Text style={[s.slotChipText, active && s.selectChipTextActive]}>
                            {slot.from}–{slot.to}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <Pressable
                  testID="sync-patient-book"
                  accessibilityRole="button"
                  disabled={bookingBusy}
                  onPress={() => void handleCreateSyncedVisit()}
                  style={({ pressed }) => [s.patientCta, bookingBusy && s.disabled, pressed && s.dim]}
                >
                  {bookingBusy ? (
                    <View style={s.inlineRow}>
                      <ActivityIndicator color="#FFFFFF" size="small" />
                      <Text style={s.primaryBtnText}>Отправляем на сервер…</Text>
                    </View>
                  ) : (
                    <Text style={s.primaryBtnText}>Записаться (синхр. с сервером)</Text>
                  )}
                </Pressable>

                {bookingFeedback && (
                  <View
                    accessibilityRole="alert"
                    style={bookingFeedback.kind === 'ok' ? s.okNotice : s.errNotice}
                  >
                    <Text style={bookingFeedback.kind === 'ok' ? s.okNoticeText : s.errNoticeText}>
                      {bookingFeedback.text}
                    </Text>
                  </View>
                )}
              </View>

              <View style={s.listHeaderRow}>
                <Text style={s.sectionTitle}>Предстоящие приёмы ({upcomingVisits.length})</Text>
                <Text style={s.caption}>Только опубликованные status=1</Text>
              </View>

              {upcomingVisits.length === 0 && (
                <View style={s.card}>
                  <Text style={s.caption}>В этом филиале пока нет предстоящих приёмов. Создайте запись выше.</Text>
                </View>
              )}

              {[...upcomingVisits, ...pastVisits].map(visit => {
                const publishedProto = visit.protocol && visit.protocol.status === 1 ? visit.protocol : null;
                const aiRes = aiExplains[visit.id];
                const aiBusy = aiExplainBusyId === visit.id;
                const aiErr = aiExplainErrs[visit.id];
                const isUpcoming = visit.appointmentStatus !== 'past';
                return (
                  <View key={visit.id} testID={`sync-patient-visit-${visit.id}`} style={s.card}>
                    <View style={s.topRow}>
                      <Text style={s.visitNumber}>№ {visit.number}</Text>
                      <Text style={isUpcoming ? s.upcomingPill : s.pastPill}>
                        {isUpcoming ? 'Предстоящий · UTC+5' : 'История приёмов'}
                      </Text>
                    </View>
                    <Text style={s.visitService}>{visit.serviceName}</Text>
                    <Text style={s.caption}>
                      {formatRuDate(visit.date)} · {visit.timeFrom}–{visit.timeTo} · {visit.specialistLabel}
                      {visit.priceKzt !== null ? ` · ${formatTenge(visit.priceKzt)}` : ''}
                    </Text>

                    {publishedProto ? (
                      <View style={s.publishedBox} testID={`sync-patient-proto-${visit.id}`}>
                        <View style={s.metaRow}>
                          <Text style={s.publishedPill}>Протокол опубликован · status=1</Text>
                          {!!formatIcd10(publishedProto.icd10) && (
                            <Text style={s.icdPill}>МКБ-10: {formatIcd10(publishedProto.icd10)}</Text>
                          )}
                        </View>
                        {!!publishedProto.templateTitle && (
                          <Text style={s.protoTemplate}>{publishedProto.templateTitle}</Text>
                        )}
                        <Text style={s.protoText}>{publishedProto.summary}</Text>
                        {!!publishedProto.nextStep && (
                          <Text style={s.protoNext}>Рекомендация: {publishedProto.nextStep}</Text>
                        )}
                        {publishedProto.sections.length > 0 && (
                          <View style={s.sectionsList}>
                            {publishedProto.sections.map((sec, idx) => (
                              <View key={idx} style={s.sectionItem}>
                                <Text style={s.sectionItemTitle}>{sec.title}</Text>
                                <Text style={s.sectionItemVal}>{sec.value}</Text>
                              </View>
                            ))}
                          </View>
                        )}

                        <Pressable
                          testID={`sync-patient-ai-${visit.id}`}
                          accessibilityRole="button"
                          disabled={aiBusy}
                          onPress={() => void handleExplainVisitProtocol(visit)}
                          style={({ pressed }) => [s.aiExplainBtn, aiBusy && s.disabled, pressed && s.dim]}
                        >
                          {aiBusy ? (
                            <View style={s.inlineRow}>
                              <ActivityIndicator color="#FFFFFF" size="small" />
                              <Text style={s.primaryBtnText}>AI объясняет протокол…</Text>
                            </View>
                          ) : (
                            <Text style={s.primaryBtnText}>
                              {aiRes ? 'Обновить AI-объяснение' : 'AI: объяснить простым языком'}
                            </Text>
                          )}
                        </Pressable>

                        {aiErr ? (
                          <View style={s.errNotice}>
                            <Text style={s.errNoticeText}>{aiErr}</Text>
                          </View>
                        ) : null}

                        {aiRes && (
                          <View style={s.aiBox} testID={`sync-patient-ai-box-${visit.id}`}>
                            <View style={s.shieldBox}>
                              <Text style={s.shieldTitle}>Щит обезличивания ПДн активен</Text>
                              <View style={s.chipsRow}>
                                {aiRes.anonymization.badges.map(badge => (
                                  <Text key={badge} style={s.shieldBadge}>{badge}</Text>
                                ))}
                              </View>
                            </View>
                            <Text style={s.aiPlainText}>{aiRes.plainSummary}</Text>
                            {aiRes.checklist.length > 0 && (
                              <View style={s.checklistWrap}>
                                <Text style={s.checklistTitle}>Чек-лист рекомендаций и приёма лекарств:</Text>
                                {aiRes.checklist.map(item => {
                                  const key = `${visit.id}:${item.id}`;
                                  const checked = !!checkedItems[key];
                                  return (
                                    <Pressable
                                      key={key}
                                      accessibilityRole="checkbox"
                                      accessibilityState={{ checked }}
                                      onPress={() => setCheckedItems(prev => ({ ...prev, [key]: !prev[key] }))}
                                      style={[s.checkRow, checked && s.checkRowDone]}
                                    >
                                      <View style={[s.checkbox, checked && s.checkboxDone]}>
                                        {checked && <Text style={s.checkboxTick}>✓</Text>}
                                      </View>
                                      <View style={s.flex}>
                                        <Text style={[s.checkText, checked && s.checkTextDone]}>{item.text}</Text>
                                        {!!item.tag && <Text style={s.checkTag}>{formatChecklistTag(item.tag)}</Text>}
                                      </View>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            )}
                            {aiRes.redFlags.length > 0 && (
                              <View style={s.redFlagsBox}>
                                <Text style={s.redFlagsTitle}>Красные флаги (срочно к врачу):</Text>
                                {aiRes.redFlags.map((flag, i) => (
                                  <Text key={i} style={s.redFlagText}>• {flag}</Text>
                                ))}
                              </View>
                            )}
                            <Text style={s.disclaimer}>{aiRes.disclaimer}</Text>
                          </View>
                        )}
                      </View>
                    ) : (
                      <View style={s.hiddenDraftHint}>
                        <Text style={s.caption}>
                          Протокол врача пока не опубликован. Черновики врача (status=0) строго скрыты сервером.
                        </Text>
                      </View>
                    )}
                  </View>
                );
              })}
            </>
          )}

          {/* ===================== DOCTOR LIST VIEW ===================== */}
          {isDoctor && !editingVisit && syncState && !rbacBlock && (
            <>
              <View style={s.listHeaderRow}>
                <Text style={s.sectionTitle}>Журнал врача · {syncState.branchName} ({visits.length})</Text>
              </View>
              {visits.length === 0 && (
                <View style={s.card}>
                  <Text style={s.caption}>В этом филиале пока нет записей. Создайте запись в роли «Пациент» и нажмите «Обновить».</Text>
                </View>
              )}
              {visits.map(visit => {
                const protoStatus = visit.protocol?.status;
                const statusBadge = protoStatus === 1
                  ? { label: 'Опубликован · status=1', style: s.publishedPill }
                  : protoStatus === 0
                    ? { label: 'Черновик · скрыт от пациента', style: s.draftPill }
                    : { label: 'Без протокола', style: s.nonePill };
                return (
                  <Pressable
                    key={visit.id}
                    testID={`sync-doctor-visit-${visit.id}`}
                    accessibilityRole="button"
                    onPress={() => openVisitEditor(visit)}
                    style={({ pressed }) => [s.card, pressed && s.dim]}
                  >
                    <View style={s.topRow}>
                      <Text style={s.visitNumber}>№ {visit.number}</Text>
                      <Text style={statusBadge.style}>{statusBadge.label}</Text>
                    </View>
                    <Text style={s.visitService}>{visit.serviceName}</Text>
                    <Text style={s.caption}>
                      {formatRuDate(visit.date)} · {visit.timeFrom}–{visit.timeTo} ·{' '}
                      {visit.appointmentStatus === 'past' ? 'История' : 'Предстоящий · UTC+5'}
                    </Text>
                    {!!visit.protocol?.summary && (
                      <Text style={s.previewSnippet} numberOfLines={2}>{visit.protocol.summary}</Text>
                    )}
                    <Text style={s.openLink}>
                      {protoStatus === 1
                        ? 'Открыть опубликованный протокол ›'
                        : protoStatus === 0
                          ? 'Продолжить черновик протокола ›'
                          : 'Заполнить протокол по шаблону MyDoc ›'}
                    </Text>
                  </Pressable>
                );
              })}
            </>
          )}

          {/* ===================== DOCTOR PROTOCOL EDITOR ===================== */}
          {isDoctor && editingVisit && (
            <View style={s.card} testID="sync-doctor-editor">
              <View style={s.topRow}>
                <Text style={s.visitNumber}>№ {editingVisit.number}</Text>
                <Text style={editingVisit.protocol?.status === 1 ? s.publishedPill : editingVisit.protocol?.status === 0 ? s.draftPill : s.nonePill}>
                  {editingVisit.protocol?.status === 1
                    ? 'Опубликован · status=1'
                    : editingVisit.protocol?.status === 0
                      ? 'Черновик · status=0'
                      : 'Новый протокол'}
                </Text>
              </View>
              <Text style={s.visitService}>{editingVisit.serviceName}</Text>
              <Text style={s.caption}>
                {editingVisit.branchName} · {formatRuDate(editingVisit.date)} · {editingVisit.timeFrom}–{editingVisit.timeTo}
              </Text>

              {/* Real MyDoc Templates selector */}
              <View style={s.subSection}>
                <Text style={s.smallHeading}>Реальный шаблон протокола MyDoc (/v1/live/templates):</Text>
                {templatesError ? (
                  <View style={s.errNotice}>
                    <Text style={s.errNoticeText}>{templatesError}</Text>
                    <Pressable accessibilityRole="button" onPress={() => void loadTemplates()} style={s.smallRetryBtn}>
                      <Text style={s.primaryBtnText}>Повторить</Text>
                    </Pressable>
                  </View>
                ) : templates.length > 0 ? (
                  <View style={s.chipsRow}>
                    {templates.map(tpl => {
                      const active = tpl.id === selectedTemplateId;
                      return (
                        <Pressable
                          key={tpl.id}
                          testID={`sync-template-${tpl.id}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => setSelectedTemplateId(tpl.id)}
                          style={({ pressed }) => [s.selectChip, active && s.selectChipDoctor, pressed && s.dim]}
                        >
                          <Text style={[s.selectChipText, active && s.selectChipTextActive]}>
                            {tpl.title} ({tpl.sectionCount} разд.)
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={s.caption}>Загружаем реальные шаблоны MyDoc…</Text>
                )}
                {activeTemplate && activeTemplate.sections.length > 0 && (
                  <Text style={s.templateCue}>
                    Разделы шаблона: {activeTemplate.sections.map(sec => sec.title).join(' · ')}
                  </Text>
                )}
              </View>

              {/* Clinical note TextInput */}
              <View style={s.subSection}>
                <Text style={s.smallHeading}>Клиническая заметка врача (можно ввести слово жюри, например «Маяк»):</Text>
                <TextInput
                  testID="sync-doctor-note"
                  accessibilityLabel="Клиническая заметка врача"
                  multiline
                  textAlignVertical="top"
                  maxLength={2000}
                  value={noteSummary}
                  onChangeText={t => { setNoteSummary(t); setSaveFeedback(null); setAiStructError(null); }}
                  placeholder="Например: Жалобы на тянущую боль в пояснице, УЗИ почек. Контрольное слово: Маяк."
                  placeholderTextColor="#6B7280"
                  style={[s.input, s.textarea]}
                />
              </View>

              <View style={s.subSection}>
                <Text style={s.smallHeading}>Рекомендации / следующий шаг:</Text>
                <TextInput
                  testID="sync-doctor-next"
                  accessibilityLabel="Рекомендации пациенту"
                  maxLength={500}
                  value={noteNextStep}
                  onChangeText={t => { setNoteNextStep(t); setSaveFeedback(null); }}
                  placeholder="Повторный осмотр через 7 дней, питьевой режим…"
                  placeholderTextColor="#6B7280"
                  style={s.input}
                />
              </View>

              {/* 1-tap AI Structuring + ICD-10 (strictly Draft) */}
              <Pressable
                testID="sync-doctor-ai-structure"
                accessibilityRole="button"
                disabled={aiStructBusy || saveBusy}
                onPress={() => void handleAiStructureNote()}
                style={({ pressed }) => [s.aiStructBtn, (aiStructBusy || saveBusy) && s.disabled, pressed && s.dim]}
              >
                {aiStructBusy ? (
                  <View style={s.inlineRow}>
                    <ActivityIndicator color="#FFFFFF" size="small" />
                    <Text style={s.primaryBtnText}>AI структурирует + подбирает МКБ-10…</Text>
                  </View>
                ) : (
                  <Text style={s.primaryBtnText}>AI: структурировать + МКБ-10</Text>
                )}
              </Pressable>

              {aiStructError && (
                <View style={s.errNotice}>
                  <Text style={s.errNoticeText}>{aiStructError}</Text>
                </View>
              )}

              {(aiStructResult || noteIcd10 || noteSections.length > 0) && (
                <View style={s.aiDraftBox} testID="sync-doctor-ai-draft">
                  <View style={s.metaRow}>
                    <Text style={s.draftPill}>AI-черновик (status=0) · требует подтверждения врача</Text>
                    {!!formatIcd10(noteIcd10) && (
                      <Text style={s.icdPill}>МКБ-10: {formatIcd10(noteIcd10)}</Text>
                    )}
                  </View>
                  {noteSections.map((sec, idx) => (
                    <View key={idx} style={s.sectionItem}>
                      <Text style={s.sectionItemTitle}>{sec.title}</Text>
                      <Text style={s.sectionItemVal}>{sec.value}</Text>
                    </View>
                  ))}
                  {!!aiStructResult?.disclaimer && (
                    <Text style={s.disclaimer}>{aiStructResult.disclaimer}</Text>
                  )}
                </View>
              )}

              {saveFeedback && (
                <View
                  accessibilityRole="alert"
                  style={
                    saveFeedback.kind === 'published'
                      ? s.okNotice
                      : saveFeedback.kind === 'draft'
                        ? s.warnNotice
                        : s.errNotice
                  }
                >
                  <Text
                    style={
                      saveFeedback.kind === 'published'
                        ? s.okNoticeText
                        : saveFeedback.kind === 'draft'
                          ? s.warnNoticeText
                          : s.errNoticeText
                    }
                  >
                    {saveFeedback.text}
                  </Text>
                </View>
              )}

              {/* Explicit Draft & 2-Step Publish Buttons */}
              <Pressable
                testID="sync-doctor-save-draft"
                accessibilityRole="button"
                disabled={saveBusy}
                onPress={() => void handleSaveProtocol(false)}
                style={({ pressed }) => [s.draftBtn, saveBusy && s.disabled, pressed && s.dim]}
              >
                <Text style={s.draftBtnText}>
                  {saveBusy ? 'Сохраняем…' : 'Сохранить черновик (скрыт)'}
                </Text>
              </Pressable>

              <Pressable
                testID="sync-doctor-publish"
                accessibilityRole="button"
                disabled={saveBusy || !noteSummary.trim()}
                onPress={() => {
                  Keyboard.dismiss();
                  setConfirmPublishModal(true);
                }}
                style={({ pressed }) => [
                  s.publishBtn,
                  (saveBusy || !noteSummary.trim()) && s.disabled,
                  pressed && s.dim,
                ]}
              >
                <Text style={s.primaryBtnText}>Опубликовать пациенту</Text>
              </Pressable>
            </View>
          )}
        </View>
      </ScrollView>

      {/* 2-Step Explicit Confirmation Modal (confirmPublish: true) */}
      <Modal
        transparent
        visible={confirmPublishModal && !!editingVisit}
        animationType="fade"
        onRequestClose={() => setConfirmPublishModal(false)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalCard} accessibilityViewIsModal>
            <Text style={s.sectionTitle}>Опубликовать протокол пациенту?</Text>
            {editingVisit && (
              <Text style={s.caption}>
                Визит № {editingVisit.number} · {editingVisit.serviceName} ({editingVisit.branchName})
              </Text>
            )}
            {!!formatIcd10(noteIcd10) && (
              <Text style={s.icdPill}>МКБ-10: {formatIcd10(noteIcd10)}</Text>
            )}
            <View style={s.modalPreview}>
              <Text style={s.protoText}>{noteSummary.trim()}</Text>
              {!!noteNextStep.trim() && (
                <Text style={s.protoNext}>Рекомендация: {noteNextStep.trim()}</Text>
              )}
            </View>
            <Text style={s.caption}>
              После подтверждения (confirmPublish=true) протокол перейдёт в status=1 и сразу станет виден на телефоне пациента.
              Статус приёма «Предстоящий» сохранится. Запись в МИС MyDoc не выполняется (writeEnabled=false).
            </Text>
            <Pressable
              testID="sync-doctor-confirm-publish"
              accessibilityRole="button"
              onPress={() => void handleSaveProtocol(true)}
              style={({ pressed }) => [s.publishBtn, pressed && s.dim]}
            >
              <Text style={s.primaryBtnText}>Да, опубликовать пациенту</Text>
            </Pressable>
            <Pressable
              testID="sync-doctor-cancel-publish"
              accessibilityRole="button"
              onPress={() => setConfirmPublishModal(false)}
              style={({ pressed }) => [s.secondaryBtn, pressed && s.dim]}
            >
              <Text style={s.secondaryBtnText}>Отмена</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scroll: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 36 },
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', gap: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  backBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  backText: { color: '#1755B5', fontWeight: '700', fontSize: 16 },
  refreshBtn: { minHeight: 40, paddingHorizontal: 13, borderRadius: 11, backgroundColor: '#E8F2FF',
    borderWidth: 1, borderColor: '#BFDBFE', justifyContent: 'center' },
  refreshBtnText: { color: '#1755B5', fontSize: 14, fontWeight: '700' },

  hero: { backgroundColor: '#0F2B46', padding: 20, borderRadius: 22, gap: 9 },
  kicker: { fontSize: 11, letterSpacing: 0.8, fontWeight: '700', color: '#93C5FD' },
  title: { fontSize: 25, color: '#FFFFFF', fontWeight: '700', letterSpacing: -0.5 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sourceBadge: { borderRadius: 9, overflow: 'hidden', fontSize: 12, fontWeight: '700', color: '#E0F2FE',
    backgroundColor: '#1E466E', paddingHorizontal: 10, paddingVertical: 5 },
  safeBadge: { borderRadius: 9, overflow: 'hidden', fontSize: 12, fontWeight: '700', color: '#D1FAE5',
    backgroundColor: '#14532D', paddingHorizontal: 10, paddingVertical: 5 },
  authTagText: { fontSize: 12, color: '#BAE6FD', fontWeight: '600' },

  card: { backgroundColor: '#FFFFFF', padding: 17, borderRadius: 20, borderWidth: 1, borderColor: '#DDE4EE', gap: 10 },
  bookCard: { backgroundColor: '#FFF7FA', padding: 17, borderRadius: 20, borderWidth: 1.5, borderColor: '#F6C2DA', gap: 10 },
  sectionTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', color: '#061434' },
  smallHeading: { fontSize: 13, fontWeight: '700', color: '#29394F' },
  caption: { fontSize: 13, lineHeight: 19, color: '#526072' },
  subSection: { gap: 6 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, alignItems: 'center' },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },

  roleBar: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rolePill: { flexGrow: 1, flexBasis: '30%', minHeight: 54, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 14,
    borderWidth: 1.5, borderColor: '#D6DFEB', backgroundColor: '#F8FAFC', justifyContent: 'center' },
  rolePillPatient: { backgroundColor: '#B80060', borderColor: '#B80060' },
  rolePillDoctor: { backgroundColor: '#1755B5', borderColor: '#1755B5' },
  rolePillTitle: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  rolePillTitleActive: { color: '#FFFFFF' },
  rolePillSub: { fontSize: 11, color: '#64748B', marginTop: 2 },
  rolePillSubActive: { color: '#E2E8F0' },

  authToggle: { paddingTop: 6, borderTopWidth: 1, borderTopColor: '#E8EEF5', minHeight: 36, justifyContent: 'center' },
  authToggleText: { fontSize: 13, fontWeight: '600', color: '#1755B5' },
  authBox: { gap: 8, paddingTop: 4 },

  branchBtn: { flexGrow: 1, flexBasis: '46%', minHeight: 54, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14,
    borderWidth: 1.5, borderColor: '#D6DFEB', backgroundColor: '#F8FAFC', justifyContent: 'center' },
  branchBtnActive: { backgroundColor: '#0F2B46', borderColor: '#0F2B46' },
  branchTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  branchTitleActive: { color: '#FFFFFF' },
  branchSub: { fontSize: 11, color: '#64748B', marginTop: 2 },
  branchSubActive: { color: '#BAE6FD' },

  financeStrip: { flexDirection: 'row', gap: 8 },
  financeBox: { flex: 1, padding: 11, borderRadius: 13, backgroundColor: '#F4F7FB', borderWidth: 1, borderColor: '#E1E7F0', gap: 2 },
  financeLabel: { fontSize: 11, fontWeight: '600', color: '#526072' },
  financeVal: { fontSize: 16, fontWeight: '700', color: '#061434' },

  cashboxRow: { gap: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#EDF1F7' },
  cashboxCaption: { fontSize: 12, fontWeight: '700', color: '#334155' },
  cashboxPill: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, borderWidth: 1 },
  cashboxText: { fontSize: 12, fontWeight: '700' },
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

  rbacCard: { backgroundColor: '#FFF1F2', padding: 18, borderRadius: 20, borderWidth: 2, borderColor: '#FB7185', gap: 9 },
  http403Pill: { fontSize: 13, fontWeight: '700', color: '#FFFFFF', backgroundColor: '#BE123C',
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  http403Code: { fontSize: 13, fontWeight: '700', color: '#9F1239' },
  rbacTitle: { fontSize: 17, fontWeight: '700', color: '#881337' },
  rbacBody: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: '#9F1239' },
  rbacMeta: { fontSize: 12, color: '#475569', backgroundColor: '#FFFFFF', padding: 9, borderRadius: 10,
    borderWidth: 1, borderColor: '#FECDD3' },

  errorCard: { backgroundColor: '#FFF1F2', padding: 18, borderRadius: 20, borderWidth: 1, borderColor: '#FECDD3', gap: 8 },
  errorTitle: { fontSize: 16, fontWeight: '700', color: '#9F1239' },
  errorBody: { fontSize: 14, lineHeight: 20, color: '#881337', fontWeight: '600' },
  errorNote: { fontSize: 12, lineHeight: 18, color: '#9F1239' },
  retryBtn: { minHeight: 46, borderRadius: 12, backgroundColor: '#BE123C', alignItems: 'center', justifyContent: 'center' },

  loadingBar: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 15,
    backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#BFDBFE' },
  loadingText: { flex: 1, fontSize: 14, fontWeight: '600', color: '#1E40AF' },

  selectChip: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 11, backgroundColor: '#FFFFFF',
    borderWidth: 1, borderColor: '#CBD5E1' },
  selectChipPatient: { backgroundColor: '#B80060', borderColor: '#B80060' },
  selectChipDoctor: { backgroundColor: '#1755B5', borderColor: '#1755B5' },
  selectChipText: { fontSize: 13, fontWeight: '600', color: '#1E293B' },
  selectChipTextActive: { color: '#FFFFFF' },
  slotChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: '#FFFFFF',
    borderWidth: 1, borderColor: '#CBD5E1' },
  slotChipPatient: { backgroundColor: '#B80060', borderColor: '#B80060' },
  slotChipText: { fontSize: 13, fontWeight: '700', color: '#0F172A', fontVariant: ['tabular-nums'] },

  patientCta: { minHeight: 50, borderRadius: 13, backgroundColor: '#B80060', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  primaryBtn: { minHeight: 48, borderRadius: 13, backgroundColor: '#1755B5', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  secondaryBtn: { minHeight: 46, borderRadius: 12, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  secondaryBtnText: { color: '#1E293B', fontSize: 14, fontWeight: '700' },

  listHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', paddingHorizontal: 2, gap: 6 },
  visitNumber: { fontSize: 14, fontWeight: '700', color: '#0F2B46', fontVariant: ['tabular-nums'] },
  visitService: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#061434' },
  upcomingPill: { fontSize: 12, fontWeight: '700', color: '#1E40AF', backgroundColor: '#DBEAFE',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  pastPill: { fontSize: 12, fontWeight: '600', color: '#475569', backgroundColor: '#F1F5F9',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  publishedPill: { fontSize: 12, fontWeight: '700', color: '#065F46', backgroundColor: '#DCFCE7',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  draftPill: { fontSize: 12, fontWeight: '700', color: '#92400E', backgroundColor: '#FEF3C7',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  nonePill: { fontSize: 12, fontWeight: '600', color: '#475569', backgroundColor: '#F1F5F9',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  icdPill: { fontSize: 12, fontWeight: '700', color: '#6B21A8', backgroundColor: '#F3E8FF',
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, overflow: 'hidden', alignSelf: 'flex-start' },

  publishedBox: { padding: 13, borderRadius: 14, backgroundColor: '#F3FBF7', borderWidth: 1, borderColor: '#A7E3CE', gap: 8 },
  protoTemplate: { fontSize: 12, fontWeight: '700', color: '#07665F' },
  protoText: { fontSize: 15, lineHeight: 21, color: '#0F172A', fontWeight: '500' },
  protoNext: { fontSize: 14, lineHeight: 20, color: '#065F46', fontWeight: '600' },
  sectionsList: { gap: 6 },
  sectionItem: { padding: 9, borderRadius: 10, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DDE9E4', gap: 2 },
  sectionItemTitle: { fontSize: 12, fontWeight: '700', color: '#334155' },
  sectionItemVal: { fontSize: 13, lineHeight: 19, color: '#0F172A' },
  hiddenDraftHint: { padding: 10, borderRadius: 11, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },

  aiExplainBtn: { minHeight: 44, borderRadius: 11, backgroundColor: '#1755B5', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  aiBox: { padding: 12, borderRadius: 13, backgroundColor: '#F3F8FF', borderWidth: 1, borderColor: '#BFDBFE', gap: 9 },
  shieldBox: { padding: 9, borderRadius: 10, backgroundColor: '#E0F2FE', borderWidth: 1, borderColor: '#93C5FD', gap: 4 },
  shieldTitle: { fontSize: 12, fontWeight: '700', color: '#0C4A6E' },
  shieldBadge: { fontSize: 11, fontWeight: '700', color: '#0369A1', backgroundColor: '#FFFFFF',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, overflow: 'hidden' },
  aiPlainText: { fontSize: 14, lineHeight: 21, color: '#0F172A', fontWeight: '500' },
  checklistWrap: { gap: 6 },
  checklistTitle: { fontSize: 13, fontWeight: '700', color: '#1E3A8A' },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 9, borderRadius: 10,
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DBEAFE' },
  checkRowDone: { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  checkbox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: '#1755B5',
    alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkboxDone: { backgroundColor: '#107553', borderColor: '#107553' },
  checkboxTick: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  checkText: { fontSize: 13, lineHeight: 19, color: '#0F172A', fontWeight: '500' },
  checkTextDone: { color: '#64748B', textDecorationLine: 'line-through' },
  checkTag: { fontSize: 11, fontWeight: '600', color: '#1755B5', marginTop: 2 },
  redFlagsBox: { padding: 10, borderRadius: 10, backgroundColor: '#FFF1F2', borderWidth: 1, borderColor: '#FECDD3', gap: 3 },
  redFlagsTitle: { fontSize: 12, fontWeight: '700', color: '#9F1239' },
  redFlagText: { fontSize: 12, lineHeight: 18, color: '#881337' },
  disclaimer: { fontSize: 11, lineHeight: 16, color: '#526072' },

  previewSnippet: { fontSize: 13, lineHeight: 19, color: '#334155' },
  openLink: { fontSize: 14, fontWeight: '700', color: '#1755B5', marginTop: 2 },
  templateCue: { fontSize: 12, lineHeight: 17, color: '#1E40AF', backgroundColor: '#EFF6FF',
    padding: 8, borderRadius: 9 },

  input: { minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: '#94A3B8', backgroundColor: '#F8FAFC',
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: '#0F172A' },
  textarea: { minHeight: 104 },
  aiStructBtn: { minHeight: 48, borderRadius: 12, backgroundColor: '#6D28D9', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  aiDraftBox: { padding: 12, borderRadius: 14, backgroundColor: '#FAF5FF', borderWidth: 1, borderColor: '#DDD6FE', gap: 8 },
  draftBtn: { minHeight: 48, borderRadius: 12, backgroundColor: '#FFFBEB', borderWidth: 1.5, borderColor: '#F59E0B',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  draftBtnText: { color: '#92400E', fontSize: 15, fontWeight: '700' },
  publishBtn: { minHeight: 50, borderRadius: 13, backgroundColor: '#087D73', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },

  okNotice: { padding: 12, borderRadius: 12, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0' },
  okNoticeText: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: '#065F46' },
  warnNotice: { padding: 12, borderRadius: 12, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FDE68A' },
  warnNoticeText: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: '#92400E' },
  errNotice: { padding: 12, borderRadius: 12, backgroundColor: '#FFF1F2', borderWidth: 1, borderColor: '#FECDD3', gap: 8 },
  errNoticeText: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: '#9F1239' },
  smallRetryBtn: { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#BE123C' },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(6,20,52,0.52)', justifyContent: 'center', alignItems: 'center', padding: 18 },
  modalCard: { width: '100%', maxWidth: 460, backgroundColor: '#FFFFFF', borderRadius: 22, padding: 20, gap: 11 },
  modalPreview: { padding: 12, borderRadius: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', gap: 6 },
  disabled: { opacity: 0.55 },
  dim: { opacity: 0.7 },
});
