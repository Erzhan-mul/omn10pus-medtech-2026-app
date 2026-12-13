import { useLocale } from './locale';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, AppState, BackHandler, Easing, Platform, Pressable, RefreshControl, ScrollView,
  StyleSheet, useWindowDimensions, View,
} from 'react-native';
import { Text } from './typography';
import { PressMotion } from './PressMotion';
import { ReceiptSignal, StageSignal } from './VisitSignals';
import { StudioHeader } from './StudioBackdrop';
import { PatientNav, type PatientTab } from './PatientNav';
import { useTheme, type Palette, shape } from './theme';
import { demoBookingReceipt, visitReference, type Api, type Appointment, type Catalog, type Clinic, type Slot } from '../api';
import {
  awaitingRead, groupVisits, matchesSelection, publishedNote, timingText, unresolvedSelections, visitsWithReceipts,
  type Period, type Receipt, type Selection,
} from '../visit-status';

type Screen = 'home' | 'schedule' | 'visits' | 'profile' | 'review';
const titles: Record<Screen, string> = {
  home: 'Главная', schedule: 'Запись на приём', visits: 'Мои приёмы', profile: 'Профиль', review: 'Проверьте запись',
};
type Notice = { kind: 'ok' | 'error'; text: string };

// The calendar must keep the clinic's day even when the phone is abroad.
const dayNames = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
function dateBadge(day: string) {
  return dayNames[new Date(day + 'T00:00:00Z').getUTCDay()] ?? '';
}

// An unknown or ambiguous clinic must never leak into the selected clinic's list.
function belongsTo(visit: Appointment, site: Clinic, data: Catalog) {
  if (visit.clinicId) return visit.clinicId === site.id;
  const slot = data.slots.find(s => s.id === visit.slotId);
  if (slot) return slot.clinicId === site.id;
  return visit.clinicName === site.name &&
    data.clinics.filter(c => c.name === site.name).length === 1;
}

function byDay(slots: Slot[]) {
  const days = new Map<string, Slot[]>();
  for (const slot of slots) {
    // Keep the clinic's own date/clock; a phone abroad must not move a visit.
    const day = slot.startsAt.slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(slot);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function Heading({ children, step }: { children: React.ReactNode; step?: number }) {
  const s = useStyles();
  return (
    <View style={s.headingRow}>
      {step != null && (
        <View style={s.number} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={s.numberText}>{step}</Text>
        </View>
      )}
      <Text accessibilityRole="header" style={s.heading}>{children}</Text>
    </View>
  );
}

function CalendarMark() {
  const s = useStyles();
  const { palette: p } = useTheme();
  const color = p.patient;
  return (
    <View style={[s.calendar, { borderColor: color }]} accessible={false}>
      <View style={[s.binding, { left: 3, backgroundColor: color }]} />
      <View style={[s.binding, { right: 3, backgroundColor: color }]} />
      <View style={[s.calendarRule, { backgroundColor: color }]} />
    </View>
  );
}

function Path({ period, ready, pulse, delay }: { period: Period; ready: boolean; pulse?: boolean; delay?: number }) {
  const { t } = useLocale();
  const s = useStyles();
  const steps = [
    { label: 'Учебная запись подтверждена', done: true },
    { label: timingText[period], done: false },
    { label: ready ? 'Заметка опубликована' : 'Опубликованных заметок пока нет', done: ready },
  ];
  return (
    <View style={s.path} accessible accessibilityLabel={t("Путь визита: ") + steps.map(x => t(x.label)).join('. ')}>
      <Text style={s.pathTitle}>{t("Путь визита")}</Text>
      {steps.map((step, index) => (
        <View key={step.label} style={s.step}>
          <View style={s.track} accessible={false}>
            {index < steps.length - 1 && <View style={s.connector} />}
            {index === 1 && period === 'upcoming' ? <StageSignal pulse={pulse} delay={delay} /> :
              <View style={[s.marker, index === 1 && s.clock, step.done && s.done]}>
                {step.done && <Text style={s.check}>✓</Text>}
                {index === 1 && <View style={s.pin} />}
              </View>}

          </View>
          <Text style={[s.stage, index === 1 && s.timing, step.done && s.activeText]}>{t(step.label)}</Text>
        </View>
      ))}
    </View>
  );
}

function VisitCard({ item, site, period, pulse, delay }: { item: Appointment; site: Clinic; period: Period; pulse?: boolean; delay?: number }) {
  const { t, visitTime, noteText } = useLocale();
  const s = useStyles();
  const note = publishedNote(item);
  const reference = visitReference(item.id);
  const [expanded, setExpanded] = useState(true);
  const noteTitle = period === 'upcoming' ? 'Заметка к предстоящему приёму'
    : period === 'past' ? 'Заметка из истории' : 'Заметка врача';
  return (
    <View style={s.card} testID={'patient-visit-' + item.id}>
      <View style={[s.spread, s.visitHeader]}>
        <Text style={s.date}>{period === 'undated' ? t("Время не уточнено") : visitTime(item.startsAt, item.slotLabel)}</Text>
        <Text style={s.id} selectable accessibilityLabel={t("Запись номер ") + reference + t(", филиал ") + t(site.name)}>
          № {reference}
        </Text>
      </View>
      <View style={s.detail}>
        <Text style={s.strong}>{t(item.serviceName)}</Text>
        <Text style={s.body}>{t(item.doctorName)}</Text>
        <Text style={s.caption}><Text style={s.branch}>{t(site.name)}</Text> · {t(site.address)}</Text>
      </View>
      <Path period={period} ready={!!note} pulse={pulse} delay={delay} />
      {note ? (
        <View style={s.published}>
          <Pressable testID={'patient-toggle-note-' + item.id} accessibilityRole="button"
            accessibilityLabel={t(noteTitle) + t(", запись ") + reference + (expanded ? t(". Скрыть") : t(". Открыть"))}
            aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
            style={({ pressed }) => [s.noteToggle, pressed && s.pressed]}>
            <Text style={s.resultTitle}>{t(noteTitle)}</Text>
            <Text style={s.link}>{expanded ? t("Скрыть") : t("Открыть")}</Text>
          </Pressable>
          {expanded && <Text style={s.result} selectable>{noteText(note)}</Text>}
          <Text style={s.disclosure}>{t("Демо-протокол · не отправлен в МИС")}</Text>
        </View>
      ) : (
        <Text style={s.next}>
          {period === 'upcoming' ? t("Сверьте время и адрес филиала. Заметка появится здесь после публикации.")
            : period === 'past' ? t("Нажмите «Обновить», чтобы проверить, появилась ли заметка.")
              : t("При уточнении времени назовите номер записи и филиал.")}
        </Text>
      )}
    </View>
  );
}

type PatientProps = {
  api: Api;
  name?: string;
  onBookingState?: (state: 'idle' | 'saving') => void;
};

export default function Patient({ api, name = 'Пациент', onBookingState }: PatientProps) {
  const { t, visitTime, dayLabel, errorText } = useLocale();
  const s = useStyles();
  const { palette: p, reduceMotion } = useTheme();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const request = useRef(0);
  const lock = useRef(false);
  const [data, setData] = useState<Catalog | null>(null);
  const [rows, setRows] = useState<Appointment[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const visits = visitsWithReceipts(rows, receipts);
  const [screen, setScreen] = useState<Screen>('home');
  const [siteId, setSite] = useState('');
  const [serviceId, setService] = useState('');
  const [slotId, setSlot] = useState('');
  const [dayId, setDay] = useState('');
  const [conflict, setConflict] = useState<Selection | null>(null);
  const { width } = useWindowDimensions();
  const [refreshing, setRefreshing] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const playedSignals = useRef(new Set<string>()).current;
  const [stale, setStale] = useState(false);
  const [asOf, setAsOf] = useState(Date.now);
  const [unresolved, setUnresolved] = useState<Selection[]>([]);

  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const open = (next: Screen) => {
    if (lock.current) return;
    if (!stale) setNotice(null);
    setConflict(null);
    setAsOf(Date.now());
    setScreen(next);
    setSlot('');
    top();
  };

  // Keep navigation and booking state separate from the visual transition.
  const tabOpacity = useRef(new Animated.Value(1)).current;
  const motion = useRef<Animated.CompositeAnimation | null>(null);
  const phase = useRef<'idle' | 'out' | 'layout' | 'in'>('idle');
  const pendingTab = useRef<PatientTab | null>(null);
  const shown = useRef(screen);
  const openTab = useRef(open);
  const [leavingTab, setLeavingTab] = useState(false);
  useLayoutEffect(() => { shown.current = screen; openTab.current = open; });

  function animateTab(toValue: number, duration: number, done: () => void) {
    const transition = Animated.timing(tabOpacity, {
      toValue, duration, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    motion.current = transition;
    transition.start(({ finished }) => {
      if (motion.current !== transition) return;
      motion.current = null;
      if (finished) done();
    });
  }

  function selectTab(next: PatientTab) {
    if (lock.current) return;
    if (reduceMotion) {
      openTab.current(next);
      return;
    }
    pendingTab.current = next;
    if (phase.current === 'out') return;
    motion.current?.stop();
    phase.current = 'out';
    setLeavingTab(true);
    animateTab(0, 90, () => {
      const target = pendingTab.current;
      pendingTab.current = null;
      setLeavingTab(false);
      if (!target || target === shown.current || lock.current) {
        phase.current = 'in';
        animateTab(1, 200, () => { phase.current = 'idle'; });
        return;
      }
      phase.current = 'layout';
      openTab.current(target);
    });
  }

  useLayoutEffect(() => {
    if (phase.current !== 'layout') return;
    phase.current = 'in';
    animateTab(1, 200, () => { phase.current = 'idle'; });
  }, [screen]);

  useEffect(() => {
    if (!reduceMotion) return;
    const target = pendingTab.current;
    pendingTab.current = null;
    phase.current = 'idle';
    motion.current?.stop();
    motion.current = null;
    tabOpacity.setValue(1);
    setLeavingTab(false);
    if (target && target !== shown.current && !lock.current) openTab.current(target);
  }, [reduceMotion, tabOpacity]);
  useEffect(() => () => {
    pendingTab.current = null;
    motion.current?.stop();
  }, []);

  const refresh = useCallback(async (message: Notice | null = null) => {
    if (lock.current) return;
    const n = ++request.current;
    setRefreshing(true);
    setNotice(message);
    try {
      const [catalog, mine] = await Promise.all([api.catalog(), api.appointments()]);
      if (n !== request.current) return;
      setAsOf(Date.now());
      setData(catalog);
      setRows(mine.appointments);
      setReceipts(previous => awaitingRead(previous, mine.appointments));
      setUnresolved(previous => unresolvedSelections(previous, mine.appointments));
      setStale(false);
    } catch (error) {
      if (n === request.current) {
        setStale(true);
        if (error instanceof Error && /Сессия истекла|недоступно для этой роли/.test(error.message)) {
          setData(null);
          setRows([]);
          setReceipts([]);
          setUnresolved([]);
          setDay('');
          setConflict(null);
          setScreen('schedule');
          setSlot('');
          setNotice({ kind: 'error', text: 'Нет доступа. Нажмите «Сменить роль» и войдите снова.' });
          return;
        }
        setNotice({ kind: 'error', text: (message ? message.text + ' ' : '') +
          'Не удалось обновить данные. Проверьте соединение и нажмите «Обновить».' });
      }
    } finally {
      if (n === request.current) setRefreshing(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    return () => { request.current += 1; sub.remove(); };
  }, [refresh]);

  useEffect(() => {
    if (screen !== 'review') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!lock.current) { setSlot(''); setScreen('schedule'); top(); }
      return true;
    });
    return () => sub.remove();
  }, [screen]);

  const sites = data?.clinics ?? [];
  const site: Clinic | undefined = sites.find(c => c.id === siteId) ?? sites[0];
  const siteSlots = data?.slots.filter(x => x.clinicId === site?.id) ?? [];
  const services = data?.services.filter(v => siteSlots.some(x => x.serviceId === v.id)) ?? [];
  const service = services.find(v => v.id === serviceId) ?? services[0];
  const checking = unresolved.filter(choice => choice.site.id === site?.id);
  const slots = siteSlots.filter(x => x.serviceId === service?.id && x.available &&
    x.id !== conflict?.slot.id &&
    !checking.some(choice => choice.slot.id === x.id) &&
    !visits.some(a => a.slotId === x.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const selected = slots.find(x => x.id === slotId);
  const days = byDay(slots);
  const currentDay = days.find(([day]) => day === dayId) ?? days[0];
  const currentSlots = currentDay?.[1] ?? [];
  const alternative = conflict && conflict.site.id === site?.id && conflict.service.id === service?.id
    ? [...slots].sort((a, b) => {
        const target = Date.parse(conflict.slot.startsAt);
        return Math.abs(Date.parse(a.startsAt) - target) - Math.abs(Date.parse(b.startsAt) - target);
      })[0] : undefined;
  const mine = data && site ? visits.filter(v => belongsTo(v, site, data)) : [];
  const { upcoming, past, undated } = groupVisits(mine, asOf);
  const nextStart = upcoming[0]?.startsAt;
  useEffect(() => {
    if ((screen !== 'visits' && screen !== 'home') || !nextStart) return;
    // Advance the visible group at the start time, without polling the network.
    const delay = Math.max(1, Math.min(86_400_000, Date.parse(nextStart) - Date.now()));
    const timer = setTimeout(() => setAsOf(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [screen, nextStart, asOf]);
  const review = screen === 'review';
  const busy = sending || refreshing;

  function chooseTime(slot: Slot) {
    if (busy || stale || lock.current) return;
    setDay(slot.startsAt.slice(0, 10));
    setSlot(slot.id);
    setNotice(null);
    setScreen('review');
    top();
  }

  async function confirm() {
    if (!selected || !site || !service || lock.current || stale || busy) return;
    lock.current = true;
    onBookingState?.('saving');
    setSending(true);
    setNotice(null);
    const n = ++request.current;
    const choice = { slot: selected, site, service };
    let result: Notice | null = null;
    let occupied = false;
    try {
      const { appointment } = await api.book(selected.id);
      if (n !== request.current) return;
      if (appointment.status !== 'booked' || !matchesSelection(appointment, choice)) {
        throw new Error('unexpected booking response');
      }
      setReceipts(previous => [{ choice, appointment }, ...previous]);
      result = { kind: 'ok', text: demoBookingReceipt(api.demoMode, appointment) };
    } catch (error) {
      if (n !== request.current) return;
      // A lost response is ambiguous: reconcile by reading, never replay the POST.
      occupied = error instanceof Error && error.message.startsWith('Время уже занято');
      if (occupied) {
        setConflict(choice);
        result = { kind: 'error', text: 'Это время уже занято. Филиал и услуга сохранены.' };
      } else {
        // A stale catalog read must not make this slot bookable again in this session.
        setUnresolved(previous => [...previous, choice]);
      }
    } finally {
      lock.current = false;
      if (n === request.current) {
        setSending(false);
        onBookingState?.('idle');
      }
    }
    setSlot('');
    if (!occupied) setConflict(null);
    setScreen(occupied ? 'schedule' : 'visits');
    top();
    void refresh(result);
  }

  return (
    <>
      <Animated.View testID="patient-tab-content" pointerEvents={leavingTab ? "none" : "auto"} style={[s.page, { opacity: tabOpacity }]}>
      <ScrollView ref={scroll} style={s.page} contentContainerStyle={[s.content, width < 370 && s.narrow]}
        refreshControl={<RefreshControl refreshing={refreshing && !!data} tintColor={p.patient}
          enabled={!sending} onRefresh={() => void refresh()} />}>
        <StudioHeader role="patient" title={t(titles[screen])} scene={screen}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("Обновить данные")}
            accessibilityState={{ disabled: busy, busy: refreshing }} disabled={busy}
            testID="patient-refresh" onPress={() => void refresh()} style={({pressed}) => [s.refreshIcon, pressed && s.pressed]}>
            {refreshing ? <ActivityIndicator size="small" color={p.patient} /> : (
              <View style={s.refreshCircle} accessible={false}><View style={s.refreshArrow} /></View>
            )}
          </Pressable>
        </StudioHeader>
        {notice && (
          <View accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={[s.message, notice.kind === 'error' && s.failure]}>
            {notice.kind === 'ok' && (
              <ReceiptSignal key={notice.text} id={notice.text} played={playedSignals} />
            )}
            <Text style={notice.kind === 'ok' ? s.receipt : s.error}>{errorText(notice.text)}</Text>
          </View>
        )}
        {screen === 'schedule' && !busy && !stale && alternative && (
          <Pressable accessibilityRole="button" testID="patient-next-slot"
            accessibilityLabel={t("Другое время: ") + visitTime(alternative.startsAt, alternative.label) + ', ' + t(alternative.doctorName)}
            onPress={() => chooseTime(alternative)}
            style={({pressed}) => [s.suggestion, pressed && s.pressed]}>
            <View style={s.grow}>
              <Text style={s.tag}>{t("Ближайшее свободное время")}</Text>
              <Text style={s.strong}>{visitTime(alternative.startsAt, alternative.label)}</Text>
              <Text style={s.body}>{t(alternative.doctorName)}</Text>
            </View>
            <View style={s.chevron} />
          </Pressable>
        )}
        {!review && !refreshing && !stale && receipts.some(r => r.choice.site.id === site?.id) && (
          <Text style={s.advisory} testID="patient-syncing" accessibilityLiveRegion="polite">{t("Квитанция получена, но список на демостенде ещё не обновился. Не повторяйте запись. Нажмите «Обновить».")}</Text>
        )}
        {!review && !refreshing && checking.map(({ slot, service: requested }) => (
          <View key={slot.id} accessibilityRole="alert" style={[s.message, s.warning]} testID="patient-unconfirmed">
            <Text style={s.warningText}>{t("Статус записи неизвестен:")} {t(requested.name)}, {visitTime(slot.startsAt, slot.label)}{t(". Не отправляйте её повторно. Нажмите «Обновить», чтобы проверить список приёмов.")}</Text>
          </View>
        ))}
        {!data && refreshing && <ActivityIndicator size="large" color={p.patient} accessibilityLabel={t("Загрузка расписания")} />}
        {data && !site && <Text style={s.body}>{t("Доступных клиник пока нет.")}</Text>}
        {screen === 'home' && site && (
          <View style={s.home} testID="patient-home">
            <View style={s.ticket}>
              <View style={s.ticketTop}>
                <View pointerEvents="none" accessible={false} accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants" style={s.ticketArtwork}>
                  <View style={s.ticketRing} /><View style={[s.ticketRing, s.ticketRingInner]} />
                  <View style={s.ticketStar} />
                </View>
                <Text style={s.ticketLabel}>{t("БЛИЖАЙШИЙ ПРИЁМ")}</Text>
                {upcoming[0] ? (
                  <View style={s.ticketCopy}>
                    <Text style={s.ticketTitle}>{visitTime(upcoming[0].startsAt, upcoming[0].slotLabel)}</Text>
                    <Text style={s.ticketBody}>{t(upcoming[0].serviceName)}</Text>
                    <Text style={s.ticketMuted}>{t(upcoming[0].doctorName)}</Text>
                  </View>
                ) : (
                  <View style={s.ticketCopy}>
                    <Text style={s.ticketTitle}>{t("Приёмов пока нет")}</Text>
                    <Text style={s.ticketMuted}>
                      {checking.length ? t("Ждём подтверждения записи. Обновите список приёмов.")
                        : t("Можно выбрать удобное время в этом филиале.")}
                    </Text>
                  </View>
                )}
              </View>
              <View style={s.ticketFoot}>
                <View style={s.branchStatus} accessible={false} />
                <View style={s.grow}>
                  <Text style={s.strong}>{t(site.name)}</Text>
                  <Text style={s.caption}>{t(site.address)}</Text>
                </View>
              </View>
            </View>
            <Pressable testID="patient-home-schedule" accessibilityRole="button" disabled={busy || stale}
              onPress={() => open('schedule')}
              style={({pressed}) => [s.cta, (busy || stale) && s.disabled, pressed && s.pressed]}>
              <Text style={s.ctaText}>{upcoming.length ? t("Записаться ещё") : t("Выбрать время")}</Text>
            </Pressable>
            <Pressable testID="patient-home-visits" accessibilityRole="button" disabled={busy}
              onPress={() => open('visits')}
              style={({pressed}) => [s.shortcut, busy && s.disabled, pressed && s.pressed]}>
              <View style={s.grow}>
                <Text style={s.strong}>{t("Мои приёмы")}</Text>
                <Text style={s.caption}>{t("Записи, история и заметки врача")}</Text>
              </View>
              <View style={s.chevron} />
            </Pressable>
          </View>
        )}
        {screen === 'profile' && data && (
          <View style={s.home} testID="patient-profile">
            <View style={s.card}>
              <View style={s.profileRow}>
                <View style={s.avatar} accessible={false}>
                  <Text style={s.initial}>{name.trim().charAt(0).toUpperCase() || t("П")}</Text>
                </View>
                <View style={s.grow}>
                  <Text style={s.strong}>{t(name)}</Text>
                  <Text style={s.caption}>{t("Демо-профиль пациента")}</Text>
                </View>
              </View>
              <View style={s.divider} />
              {site && (
                <View style={s.detail}>
                  <Text style={s.caption}>{t("Выбранный филиал")}</Text>
                  <Text style={s.strong}>{t(site.name)}</Text>
                  <Text style={s.body}>{t(site.address)}</Text>
                </View>
              )}
              <View style={s.detail}>
                <Text style={s.caption}>{t("Где хранятся записи")}</Text>
                <Text style={s.strong}>{api.demoMode === 'offline' ? t("На этом устройстве") : t("На общем демостенде")}</Text>
                <Text style={s.body}>
                  {api.demoMode === 'offline'
                    ? t("После перезапуска приложения локальные записи сбросятся.")
                    : t("Для обновления записей нужно подключение к демостенду.")}
                </Text>
              </View>
            </View>
            <Text style={s.advice}>{t("Все данные вымышленные. Записи и протоколы не отправляются в МИС MyDoc.")}</Text>
            <Pressable testID="patient-profile-visits" accessibilityRole="button" disabled={busy}
              onPress={() => open('visits')}
              style={({pressed}) => [s.shortcut, busy && s.disabled, pressed && s.pressed]}>
              <Text style={[s.strong, s.grow]}>{t("Приёмы и история")}</Text>
              <View style={s.chevron} />
            </Pressable>
          </View>
        )}
        {site && (screen === 'schedule' || screen === 'visits') && (
          <View style={s.section}>
            <Heading step={screen === 'schedule' ? 1 : undefined}>{t("Филиал")}</Heading>
            <View style={s.flow}>
              {sites.map(c => {
                const active = site.id === c.id;
                return (
                  <Pressable key={c.id} accessibilityRole="radio" accessibilityState={{ checked: active }}
                    accessibilityLabel={t(c.name) + ', ' + t(c.address)} testID={'patient-clinic-' + c.id}
                    disabled={busy}
                    onPress={() => {
                      if (active || lock.current) return;
                      setSite(c.id); setService(''); setSlot(''); setDay(''); setConflict(null);
                      if (!stale) setNotice(null);
                      void refresh();
                    }}
                    style={({ pressed }) => [s.clinic, active && s.chosen, pressed && s.pressed]}>
                    <View style={s.branchLine}>
                      <Text style={[s.strong, s.grow, active && s.selectedText]}>{t(c.name.replace(/ · демо$/u, ''))}</Text>
                      <View style={[s.radio, active && s.radioActive]} accessible={false}>
                        {active && <View style={s.radioDot} />}
                      </View>
                    </View>
                    <Text style={s.caption}>{t(c.address)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
        {site && screen === 'schedule' && (
          <>
            <View style={s.section}>
              <Heading step={2}>{t("Услуга")}</Heading>
              <View style={s.flow}>
                {services.map(v => (
                  <Pressable key={v.id} accessibilityRole="radio"
                    accessibilityState={{ checked: service?.id === v.id }} testID={'patient-service-' + v.id}
                    disabled={sending}
                    onPress={() => { setService(v.id); setSlot(''); setDay(''); setConflict(null); if (!stale) setNotice(null); }}
                    style={({ pressed }) => [s.option, service?.id === v.id && s.chosen, pressed && s.pressed]}>
                    <View style={[s.radio, service?.id === v.id && s.radioActive]} accessible={false}>
                      {service?.id === v.id && <View style={s.radioDot} />}
                    </View>
                    <Text style={[s.optionText, service?.id === v.id && s.selectedText]}>{t(v.name)}</Text>
                  </Pressable>
                ))}
              </View>
              {!services.length && <Text style={s.body}>{t("Для этого филиала нет расписания.")}</Text>}
            </View>
            {!!service && (
              <View style={s.section}>
                <View style={s.spread}>
                  <Heading step={3}>{t("Дата и время")}</Heading>
                  <Text style={s.caption}>UTC+5</Text>
                </View>
                {!slots.length && <Text style={s.body}>{t("Нет свободного времени. Выберите другую услугу или филиал.")}</Text>}
                {!!currentDay && (
                  <>
                    <View style={s.flow}>
                      {days.map(([day, group]) => {
                        const active = currentDay[0] === day;
                        const label = dayLabel(day, group[0].label.split('·')[0].trim() || day);
                        return (
                          <PressMotion key={day} contentStyle={s.dateMotion} selected={active} accessibilityRole="radio" aria-checked={active} accessibilityState={{ checked: active }}
                            disabled={sending} testID={'patient-day-' + day}
                            accessibilityLabel={t(dateBadge(day)) + ', ' + label}
                            onPress={() => setDay(day)}
                            style={({pressed}) => [s.day, active && s.dayActive, pressed && (active ? s.activePress : s.datePress)]}>
                            <Text style={[s.weekday, active && s.white]}>{t(dateBadge(day))}</Text>
                            <Text style={[s.dayNumber, active && s.white]}>{label}</Text>
                          </PressMotion>
                        );
                      })}
                    </View>
                    <View style={s.slotList}>
                      {currentSlots.map((slot,index) => (
                        <PressMotion key={slot.id} contentStyle={s.timeMotion} accessibilityRole="button" disabled={busy || stale}
                          accessibilityLabel={t(slot.doctorName) + ', ' + visitTime(slot.startsAt, slot.label)}
                          accessibilityHint={t("Открыть подтверждение записи")} testID={'patient-slot-' + slot.id}
                          onPress={() => chooseTime(slot)}
                          style={({pressed}) => [s.time, index > 0 && s.separator,
                            (busy || stale) && s.disabled, pressed && s.selectedRow]}>
                          <Text style={s.timeText}>{slot.startsAt.slice(11, 16)}</Text>
                          <Text style={s.clinician}>{t(slot.doctorName)}</Text>
                          <View style={s.chevron} accessible={false} />
                        </PressMotion>
                      ))}
                    </View>
                  </>
                )}
              </View>
            )}
          </>
        )}
        {review && (
          <View style={s.section}>
            {selected && site && service ? (
              <>
                <View style={s.reviewCard}>
                  <View style={s.reviewHeader}>
                    <CalendarMark />
                    <Text style={s.reviewDate}>{visitTime(selected.startsAt, selected.label)}</Text>
                  </View>
                  <View style={s.reviewDetails}>
                    <View style={s.detail}>
                      <Text style={s.caption}>{t("Услуга и врач")}</Text>
                      <Text style={s.strong}>{t(service.name)}</Text>
                      <Text style={s.body}>{t(selected.doctorName)}</Text>
                    </View>
                    <View style={s.divider} />
                    <View style={s.detail}>
                      <Text style={s.caption}>{t("Куда прийти")}</Text>
                      <Text style={s.strong}>{t(site.name)}</Text>
                      <Text style={s.body}>{t(site.address)}</Text>
                    </View>
                  </View>
                </View>
                <Text style={site.id === 'south' ? s.advisory : s.advice}>{t("Это учебная запись. В МИС MyDoc она не отправится.")}{site.id === 'south' && t(" Врач из демо видит только записи филиала «Север». Для показа обеих ролей выберите «Север».")}
                </Text>
                <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || stale, busy: sending }}
                  disabled={busy || stale} onPress={() => void confirm()} testID="patient-confirm"
                  style={({ pressed }) => [s.cta, (busy || stale) && s.disabled, pressed && s.pressed]}>
                  {sending && <ActivityIndicator size="small" color="white" />}
                  <Text style={s.ctaText}>{sending ? t("Подтверждаем…") : t("Подтвердить запись")}</Text>
                </Pressable>
              </>
            ) : (
              <View style={s.card}>
                <Text style={s.body}>{t("Окно больше недоступно. Выберите другое время.")}</Text>
                {!!slots[0] && !busy && !stale && (
                  <Pressable accessibilityRole="button" testID="patient-reselect" onPress={() => chooseTime(slots[0])}
                    style={({pressed}) => [s.suggestion, pressed && s.pressed]}>
                    <View style={s.grow}>
                      <Text style={s.tag}>{t("Свободное время")}</Text>
                      <Text style={s.strong}>{visitTime(slots[0].startsAt, slots[0].label)}</Text>
                      <Text style={s.body}>{t(slots[0].doctorName)}</Text>
                    </View>
                    <View style={s.chevron} />
                  </Pressable>
                )}
              </View>
            )}
            <Pressable accessibilityRole="button" disabled={sending} onPress={() => open('schedule')}
              style={s.back} testID="patient-change-time">
              <Text style={s.link}>{t("Изменить выбор")}</Text>
            </Pressable>
          </View>
        )}
        {site && screen === 'visits' && (
          <>
            <View style={s.section} testID="patient-upcoming">
              <Heading>{t("Предстоящие приёмы")}</Heading>
              {!upcoming.length && (
                <View style={s.card}>
                  <Text style={s.body}>{t("В этой клинике пока нет предстоящих приёмов.")}</Text>
                  <Pressable accessibilityRole="button" style={s.refresh} onPress={() => open('schedule')}>
                    <Text style={s.link}>{t("Выбрать время")}</Text>
                  </Pressable>
                </View>
              )}
              {upcoming.map((v, i) => <VisitCard key={v.id} item={v} site={site} period="upcoming"
                pulse={i === 0} delay={notice?.kind === 'ok' ? 1100 : 210} />)}
            </View>
            {!!undated.length && (
              <View style={s.section} testID="patient-undated">
                <Heading>{t("Время требует уточнения")}</Heading>
                {undated.map(v => <VisitCard key={v.id} item={v} site={site} period="undated" />)}
              </View>
            )}
            <View style={s.section} testID="patient-history">
              <Heading>{t("История записей")}</Heading>
              {!past.length && <Text style={s.body}>{t("В этой клинике пока нет прошлых записей.")}</Text>}
              {past.map(v => <VisitCard key={v.id} item={v} site={site} period="past" />)}
            </View>
            {(site.bonusPoints != null || site.balanceDueKzt != null) && (
              <View style={s.section}>
                <Heading>{t("Расчёты ·")} {t(site.name)}</Heading>
                <View style={s.card}>
                  {site.bonusPoints != null && (
                    <View style={s.spread}><Text style={s.body}>{t("Бонусы")}</Text>
                      <Text style={s.strong}>{site.bonusPoints}</Text></View>
                  )}
                  {site.balanceDueKzt != null && (
                    <View style={s.spread}><Text style={s.body}>{t("К оплате")}</Text>
                      <Text style={s.strong}>{site.balanceDueKzt.toLocaleString('ru-RU')} ₸</Text></View>
                  )}
                  <Text style={s.caption}>{t("Демо-баланс этого филиала. Оплата не подключена.")}</Text>
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
      </Animated.View>
      <PatientNav active={screen === 'review' ? 'schedule' : screen} onSelect={selectTab} disabled={busy || review} />
    </>
  );
}

const makeStyles = (p: Palette, dark: boolean) => StyleSheet.create({
  page: { flex: 1, backgroundColor: p.canvas },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 20,
    paddingTop: 12, paddingBottom: 34, gap: 16 },
  narrow: { paddingHorizontal: 14 },
  spread: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  section: { gap: 10 },
  detail: { gap: 3 },
  flow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  grow: { flex: 1, minWidth: 0 },

  title: { flex: 1, fontSize: 28, lineHeight: 35, fontWeight: '700', color: p.heading, letterSpacing: -0.7 },
  refresh: { minHeight: 50, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12,
    backgroundColor: p.patientTint, borderRadius: shape.button },
  refreshIcon: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center',
    backgroundColor: p.surface, borderRadius: shape.button, borderColor: p.line, borderWidth: 1 },
  refreshCircle: { width: 18, height: 18, borderRadius: 9, borderColor: p.patient, borderWidth: 2,
    borderRightColor: 'transparent', transform: [{ rotate: '20deg' }] },
  refreshArrow: { position: 'absolute', right: -2, top: -3, width: 7, height: 7,
    borderRightWidth: 2, borderBottomWidth: 2, borderColor: p.patient },
  link: { fontSize: 15, lineHeight: 22, fontWeight: '600', color: p.patient },
  home: { gap: 12 },
  ticket: { overflow: 'hidden', borderRadius: 28, borderColor: p.line, borderWidth: 1, backgroundColor: p.surface },
  ticketTop: { position: 'relative', overflow: 'hidden', minHeight: 148, padding: 18, gap: 8, backgroundColor: dark ? '#2D2945' : '#151F3C' },
  ticketArtwork: { position: 'absolute', right: -55, top: -46, width: 218, height: 238 },
  ticketRing: { position: 'absolute', top: 18, right: 12, width: 164, height: 203, borderRadius: 108,
    borderWidth: 1, borderColor: 'rgba(214,225,255,0.14)', transform: [{ rotate: '29deg' }] },
  ticketRingInner: { top: 32, right: 26, width: 136, height: 175, borderColor: 'rgba(246,195,224,0.15)' },
  ticketStar: { position: 'absolute', right: 105, top: 67, borderRadius: 3, width: 6, height: 6, backgroundColor: '#EEBBD9' },
  ticketLabel: { color: '#F6C3E0', fontSize: 10, lineHeight: 16, fontWeight: '700', letterSpacing: 1.1 },
  ticketCopy: { width: '88%', gap: 5 },
  ticketTitle: { color: '#FFFFFF', fontSize: 25, lineHeight: 30, fontWeight: '700', letterSpacing: -0.65 },
  ticketBody: { color: '#FFFFFF', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  ticketMuted: { color: '#D7E0F7', fontSize: 14, lineHeight: 20, fontWeight: '500' },
  ticketFoot: { paddingHorizontal: 17, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', gap: 10 },
  branchStatus: { width: 9, height: 9, borderRadius: 5, backgroundColor: p.patient },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: p.patientTint,
    alignItems: 'center', justifyContent: 'center' },
  initial: { color: p.patient, fontWeight: '700', fontSize: 21, lineHeight: 26 },
  shortcut: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, padding: 16,
    backgroundColor: p.surface, borderWidth: 1, borderColor: p.line, borderRadius: shape.button,
    boxShadow: '0px 2px 10px rgba(25,32,62,0.045)' },
  white: { color: p.onFill },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { fontSize: 20, lineHeight: 26, color: p.heading, fontWeight: '700', letterSpacing: -0.35, flexShrink: 1 },
  number: { minWidth: 24, minHeight: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 5, backgroundColor: p.patientTint },
  numberText: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: p.patient, fontVariant: ['tabular-nums'] },
  clinic: { flexGrow: 1, flexBasis: 132, minHeight: 79, gap: 5, padding: 13,
    backgroundColor: p.surface, borderRadius: shape.button, borderColor: p.line, borderWidth: 1.5 },
  branchLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  radio: { width: 17, height: 17, borderRadius: 9, borderWidth: 1.5, borderColor: p.muted,
    alignItems: 'center', justifyContent: 'center', backgroundColor: p.surface },
  radioActive: { borderColor: p.patient },
  radioDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: p.patient },
  option: { flexDirection: 'row', flexGrow: 1, flexBasis: 164, alignItems: 'center',
    gap: 8, minHeight: 54, paddingVertical: 9, paddingHorizontal: 10,
    backgroundColor: p.surface, borderRadius: shape.button, borderColor: p.line, borderWidth: 1.5 },
  optionText: { flex: 1, minWidth: 0, color: p.heading, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  chosen: { borderColor: p.patient, backgroundColor: p.patientTint, boxShadow: '0px 2px 8px rgba(125,10,65,0.11)' },
  activeText: { color: p.success },
  selectedText: { color: p.patient, fontWeight: '700' },
  card: { borderColor: p.line, borderWidth: 1, backgroundColor: p.surface, padding: 16,
    borderRadius: shape.card, gap: 10 },
  calendar: { width: 20, height: 18, borderWidth: 1.7, borderRadius: 4, marginTop: 2 },
  binding: { position: 'absolute', top: -4, height: 5, width: 2, borderRadius: 1 },
  calendarRule: { position: 'absolute', height: 1.5, top: 3.5, left: 0, right: 0 },
  day: { flexGrow: 1, flexBasis: 81, minHeight: 64, alignItems: 'center', justifyContent: 'center',
    borderRadius: shape.button, paddingHorizontal: 7, paddingVertical: 8, gap: 1,
    backgroundColor: p.surface, borderColor: p.line, borderWidth: 1 },
  dayActive: { backgroundColor: p.filledPatient, borderColor: p.filledPatient },
  dateMotion: { alignItems: 'center', gap: 1 },
  datePress: { backgroundColor: p.patientTint, borderColor: p.patient },
  activePress: { opacity: 0.82 },
  weekday: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  dayNumber: { color: p.heading, fontSize: 16, lineHeight: 21, fontWeight: '700', textAlign: 'center' },
  slotList: { backgroundColor: p.surface, borderColor: p.line, borderWidth: 1, overflow: 'hidden',
    borderRadius: shape.card },
  time: { minHeight: 64, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  timeMotion: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  separator: { borderTopWidth: 1, borderTopColor: p.line },
  timeText: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: p.heading, fontVariant: ['tabular-nums'] },
  clinician: { flex: 1, color: p.muted, fontSize: 15, lineHeight: 22, fontWeight: '400' },
  chevron: { width: 9, height: 9, borderColor: p.patient, borderTopWidth: 2, borderRightWidth: 2,
    marginRight: 4, transform: [{ rotate: '45deg' }] },
  suggestion: { backgroundColor: p.patientTint, borderRadius: shape.button, gap: 8,
    flexDirection: 'row', alignItems: 'center', padding: 14, minHeight: 50 },
  tag: { color: p.patient, fontSize: 13, lineHeight: 19, fontWeight: '600', marginBottom: 4 },
  selectedRow: { backgroundColor: p.patientTint },

  reviewCard: { borderRadius: shape.card, backgroundColor: p.surface, borderWidth: 1,
    borderColor: p.line, overflow: 'hidden' },
  reviewHeader: { flexDirection: 'row', alignItems: 'center', padding: 18, backgroundColor: p.review, gap: 12 },
  reviewDate: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: p.heading, flexShrink: 1, letterSpacing: -0.3,
    fontVariant: ['tabular-nums'] },
  reviewDetails: { padding: 18, gap: 14 },
  divider: { height: 1, backgroundColor: p.line },
  advisory: { color: p.warning, backgroundColor: p.warningTint, fontSize: 15, lineHeight: 22, padding: 14,
    borderRadius: shape.button, overflow: 'hidden' },
  advice: { color: p.muted, fontSize: 13, lineHeight: 19, paddingHorizontal: 4 },
  cta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 50, backgroundColor: p.filledPatient, borderRadius: shape.button, padding: 13, marginTop: 3, boxShadow: '0px 4px 12px rgba(145,0,77,0.19)' },
  ctaText: { color: p.onFill, textAlign: 'center', fontSize: 16, lineHeight: 21, fontWeight: '600', flexShrink: 1 },
  back: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  message: { padding: 14, borderRadius: shape.button, backgroundColor: p.successTint,
    flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  receipt: { flex: 1, color: p.success, fontWeight: '600', fontSize: 15, lineHeight: 22 },
  warning: { backgroundColor: p.warningTint },
  warningText: { flex: 1, color: p.warning, fontSize: 15, lineHeight: 22, fontWeight: '600' },
  failure: { backgroundColor: p.errorTint },
  error: { flex: 1, color: p.error, fontSize: 15, lineHeight: 22, fontWeight: '600' },

  visitHeader: { borderBottomWidth: 1, borderBottomColor: p.line, paddingBottom: 10 },
  date: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: p.heading, letterSpacing: -0.3,
    flexShrink: 1, fontVariant: ['tabular-nums'] },
  strong: { fontSize: 16, lineHeight: 21, fontWeight: '600', color: p.heading },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400', color: p.body },
  caption: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  id: { color: p.heading, fontSize: 13, lineHeight: 19, fontWeight: '600', flexShrink: 1,
    backgroundColor: p.canvas, borderRadius: shape.input, paddingHorizontal: 9, paddingVertical: 4,
    overflow: 'hidden', fontVariant: ['tabular-nums'] },
  branch: { color: p.patient, fontWeight: '600' },
  published: { backgroundColor: p.successTint, paddingHorizontal: 14, paddingTop: 4,
    paddingBottom: 12, borderRadius: shape.button, gap: 8, marginTop: 4 },
  path: { marginTop: 4 },
  pathTitle: { color: p.heading, fontWeight: '600', fontSize: 16, lineHeight: 21, marginBottom: 8 },
  step: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
  track: { width: 16 },
  connector: { position: 'absolute', left: 7, width: 2, top: 15, bottom: -3, backgroundColor: p.line },
  marker: { marginTop: 2, width: 16, height: 16, borderRadius: 8, borderWidth: 1.5,
    backgroundColor: p.surface, borderColor: p.muted, alignItems: 'center', justifyContent: 'center' },
  clock: { borderColor: p.patient },
  pin: { width: 6, height: 6, borderRadius: 3, backgroundColor: p.patient },
  done: { backgroundColor: p.success, borderColor: p.success },
  check: { color: p.onFill, fontSize: 11, lineHeight: 13, fontWeight: '700' },
  stage: { flex: 1, color: p.muted, fontSize: 14, lineHeight: 20, paddingBottom: 6 },
  timing: { color: p.heading, fontWeight: '600' },
  next: { color: p.muted, fontSize: 14, lineHeight: 20, borderTopWidth: 1, borderTopColor: p.line, paddingTop: 10 },
  noteToggle: { minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    justifyContent: 'space-between', paddingVertical: 6, gap: 8 },
  resultTitle: { color: p.success, fontWeight: '600', fontSize: 16, lineHeight: 21,
    flexGrow: 1, flexBasis: 136, flexShrink: 1 },
  result: { color: p.body, fontSize: 15, lineHeight: 22 },
  disclosure: { color: p.muted, fontSize: 13, lineHeight: 19, borderTopWidth: 1,
    borderTopColor: p.line, paddingTop: 8 },
  pressed: { opacity: 0.74 },
  disabled: { opacity: 0.58 },
});

const sheets = new WeakMap<Palette, ReturnType<typeof makeStyles>>();
function useStyles() {
  const { palette, dark } = useTheme();
  const cached = sheets.get(palette);
  if (cached) return cached;
  const created = makeStyles(palette, dark);
  sheets.set(palette, created);
  return created;
}
