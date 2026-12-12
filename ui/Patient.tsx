import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, BackHandler, Modal, Pressable, RefreshControl, ScrollView,
  StyleSheet, useWindowDimensions, View,
} from 'react-native';
import { Text } from './typography';
import { StudioHeader } from './StudioBackdrop';
import { PatientNav } from './PatientNav';
import { isSample, ProtocolFields, PublishedDocument } from './Protocol';
import { palette as p, shape } from './theme';
import { demoBookingReceipt, visitReference, type Api, type Appointment, type Catalog, type Clinic, type Slot } from '../api';
import {
  awaitingRead, groupVisits, matchesSelection, publishedNote, timingText, unresolvedSelections, visitsWithReceipts,
  type Period, type Receipt, type Selection,
} from '../visit-status';

type Screen = 'home' | 'schedule' | 'visits' | 'profile' | 'review';
const titles: Record<Screen, string> = {
  home: 'Главная', schedule: 'Запись на приём', visits: 'Мои приёмы', profile: 'Профиль', review: 'Проверьте запись',
};
type Notice = { kind: 'ok'; text: string; visitId: string } | { kind: 'error'; text: string };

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
  const color = p.patient;
  return (
    <View style={[s.calendar, { borderColor: color }]} accessible={false}>
      <View style={[s.binding, { left: 3, backgroundColor: color }]} />
      <View style={[s.binding, { right: 3, backgroundColor: color }]} />
      <View style={[s.calendarRule, { backgroundColor: color }]} />
    </View>
  );
}

function Path({ period, ready }: { period: Period; ready: boolean }) {
  const steps = [
    { label: 'Учебная запись подтверждена', done: true },
    { label: period === 'upcoming' ? 'Приём запланирован · UTC+5' : timingText[period], done: false },
    { label: ready ? 'Заметка опубликована' : 'Заметки врача пока нет', done: ready },
  ];
  return (
    <View style={s.path} accessible accessibilityLabel={'Путь визита: ' + steps.map(x => x.label).join('. ')}>
      <Text style={s.pathTitle}>Путь визита</Text>
      {steps.map((step, index) => (
        <View key={step.label} style={s.step}>
          <View style={s.track} accessible={false}>
            {index < steps.length - 1 && <View style={s.connector} />}
            <View style={[s.marker, index === 1 && s.clock, step.done && s.done]}>
              {step.done && <Text style={s.check}>✓</Text>}
              {index === 1 && <View style={s.pin} />}
            </View>
          </View>
          <Text style={[s.stage, index === 1 && s.timing, step.done && s.activeText]}>{step.label}</Text>
        </View>
      ))}
    </View>
  );
}

function Documents({ visits, busy, compact = false }: { visits: Appointment[]; busy: boolean; compact?: boolean }) {
  const [section, setSection] = useState<'sample' | 'notes' | null>(null);
  const published = visits.filter(v => publishedNote(v) !== null);
  const sample = published.find(isSample);
  const notes = published.filter(v => !isSample(v));
  if (!published.length) return null;
  const sourceLabel = notes.length ? 'От врача: ' + notes.length : 'Образец';
  const showSample = !!sample && (section === 'sample' || !notes.length);
  const close = () => setSection(null);
  return (
    <>
      <Pressable testID="patient-documents" accessibilityRole="button" disabled={busy}
        accessibilityLabel={compact ? 'Документы. ' + (notes.length ? 'Заметок врача: ' + notes.length : 'Образец из истории') : undefined}
        accessibilityHint="Открыть опубликованные документы выбранного филиала"
        style={({ pressed }) => [s.documentsLink, compact && s.compactDocuments, pressed && s.pressed]}
        onPress={() => setSection(notes.length ? 'notes' : 'sample')}>
        <View style={s.paper} accessible={false}>
          <View style={s.paperLine} /><View style={[s.paperLine, s.shortLine]} />
        </View>
        {compact ? (
          <View style={s.documentStack}>
            <Text style={s.compactLink}>Документы</Text>
            <Text style={s.documentCount}>{sourceLabel}</Text>
          </View>
        ) : <>
          <Text style={[s.strong, s.grow]}>Документы</Text>
          <Text style={s.documentCount}>{sourceLabel}</Text>
          <View style={s.chevron} accessible={false} />
        </>}
      </Pressable>
      {section !== null && (
        <Modal transparent animationType="fade" onRequestClose={close}>
          <View style={s.overlay}>
            <View style={s.sheet} accessibilityViewIsModal>
              <View style={s.spread}>
                <Text accessibilityRole="header" style={s.heading}>Документы</Text>
                <Pressable testID="patient-close-documents" accessibilityRole="button"
                  onPress={close} style={({ pressed }) => [s.close, pressed && s.pressed]}>
                  <Text style={s.link}>Закрыть</Text>
                </Pressable>
              </View>
              {sample && notes.length > 0 && (
                <View style={s.selector} accessibilityRole="tablist">
                  {(['notes', 'sample'] as const).map(key => {
                    const selected = (key === 'sample') === showSample;
                    return (
                      <Pressable key={key} testID={'patient-documents-' + key} accessibilityRole="tab"
                        aria-selected={selected} accessibilityState={{ selected }} onPress={() => setSection(key)}
                        style={({ pressed }) => [s.segment, selected && s.segmentActive, pressed && s.pressed]}>
                        <Text style={[s.segmentText, selected && s.selectedText]}>
                          {key === 'sample' ? 'Образец' : 'От врача · ' + notes.length}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              <ScrollView key={showSample ? 'sample' : 'notes'} style={s.documentsBody}
                contentContainerStyle={s.entries} showsVerticalScrollIndicator>
                {(showSample ? [sample] : notes).map(item => (
                  <View key={item.id} style={s.entry}>
                    <PublishedDocument item={item} testID={'patient-document-' + item.id} />
                  </View>
                ))}
              </ScrollView>
              <Text style={s.caption}>Демо · без отправки в MyDoc</Text>
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}

function VisitCard({ item, site, period, receipt }: {
  item: Appointment; site: Clinic; period: Period; receipt?: string;
}) {
  const note = publishedNote(item);
  const reference = visitReference(item.id);
  const [expanded, setExpanded] = useState(true);
  const noteTitle = isSample(item) ? 'Образец из истории'
    : period === 'upcoming' ? 'Заметка к предстоящему приёму'
    : period === 'past' ? 'Заметка из истории' : 'Заметка врача';
  return (
    <View style={[s.card, s.visitCard]} testID={'patient-visit-' + item.id}>
      <View style={[s.spread, s.visitHeader]}>
        <Text style={s.date}>{period === 'undated' ? 'Время не уточнено' : item.slotLabel}</Text>
        <Text style={s.id} selectable accessibilityLabel={'Запись номер ' + reference + ', филиал ' + site.name}>
          № {reference}
        </Text>
      </View>
      <View style={s.detail}>
        <Text style={s.strong}>{item.serviceName} <Text style={s.provider}>· {item.doctorName}</Text></Text>
        <Text style={s.caption}><Text style={s.branch}>{site.name.replace(/ · демо$/, '')}</Text> · {site.address}</Text>
      </View>
      <Path period={period} ready={!!note} />
      {receipt && (
        <View style={s.confirmation} testID="patient-receipt" accessible accessibilityRole="alert"
          accessibilityLiveRegion="polite" accessibilityLabel={receipt}>
          {/* The first receipt line (time and reference) is already the card header. */}
          <Text style={s.confirmationText}>{receipt.slice(receipt.indexOf('\n') + 1)}</Text>
        </View>
      )}
      {note ? (
        <View style={s.published}>
          <Pressable testID={'patient-toggle-note-' + item.id} accessibilityRole="button"
            accessibilityLabel={noteTitle + ', запись ' + reference + (expanded ? '. Скрыть' : '. Открыть')}
            aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
            style={({ pressed }) => [s.noteToggle, pressed && s.pressed]}>
            <Text style={s.resultTitle}>{noteTitle}</Text>
            <Text style={s.link}>{expanded ? 'Скрыть' : 'Открыть'}</Text>
          </Pressable>
          {expanded && <ProtocolFields note={note} hideLabel />}
          <Text style={s.disclosure}>Демо · без отправки в MyDoc</Text>
        </View>
      ) : !receipt && (
        <Text style={s.next}>
          {period === 'upcoming' ? 'Сверьте время и адрес филиала. Заметка появится здесь после публикации.'
            : period === 'past' ? 'Нажмите «Обновить», чтобы проверить, появилась ли заметка.'
              : 'При уточнении времени назовите номер записи и филиал.'}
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
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const request = useRef(0);
  const lock = useRef(false);
  const [data, setData] = useState<Catalog | null>(null);
  const [rows, setRows] = useState<Appointment[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const visits = visitsWithReceipts(rows, receipts);
  const [screen, setScreen] = useState<Screen>('schedule');
  const [siteId, setSite] = useState('');
  const [serviceId, setService] = useState('');
  const [slotId, setSlot] = useState('');
  const [dayId, setDay] = useState('');
  const [conflict, setConflict] = useState<Selection | null>(null);
  const { width, height } = useWindowDimensions();
  const short = height < 770 || width < 376;
  const tiny = height < 640;
  const [refreshing, setRefreshing] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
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
  // Pin only the exact acknowledged row for the lifetime of its receipt.
  // Keep the chronological list intact for the home screen and expiry timer.
  const showingVisits = screen === 'visits';
  const compactFilters = showingVisits || short;
  const confirmed = showingVisits && notice?.kind === 'ok' ? upcoming.find(v => v.id === notice.visitId) : undefined;
  const displayUpcoming = confirmed ? [confirmed, ...upcoming.filter(v => v.id !== confirmed.id)] : upcoming;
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
      result = { kind: 'ok', visitId: appointment.id, text: demoBookingReceipt(api.demoMode, appointment) };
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

  const refreshButton = (
    <Pressable accessibilityRole="button" accessibilityLabel="Обновить данные"
      accessibilityState={{ disabled: busy, busy: refreshing }} disabled={busy}
      testID="patient-refresh" onPress={() => void refresh()} style={({pressed}) => [s.refreshIcon, pressed && s.pressed]}>
      {refreshing ? <ActivityIndicator size="small" color={p.patient} /> : (
        <View style={s.refreshCircle} accessible={false}><View style={s.refreshArrow} /></View>
      )}
    </Pressable>
  );

  return (
    <>
      <ScrollView ref={scroll} style={s.page} contentContainerStyle={[s.content, width < 370 && s.narrow, showingVisits && s.visits, short && s.shortPage]}
        refreshControl={<RefreshControl refreshing={refreshing && !!data} tintColor={p.patient}
          enabled={!sending} onRefresh={() => void refresh()} />}>
        {tiny ? (
          <View style={s.slimHeader}>
            <Text accessibilityRole="header" style={s.slimTitle}>{titles[screen]}</Text>
            {refreshButton}
          </View>
        ) : (
          <StudioHeader role="patient" title={titles[screen]}>{refreshButton}</StudioHeader>
        )}
        {notice && !confirmed && (
          <View accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={[s.message, notice.kind === 'error' && s.failure]}>
            {notice.kind === 'ok' && (
              <View style={s.seal} accessible={false}>
                <View style={s.tick} />
              </View>
            )}
            <Text style={notice.kind === 'ok' ? s.receipt : s.error}>{notice.text}</Text>
          </View>
        )}
        {screen === 'schedule' && !busy && !stale && alternative && (
          <Pressable accessibilityRole="button" testID="patient-next-slot"
            accessibilityLabel={'Другое время: ' + alternative.label + ', ' + alternative.doctorName}
            onPress={() => chooseTime(alternative)}
            style={({pressed}) => [s.suggestion, pressed && s.pressed]}>
            <View style={s.grow}>
              <Text style={s.tag}>Ближайшее свободное время</Text>
              <Text style={s.strong}>{alternative.label}</Text>
              <Text style={s.body}>{alternative.doctorName}</Text>
            </View>
            <View style={s.chevron} />
          </Pressable>
        )}
        {!review && !refreshing && !stale && receipts.some(r => r.choice.site.id === site?.id) && (
          <Text style={s.advisory} testID="patient-syncing" accessibilityLiveRegion="polite">
            Квитанция получена, но список на демостенде ещё не обновился. Не повторяйте запись. Нажмите «Обновить».
          </Text>
        )}
        {!review && !refreshing && checking.map(({ slot, service: requested }) => (
          <View key={slot.id} accessibilityRole="alert" style={[s.message, s.warning]} testID="patient-unconfirmed">
            <Text style={s.warningText}>
              Статус записи неизвестен: {requested.name}, {slot.label}. Не отправляйте её повторно. Нажмите «Обновить», чтобы проверить список приёмов.
            </Text>
          </View>
        ))}
        {!data && refreshing && <ActivityIndicator size="large" color={p.patient} accessibilityLabel="Загрузка расписания" />}
        {data && !site && <Text style={s.body}>Доступных клиник пока нет.</Text>}
        {screen === 'home' && site && (
          <View style={s.home} testID="patient-home">
            <View style={s.reviewCard}>
              <View style={[s.reviewHeader, short && s.shortReview]}>
                <CalendarMark />
                <Text style={s.reviewDate}>Ближайший приём</Text>
              </View>
              <View style={[s.reviewDetails, short && s.shortReview]}>
                {upcoming[0] ? (
                  <View style={s.detail}>
                    <Text style={s.date}>{upcoming[0].slotLabel}</Text>
                    <Text style={s.strong}>{upcoming[0].serviceName}</Text>
                    <Text style={s.body}>{upcoming[0].doctorName}</Text>
                  </View>
                ) : (
                  <Text style={s.body}>
                    {checking.length ? 'Ждём подтверждения записи. Обновите список приёмов.'
                      : 'В этом филиале пока нет предстоящих приёмов.'}
                  </Text>
                )}
                <View style={s.divider} />
                <View style={s.detail}>
                  <Text style={s.strong}>{site.name}</Text>
                  <Text style={s.caption}>{site.address}</Text>
                </View>
              </View>
            </View>
            <Pressable testID="patient-home-schedule" accessibilityRole="button" disabled={busy || stale}
              onPress={() => open('schedule')}
              style={({pressed}) => [s.cta, (busy || stale) && s.disabled, pressed && s.pressed]}>
              <Text style={s.ctaText}>{upcoming.length ? 'Записаться ещё' : 'Выбрать время'}</Text>
            </Pressable>
            <Pressable testID="patient-home-visits" accessibilityRole="button" disabled={busy}
              onPress={() => open('visits')}
              style={({pressed}) => [s.shortcut, busy && s.disabled, pressed && s.pressed]}>
              <View style={s.grow}>
                <Text style={s.strong}>Мои приёмы</Text>
                <Text style={s.caption}>Записи, история и заметки врача</Text>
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
                  <Text style={s.initial}>{name.trim().charAt(0).toUpperCase() || 'П'}</Text>
                </View>
                <View style={s.grow}>
                  <Text style={s.strong}>{name}</Text>
                  <Text style={s.caption}>Демо-профиль пациента</Text>
                </View>
              </View>
              <View style={s.divider} />
              {site && (
                <View style={s.detail}>
                  <Text style={s.caption}>Выбранный филиал</Text>
                  <Text style={s.strong}>{site.name}</Text>
                  <Text style={s.body}>{site.address}</Text>
                </View>
              )}
              <View style={s.detail}>
                <Text style={s.caption}>Где хранятся записи</Text>
                <Text style={s.strong}>{api.demoMode === 'offline' ? 'На этом устройстве' : 'На общем демостенде'}</Text>
                <Text style={s.body}>
                  {api.demoMode === 'offline'
                    ? 'После перезапуска приложения локальные записи сбросятся.'
                    : 'Для обновления записей нужно подключение к демостенду.'}
                </Text>
              </View>
            </View>
            <Text style={s.advice}>Все данные вымышленные. Записи и протоколы не отправляются в МИС MyDoc.</Text>
            <Pressable testID="patient-profile-visits" accessibilityRole="button" disabled={busy}
              onPress={() => open('visits')}
              style={({pressed}) => [s.shortcut, busy && s.disabled, pressed && s.pressed]}>
              <Text style={[s.strong, s.grow]}>Приёмы и история</Text>
              <View style={s.chevron} />
            </Pressable>
          </View>
        )}
        {site && (screen === 'schedule' || showingVisits) && (
          <View style={[s.section, short && s.shortSection]}>
            {!showingVisits && (
              <View style={s.spread}>
                <Heading step={1}>Филиал</Heading>
                {short && <Text style={s.caption}>{site.address}</Text>}
              </View>
            )}
            <View style={s.flow}>
              {sites.map(c => {
                const active = site.id === c.id;
                return (
                  <Pressable key={c.id} accessibilityRole="radio" aria-checked={active} accessibilityState={{ checked: active }}
                    accessibilityLabel={c.name + ', ' + c.address} testID={'patient-clinic-' + c.id}
                    disabled={busy}
                    onPress={() => {
                      if (active || lock.current) return;
                      setSite(c.id); setService(''); setSlot(''); setDay(''); setConflict(null);
                      if (!stale) setNotice(null);
                      void refresh();
                    }}
                    style={({ pressed }) => [compactFilters ? s.filter : s.clinic, active && s.chosen, pressed && s.pressed]}>
                    {compactFilters ? (
                      <Text style={[s.filterName, active && s.selectedText]}>{c.name.replace(/ · демо$/, '')}</Text>
                    ) : <>
                      <View style={s.branchLine}>
                        <Text style={[s.strong, s.grow, active && s.selectedText]}>{c.name.replace(/ · демо$/, '')}</Text>
                        <View style={[s.radio, active && s.radioActive]} accessible={false}>
                          {active && <View style={s.radioDot} />}
                        </View>
                      </View>
                      <Text style={s.caption}>{c.address}</Text>
                    </>}
                  </Pressable>
                );
              })}
              {compactFilters && <Documents key={site.id} visits={mine} busy={busy} compact />}
            </View>
            {!compactFilters && <Documents key={site.id} visits={mine} busy={busy} />}
          </View>
        )}
        {site && screen === 'schedule' && (
          <>
            <View style={[s.section, short && s.shortSection]}>
              <Heading step={2}>Услуга</Heading>
              <View style={s.flow}>
                {services.map(v => (
                  <Pressable key={v.id} accessibilityRole="radio"
                    aria-checked={service?.id === v.id} accessibilityState={{ checked: service?.id === v.id }} testID={'patient-service-' + v.id}
                    disabled={sending}
                    onPress={() => { setService(v.id); setSlot(''); setDay(''); setConflict(null); if (!stale) setNotice(null); }}
                    style={({ pressed }) => [s.option, short && s.shortOption, service?.id === v.id && s.chosen, pressed && s.pressed]}>
                    {!short && <View style={[s.radio, service?.id === v.id && s.radioActive]} accessible={false}>
                      {service?.id === v.id && <View style={s.radioDot} />}
                    </View>}
                    <Text style={[s.optionText, short && s.shortOptionText, service?.id === v.id && s.selectedText]}>{v.name}</Text>
                  </Pressable>
                ))}
              </View>
              {!services.length && <Text style={s.body}>Для этого филиала нет расписания.</Text>}
            </View>
            {!!service && (
              <View style={[s.section, short && s.shortSection]}>
                <View style={s.spread}>
                  <Heading step={3}>Дата и время</Heading>
                  <Text style={s.caption}>UTC+5</Text>
                </View>
                {!slots.length && <Text style={s.body}>Нет свободного времени. Выберите другую услугу или филиал.</Text>}
                {!!currentDay && (
                  <>
                    <View style={s.flow}>
                      {days.map(([day, group]) => {
                        const active = currentDay[0] === day;
                        const label = group[0].label.split('·')[0].trim() || day;
                        return (
                          <Pressable key={day} accessibilityRole="radio" aria-checked={active} accessibilityState={{ checked: active }}
                            disabled={sending} testID={'patient-day-' + day}
                            accessibilityLabel={dateBadge(day) + ', ' + label}
                            onPress={() => setDay(day)}
                            style={({pressed}) => [s.day, short && s.shortDay, active && s.dayActive, pressed && s.pressed]}>
                            <Text style={[s.weekday, active && s.white]}>{dateBadge(day)}</Text>
                            <Text style={[s.dayNumber, active && s.white]}>{label}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <View style={s.slotList}>
                      {currentSlots.map((slot,index) => (
                        <Pressable key={slot.id} accessibilityRole="button" disabled={busy || stale}
                          accessibilityLabel={slot.doctorName + ', ' + slot.label}
                          accessibilityHint="Открыть подтверждение записи" testID={'patient-slot-' + slot.id}
                          onPress={() => chooseTime(slot)}
                          style={({pressed}) => [s.time, short && s.shortTime, index > 0 && s.separator,
                            (busy || stale) && s.disabled, pressed && s.selectedRow]}>
                          <Text style={s.timeText}>{slot.startsAt.slice(11, 16)}</Text>
                          <Text style={s.clinician}>{slot.doctorName}</Text>
                          <View style={s.chevron} accessible={false} />
                        </Pressable>
                      ))}
                    </View>
                  </>
                )}
              </View>
            )}
          </>
        )}
        {review && (
          <View style={[s.section, short && s.shortSection]}>
            {selected && site && service ? (
              <>
                <View style={s.reviewCard}>
                  <View style={[s.reviewHeader, short && s.shortReview]}>
                    <CalendarMark />
                    <Text style={s.reviewDate}>{selected.label}</Text>
                  </View>
                  <View style={[s.reviewDetails, short && s.shortReview]}>
                    <View style={s.detail}>
                      <Text style={s.caption}>Услуга и врач</Text>
                      <Text style={s.strong}>{service.name}</Text>
                      <Text style={s.body}>{selected.doctorName}</Text>
                    </View>
                    <View style={s.divider} />
                    <View style={s.detail}>
                      <Text style={s.caption}>Куда прийти</Text>
                      <Text style={s.strong}>{site.name}</Text>
                      <Text style={s.body}>{site.address}</Text>
                    </View>
                  </View>
                </View>
                <Text style={site.id === 'south' ? s.advisory : s.advice}>
                  Это учебная запись. В МИС MyDoc она не отправится.
                  {site.id === 'south' && ' Врач из демо видит только записи филиала «Север». Для показа обеих ролей выберите «Север».'}
                </Text>
                <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || stale, busy: sending }}
                  disabled={busy || stale} onPress={() => void confirm()} testID="patient-confirm"
                  style={({ pressed }) => [s.cta, (busy || stale) && s.disabled, pressed && s.pressed]}>
                  {sending && <ActivityIndicator size="small" color="white" />}
                  <Text style={s.ctaText}>{sending ? 'Подтверждаем…' : 'Подтвердить запись'}</Text>
                </Pressable>
              </>
            ) : (
              <View style={s.card}>
                <Text style={s.body}>Окно больше недоступно. Выберите другое время.</Text>
                {!!slots[0] && !busy && !stale && (
                  <Pressable accessibilityRole="button" testID="patient-reselect" onPress={() => chooseTime(slots[0])}
                    style={({pressed}) => [s.suggestion, pressed && s.pressed]}>
                    <View style={s.grow}>
                      <Text style={s.tag}>Свободное время</Text>
                      <Text style={s.strong}>{slots[0].label}</Text>
                      <Text style={s.body}>{slots[0].doctorName}</Text>
                    </View>
                    <View style={s.chevron} />
                  </Pressable>
                )}
              </View>
            )}
            <Pressable accessibilityRole="button" disabled={sending} onPress={() => open('schedule')}
              style={s.back} testID="patient-change-time">
              <Text style={s.link}>Изменить выбор</Text>
            </Pressable>
          </View>
        )}
        {site && screen === 'visits' && (
          <>
            <View style={s.section} testID="patient-upcoming">
              <Heading>Предстоящие приёмы</Heading>
              {!upcoming.length && (
                <View style={s.card}>
                  <Text style={s.body}>В этой клинике пока нет предстоящих приёмов.</Text>
                  <Pressable accessibilityRole="button" style={s.refresh} onPress={() => open('schedule')}>
                    <Text style={s.link}>Выбрать время</Text>
                  </Pressable>
                </View>
              )}
              {displayUpcoming.map(v => <VisitCard key={v.id} item={v} site={site} period="upcoming"
                receipt={confirmed?.id === v.id ? notice?.text : undefined} />)}
            </View>
            {!!undated.length && (
              <View style={s.section} testID="patient-undated">
                <Heading>Время требует уточнения</Heading>
                {undated.map(v => <VisitCard key={v.id} item={v} site={site} period="undated" />)}
              </View>
            )}
            <View style={s.section} testID="patient-history">
              <Heading>История записей</Heading>
              {!past.length && <Text style={s.body}>В этой клинике пока нет прошлых записей.</Text>}
              {past.map(v => <VisitCard key={v.id} item={v} site={site} period="past" />)}
            </View>
            {(site.bonusPoints != null || site.balanceDueKzt != null) && (
              <View style={[s.section, short && s.shortSection]}>
                <Heading>Расчёты · {site.name}</Heading>
                <View style={s.card}>
                  {site.bonusPoints != null && (
                    <View style={s.spread}><Text style={s.body}>Бонусы</Text>
                      <Text style={s.strong}>{site.bonusPoints}</Text></View>
                  )}
                  {site.balanceDueKzt != null && (
                    <View style={s.spread}><Text style={s.body}>К оплате</Text>
                      <Text style={s.strong}>{site.balanceDueKzt.toLocaleString('ru-RU')} ₸</Text></View>
                  )}
                  <Text style={s.caption}>Демо-баланс этого филиала. Оплата не подключена.</Text>
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
      <PatientNav active={screen === 'review' ? 'schedule' : screen} onSelect={open} disabled={busy || review} />
    </>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: p.canvas },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 20,
    paddingTop: 12, paddingBottom: 34, gap: 16 },
  narrow: { paddingHorizontal: 14 },
  visits: { gap: 12 },
  shortPage: { paddingTop: 6, gap: 9 },
  shortSection: { gap: 6 },
  slimHeader: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  slimTitle: { flex: 1, color: p.heading, fontSize: 22, lineHeight: 27, fontWeight: '700', letterSpacing: -0.6 },
  shortOption: { minHeight: 48, flexBasis: 138, paddingHorizontal: 6, paddingVertical: 4, justifyContent: 'center' },
  shortOptionText: { textAlign: 'center', fontSize: 14, lineHeight: 19 },
  shortDay: { minHeight: 52, paddingVertical: 4 },
  shortTime: { minHeight: 52 },
  shortReview: { padding: 12, gap: 8 },
  filter: { flexBasis: 66, flexGrow: 1, padding: 6, minHeight: 48, justifyContent: 'center', alignItems: 'center',
    backgroundColor: p.surface, borderRadius: shape.button, borderWidth: 1.5, borderColor: p.line },
  filterName: { color: p.heading, fontSize: 15, lineHeight: 21, fontWeight: '600', textAlign: 'center' },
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
  home: { gap: 14 },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: p.patientTint,
    alignItems: 'center', justifyContent: 'center' },
  initial: { color: p.patient, fontWeight: '700', fontSize: 21, lineHeight: 26 },
  shortcut: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, padding: 16,
    backgroundColor: p.surface, borderWidth: 1, borderColor: p.line, borderRadius: shape.button },
  white: { color: p.surface },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { fontSize: 20, lineHeight: 26, color: p.heading, fontWeight: '700', letterSpacing: -0.35, flexShrink: 1 },
  number: { minWidth: 24, minHeight: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 5, backgroundColor: p.patientTint },
  numberText: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: p.patient, fontVariant: ['tabular-nums'] },
  clinic: { flexGrow: 1, flexBasis: 132, minHeight: 76, gap: 5, padding: 12,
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
  chosen: { borderColor: p.patient, backgroundColor: p.patientTint },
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
  dayActive: { backgroundColor: p.patient, borderColor: p.patient },
  weekday: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  dayNumber: { color: p.heading, fontSize: 16, lineHeight: 21, fontWeight: '700', textAlign: 'center' },
  slotList: { backgroundColor: p.surface, borderColor: p.line, borderWidth: 1, overflow: 'hidden',
    borderRadius: shape.card },
  time: { flexDirection: 'row', gap: 14, minHeight: 64, alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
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
  reviewHeader: { flexDirection: 'row', alignItems: 'center', padding: 18, backgroundColor: p.patientTint, gap: 12 },
  reviewDate: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: p.heading, flexShrink: 1, letterSpacing: -0.3,
    fontVariant: ['tabular-nums'] },
  reviewDetails: { padding: 18, gap: 14 },
  divider: { height: 1, backgroundColor: p.line },
  advisory: { color: p.warning, backgroundColor: p.warningTint, fontSize: 15, lineHeight: 22, padding: 14,
    borderRadius: shape.button, overflow: 'hidden' },
  advice: { color: p.muted, fontSize: 13, lineHeight: 19, paddingHorizontal: 4 },
  cta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 50, backgroundColor: p.patient, borderRadius: shape.button, padding: 13, marginTop: 4 },
  ctaText: { color: p.surface, textAlign: 'center', fontSize: 16, lineHeight: 21, fontWeight: '600', flexShrink: 1 },
  back: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  message: { padding: 14, borderRadius: shape.button, backgroundColor: p.successTint,
    flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  seal: { backgroundColor: p.success, marginTop: 1, width: 22, height: 22, borderRadius: 11,
    alignItems: 'center', justifyContent: 'center' },
  tick: { width: 10, height: 6, marginTop: -2, borderLeftWidth: 2, borderBottomWidth: 2,
    borderColor: p.surface, transform: [{ rotate: '-45deg' }] },
  receipt: { flex: 1, color: p.success, fontWeight: '600', fontSize: 15, lineHeight: 22 },
  warning: { backgroundColor: p.warningTint },
  warningText: { flex: 1, color: p.warning, fontSize: 15, lineHeight: 22, fontWeight: '600' },
  failure: { backgroundColor: p.errorTint },
  error: { flex: 1, color: p.error, fontSize: 15, lineHeight: 22, fontWeight: '600' },

  visitHeader: { borderBottomWidth: 1, borderBottomColor: p.line, paddingBottom: 10 },
  visitCard: { gap: 8, paddingVertical: 14 },
  provider: { color: p.muted, fontWeight: '400', fontSize: 14, lineHeight: 21 },
  confirmation: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: shape.input, backgroundColor: p.successTint },
  confirmationText: { fontSize: 13, fontWeight: '500', color: p.success, lineHeight: 19 },
  date: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: p.heading, letterSpacing: -0.3,
    flexShrink: 1, fontVariant: ['tabular-nums'] },
  strong: { fontSize: 16, lineHeight: 21, fontWeight: '600', color: p.heading },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400', color: p.body },
  caption: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  id: { color: p.heading, fontSize: 13, lineHeight: 19, fontWeight: '600', flexShrink: 1,
    backgroundColor: p.canvas, borderRadius: shape.input, paddingHorizontal: 9, paddingVertical: 4,
    overflow: 'hidden', fontVariant: ['tabular-nums'] },
  branch: { color: p.patient, fontWeight: '600' },
  documentsLink: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: p.surface, borderWidth: 1, borderColor: p.line, borderRadius: shape.button,
    paddingVertical: 10, paddingHorizontal: 14 },
  compactDocuments: { minHeight: 48, flexGrow: 1, flexBasis: 138, gap: 8, justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 4 },
  documentStack: { flexShrink: 1 },
  compactLink: { color: p.patient, fontWeight: '600', fontSize: 14, lineHeight: 19 },
  paper: { width: 16, height: 20, borderColor: p.patient, borderRadius: 4, borderWidth: 1.5,
    paddingHorizontal: 2.5, gap: 3, justifyContent: 'center' },
  paperLine: { height: 1.5, backgroundColor: p.patient, borderRadius: 1 },
  shortLine: { width: '65%' },
  documentCount: { fontSize: 13, lineHeight: 19, color: p.muted, fontWeight: '500', flexShrink: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(6,20,52,0.48)', justifyContent: 'center', alignItems: 'center', padding: 12 },
  sheet: { width: '100%', maxWidth: 500, maxHeight: '90%', paddingHorizontal: 16, paddingTop: 6,
    paddingBottom: 16, gap: 10, backgroundColor: p.surface, borderRadius: shape.card },
  close: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 4 },
  selector: { flexDirection: 'row', padding: 3, backgroundColor: p.canvas, borderRadius: shape.button },
  segment: { flex: 1, minHeight: 46, padding: 5, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: 'transparent', borderRadius: shape.input },
  segmentActive: { backgroundColor: p.surface, borderColor: p.line },
  segmentText: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: p.muted, textAlign: 'center' },
  documentsBody: { flexGrow: 0, flexShrink: 1 },
  entries: { gap: 10 },
  entry: { backgroundColor: p.canvas, borderRadius: shape.button, padding: 14 },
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
  check: { color: p.surface, fontSize: 11, lineHeight: 13, fontWeight: '700' },
  stage: { flex: 1, color: p.muted, fontSize: 14, lineHeight: 20, paddingBottom: 6 },
  timing: { color: p.heading, fontWeight: '600' },
  next: { color: p.muted, fontSize: 14, lineHeight: 20, borderTopWidth: 1, borderTopColor: p.line, paddingTop: 10 },
  noteToggle: { minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    justifyContent: 'space-between', paddingVertical: 6, gap: 8 },
  resultTitle: { color: p.success, fontWeight: '600', fontSize: 16, lineHeight: 21,
    flexGrow: 1, flexBasis: 136, flexShrink: 1 },
  disclosure: { color: p.muted, fontSize: 13, lineHeight: 19, borderTopWidth: 1,
    borderTopColor: p.line, paddingTop: 8 },
  pressed: { opacity: 0.74 },
  disabled: { opacity: 0.58 },
});
