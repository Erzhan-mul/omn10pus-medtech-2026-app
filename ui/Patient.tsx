import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, BackHandler, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, View,
} from 'react-native';
import { demoBookingReceipt, visitReference, type Api, type Appointment, type Catalog, type Clinic, type Slot } from '../api';
import {
  awaitingRead, groupVisits, matchesSelection, publishedNote, timingText, unresolvedSelections, visitsWithReceipts,
  type Period, type Receipt, type Selection,
} from '../visit-status';

type Screen = 'schedule' | 'visits' | 'review';
type Notice = { kind: 'ok' | 'error'; text: string };
const ink = '#102B35', deep = '#0D353B', teal = '#087D73';
const muted = '#48636B', line = '#DCE9E8', canvas = '#F2F7F7';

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

function CalendarMark({ light = false }: { light?: boolean }) {
  const color = light ? '#93E4D4' : teal;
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
    { label: timingText[period], done: false },
    { label: ready ? 'Заметка опубликована' : 'Опубликованных заметок пока нет', done: ready },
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

function VisitCard({ item, site, period }: { item: Appointment; site: Clinic; period: Period }) {
  const note = publishedNote(item);
  const reference = visitReference(item.id);
  const [expanded, setExpanded] = useState(true);
  const noteTitle = period === 'upcoming' ? 'Заметка к предстоящему приёму'
    : period === 'past' ? 'Заметка из истории' : 'Заметка врача';
  return (
    <View style={s.card} testID={'patient-visit-' + item.id}>
      <View style={[s.spread, s.visitHeader]}>
        <Text style={s.date}>{period === 'undated' ? 'Время не уточнено' : item.slotLabel}</Text>
        <Text style={s.id} selectable accessibilityLabel={'Запись номер ' + reference + ', филиал ' + site.name}>
          № {reference}
        </Text>
      </View>
      <View style={s.detail}>
        <Text style={s.strong}>{item.serviceName}</Text>
        <Text style={s.body}>{item.doctorName}</Text>
        <Text style={s.caption}><Text style={s.branch}>{site.name}</Text> · {site.address}</Text>
      </View>
      <Path period={period} ready={!!note} />
      {note ? (
        <View style={s.published}>
          <Pressable testID={'patient-toggle-note-' + item.id} accessibilityRole="button"
            accessibilityLabel={noteTitle + ', запись ' + reference + (expanded ? '. Скрыть' : '. Открыть')}
            aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
            style={({ pressed }) => [s.noteToggle, pressed && s.pressed]}>
            <Text style={s.resultTitle}>{noteTitle}</Text>
            <Text style={s.link}>{expanded ? 'Скрыть' : 'Открыть'}</Text>
          </Pressable>
          {expanded && <Text style={s.result} selectable>{note}</Text>}
          <Text style={s.disclosure}>Демо-протокол · не отправлен в МИС</Text>
        </View>
      ) : (
        <Text style={s.next}>
          {period === 'upcoming' ? 'Сверьте время и адрес филиала. Заметка появится здесь после публикации.'
            : period === 'past' ? 'Нажмите «Обновить», чтобы проверить, появилась ли заметка.'
              : 'При уточнении времени назовите номер записи и филиал.'}
        </Text>
      )}
    </View>
  );
}

export default function Patient({ api }: { api: Api }) {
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
    !checking.some(choice => choice.slot.id === x.id) &&
    !visits.some(a => a.slotId === x.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const selected = slots.find(x => x.id === slotId);
  const mine = data && site ? visits.filter(v => belongsTo(v, site, data)) : [];
  const { upcoming, past, undated } = groupVisits(mine, asOf);
  const nextStart = upcoming[0]?.startsAt;
  useEffect(() => {
    if (screen !== 'visits' || !nextStart) return;
    // Advance the visible group at the start time, without polling the network.
    const delay = Math.max(1, Math.min(86_400_000, Date.parse(nextStart) - Date.now()));
    const timer = setTimeout(() => setAsOf(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [screen, nextStart, asOf]);
  const review = screen === 'review';
  const busy = sending || refreshing;

  async function confirm() {
    if (!selected || !site || !service || lock.current || stale || busy) return;
    lock.current = true;
    setSending(true);
    setNotice(null);
    const n = ++request.current;
    const choice = { slot: selected, site, service };
    let result: Notice | null = null;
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
      const conflict = error instanceof Error && error.message.startsWith('Время уже занято');
      if (conflict) {
        result = { kind: 'error', text: 'Это время уже занято. Выберите другое окно в разделе «Записаться».' };
      } else {
        // A stale catalog read must not make this slot bookable again in this session.
        setUnresolved(previous => [...previous, choice]);
      }
    } finally {
      lock.current = false;
      if (n === request.current) setSending(false);
    }
    setSlot('');
    setScreen('visits');
    top();
    void refresh(result);
  }

  return (
    <ScrollView ref={scroll} style={s.page} contentContainerStyle={s.content}
      refreshControl={<RefreshControl refreshing={refreshing && !!data} tintColor={teal}
        enabled={!sending} onRefresh={() => void refresh()} />}>
      <View style={s.spread}>
        <Text style={s.title} accessibilityRole="header">{review ? 'Подтверждение' : 'Мой кабинет'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Обновить данные"
          accessibilityState={{ disabled: busy, busy: refreshing }} disabled={busy}
          testID="patient-refresh" onPress={() => void refresh()} style={s.refresh}>
          <Text style={s.link}>{refreshing ? 'Обновление…' : 'Обновить'}</Text>
        </Pressable>
      </View>
      {!review && (
        <View style={s.tabs}>
          {(['schedule', 'visits'] as const).map(key => (
            <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: screen === key }}
              testID={'patient-tab-' + key} onPress={() => open(key)}
              style={({ pressed }) => [s.tab, screen === key && s.tabActive, pressed && s.pressed]}>
              <Text style={[s.tabText, screen === key && s.white]}>
                {key === 'schedule' ? 'Записаться' : 'Мои приёмы'}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {notice && (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite"
          style={[s.message, notice.kind === 'error' && s.warning]}>
          {notice.kind === 'ok' && (
            <View style={s.seal} accessible={false}>
              <View style={s.tick} />
            </View>
          )}
          <Text style={notice.kind === 'ok' ? s.receipt : s.error}>{notice.text}</Text>
        </View>
      )}
      {!review && !refreshing && !stale && receipts.some(r => r.choice.site.id === site?.id) && (
        <Text style={s.advisory} testID="patient-syncing" accessibilityLiveRegion="polite">
          Квитанция получена, но список на демостенде ещё не обновился. Не повторяйте запись. Нажмите «Обновить».
        </Text>
      )}
      {!review && !refreshing && checking.map(({ slot, service: requested }) => (
        <View key={slot.id} accessibilityRole="alert" style={[s.message, s.warning]} testID="patient-unconfirmed">
          <Text style={s.error}>
            Статус записи неизвестен: {requested.name}, {slot.label}. Не отправляйте её повторно. Нажмите «Обновить», чтобы проверить список приёмов.
          </Text>
        </View>
      ))}
      {!data && refreshing && <ActivityIndicator size="large" color={teal} accessibilityLabel="Загрузка расписания" />}
      {data && !site && <Text style={s.body}>Доступных клиник пока нет.</Text>}
      {site && !review && (
        <View style={s.section}>
          <Heading step={screen === 'schedule' ? 1 : undefined}>Клиника и филиал</Heading>
          <View style={s.flow}>
            {sites.map(c => {
              const active = site.id === c.id;
              return (
                <Pressable key={c.id} accessibilityRole="radio" accessibilityState={{ checked: active }}
                  accessibilityLabel={c.name + ', ' + c.address} testID={'patient-clinic-' + c.id}
                  onPress={() => { setSite(c.id); setService(''); setSlot(''); if (!stale) setNotice(null); }}
                  style={({ pressed }) => [s.clinic, active && s.chosen, pressed && s.pressed]}>
                  <Text style={[s.strong, active && s.activeText]}>{active ? '✓ ' : ''}{c.name}</Text>
                  <Text style={s.caption}>{c.address}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
      {site && screen === 'schedule' && (
        <>
          <View style={s.section}>
            <Heading step={2}>Услуга</Heading>
            <View style={s.flow}>
              {services.map(v => (
                <Pressable key={v.id} accessibilityRole="radio"
                  accessibilityState={{ checked: service?.id === v.id }} testID={'patient-service-' + v.id}
                  onPress={() => { setService(v.id); setSlot(''); if (!stale) setNotice(null); }}
                  style={({ pressed }) => [s.option, service?.id === v.id && s.chosen, pressed && s.pressed]}>
                  <Text style={[s.optionText, service?.id === v.id && s.activeText]}>
                    {service?.id === v.id ? '✓ ' : ''}{v.name}
                  </Text>
                </Pressable>
              ))}
            </View>
            {!services.length && <Text style={s.body}>Для этого филиала нет расписания.</Text>}
          </View>
          {!!service && (
            <View style={s.section}>
              <Heading step={3}>Свободное время</Heading>
              <Text style={s.hint}>Время клиники (UTC+5). Выберите врача и время.</Text>
              {!slots.length && <Text style={s.body}>Свободных окон нет. Выберите другую услугу или филиал.</Text>}
              {byDay(slots).map(([day, group]) => (
                <View key={day} style={s.card}>
                  <View style={s.dayRow}>
                    <CalendarMark />
                    <Text style={s.day}>{group[0].label.split('·')[0].trim() || day}</Text>
                  </View>
                  {[...new Set(group.map(slot => slot.doctorName))].map(name => (
                    <View key={name} style={s.group}>
                      <Text style={s.clinician}>{name}</Text>
                      <View style={s.flow}>
                        {group.filter(x => x.doctorName === name).map(slot => (
                          <Pressable key={slot.id} accessibilityRole="button" disabled={busy || stale}
                            accessibilityLabel={name + ', ' + slot.label}
                            accessibilityHint="Открыть подтверждение записи" testID={'patient-slot-' + slot.id}
                            onPress={() => { setSlot(slot.id); setScreen('review'); setNotice(null); top(); }}
                            style={({ pressed }) => [s.time, (busy || stale) && s.disabled, pressed && s.pressed]}>
                            <Text style={s.timeText}>{slot.startsAt.slice(11, 16)}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          )}
        </>
      )}
      {review && (
        <View style={s.section}>
          <Heading>Проверьте запись</Heading>
          {selected && site && service ? (
            <>
              <View style={s.reviewCard}>
                <View style={s.reviewHeader}>
                  <CalendarMark light />
                  <Text style={s.reviewDate}>{selected.label}</Text>
                </View>
                <View style={s.reviewDetails}>
                  <View style={s.detail}>
                    <Text style={s.strong}>{service.name}</Text>
                    <Text style={s.body}>{selected.doctorName}</Text>
                  </View>
                  <View style={s.divider} />
                  <View style={s.detail}>
                    <Text style={s.strong}>{site.name}</Text>
                    <Text style={s.body}>{site.address}</Text>
                  </View>
                </View>
              </View>
              <Text style={s.advisory}>
                Это учебная запись. Она не создаёт визит в настоящей клинике.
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
            <Text style={s.body}>Окно больше недоступно. Выберите другое время.</Text>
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
            {upcoming.map(v => <VisitCard key={v.id} item={v} site={site} period="upcoming" />)}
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
            <View style={s.section}>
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
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: canvas },
  content: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 36, gap: 18 },
  spread: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  section: { gap: 10 },
  detail: { gap: 3 },
  group: { gap: 10 },
  flow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },

  title: { fontSize: 23, fontWeight: '700', color: ink, flexShrink: 1, letterSpacing: -0.5 },
  refresh: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12,
    backgroundColor: '#FFF', borderWidth: 1, borderColor: line, borderRadius: 13 },
  link: { fontSize: 14, fontWeight: '700', color: '#07665F' },
  tabs: { flexDirection: 'row', backgroundColor: '#E0ECEB', borderRadius: 16, padding: 4, marginTop: -8 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 7, minHeight: 44, borderRadius: 12 },
  tabActive: { backgroundColor: deep },
  tabText: { fontSize: 15, fontWeight: '700', textAlign: 'center', color: ink },
  white: { color: '#FFF' },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  heading: { fontSize: 18, lineHeight: 24, color: ink, fontWeight: '700', letterSpacing: -0.3, flexShrink: 1 },
  number: { minWidth: 24, minHeight: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 5, backgroundColor: '#D0EBE6' },
  numberText: { fontSize: 13, fontWeight: '700', color: '#07574F', fontVariant: ['tabular-nums'] },
  clinic: { flexGrow: 1, flexBasis: 126, minHeight: 74, justifyContent: 'center', gap: 5, padding: 11,
    backgroundColor: '#FFF', borderRadius: 16, borderColor: '#C7DAD8', borderWidth: 1.5 },
  option: { flexGrow: 1, flexBasis: 126, alignItems: 'center', justifyContent: 'center', minHeight: 48,
    backgroundColor: '#FFF', borderRadius: 14, padding: 9, borderColor: '#C7DAD8', borderWidth: 1.5 },
  optionText: { color: ink, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  chosen: { borderColor: teal, backgroundColor: '#E1F5F0' },
  activeText: { color: '#075E56' },
  card: { borderColor: line, borderWidth: 1, backgroundColor: '#FFF', padding: 16, borderRadius: 18, gap: 9 },
  hint: { color: muted, fontSize: 14, lineHeight: 20, marginTop: -5 },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  calendar: { width: 18, height: 17, borderWidth: 1.7, borderRadius: 4, marginTop: 2 },
  binding: { position: 'absolute', top: -4, height: 5, width: 2, borderRadius: 1 },
  calendarRule: { position: 'absolute', height: 1.5, top: 3.5, left: 0, right: 0 },
  day: { fontSize: 18, fontWeight: '700', color: ink, flexShrink: 1 },
  clinician: { color: muted, fontSize: 15, lineHeight: 20, marginTop: -3 },
  time: { minWidth: 86, flexGrow: 1, borderRadius: 12, minHeight: 46, alignItems: 'center',
    justifyContent: 'center', padding: 10, backgroundColor: '#DEF4EF', borderWidth: 1, borderColor: '#B7E1D8' },
  timeText: { fontSize: 17, fontWeight: '700', color: '#065B53', fontVariant: ['tabular-nums'] },

  reviewCard: { borderRadius: 18, backgroundColor: '#FFF', overflow: 'hidden' },
  reviewHeader: { flexDirection: 'row', alignItems: 'center', padding: 18, backgroundColor: deep, gap: 12 },
  reviewDate: { fontSize: 24, fontWeight: '700', color: '#FFF', flexShrink: 1, letterSpacing: -0.4,
    fontVariant: ['tabular-nums'] },
  reviewDetails: { padding: 17, gap: 14, borderColor: line, borderWidth: 1, borderTopWidth: 0,
    borderBottomLeftRadius: 18, borderBottomRightRadius: 18 },
  divider: { height: 1, backgroundColor: line },
  advisory: { color: '#78490F', backgroundColor: '#FFF4DC', fontSize: 14, lineHeight: 20, padding: 13,
    borderRadius: 13, overflow: 'hidden' },
  cta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 54, backgroundColor: teal, borderRadius: 16, padding: 14, marginTop: 6 },
  ctaText: { color: '#FFF', textAlign: 'center', fontSize: 17, fontWeight: '700', flexShrink: 1 },
  back: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  message: { padding: 15, borderRadius: 17, backgroundColor: deep, flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  seal: { backgroundColor: '#AAEFDC', marginTop: 1, width: 24, height: 24, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center' },
  tick: { width: 11, height: 6, marginTop: -2, borderLeftWidth: 2, borderBottomWidth: 2,
    borderColor: deep, transform: [{ rotate: '-45deg' }] },
  receipt: { flex: 1, color: '#FFF', fontWeight: '600', fontSize: 15, lineHeight: 22 },
  warning: { backgroundColor: '#FFF1DB' },
  error: { flex: 1, color: '#78440B', fontSize: 15, lineHeight: 21, fontWeight: '600' },

  visitHeader: { borderBottomWidth: 1, borderBottomColor: line, paddingBottom: 11 },
  date: { fontSize: 20, fontWeight: '700', color: deep, letterSpacing: -0.3, flexShrink: 1, fontVariant: ['tabular-nums'] },
  strong: { fontSize: 16, fontWeight: '700', color: ink },
  body: { fontSize: 16, lineHeight: 22, color: ink },
  caption: { color: muted, fontSize: 14, lineHeight: 20 },
  id: { color: '#22535B', fontSize: 13, fontWeight: '600', flexShrink: 1, backgroundColor: '#EAF3F3',
    borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, overflow: 'hidden', fontVariant: ['tabular-nums'] },
  branch: { color: deep, fontWeight: '600' },
  published: { backgroundColor: '#E6F7F2', paddingHorizontal: 14, paddingTop: 4, paddingBottom: 12,
    borderRadius: 14, gap: 8, marginTop: 4,
    borderWidth: 1, borderColor: '#C0E7DE' },
  path: { marginTop: 6 },
  pathTitle: { color: ink, fontWeight: '700', fontSize: 15, marginBottom: 8 },
  step: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
  track: { width: 16 },
  connector: { position: 'absolute', left: 7, width: 2, top: 15, bottom: -3, backgroundColor: '#BDDAD5' },
  marker: { marginTop: 2, width: 16, height: 16, borderRadius: 8, borderWidth: 1.5,
    backgroundColor: '#FFF', borderColor: '#668489', alignItems: 'center', justifyContent: 'center' },
  clock: { borderColor: deep },
  pin: { width: 6, height: 6, borderRadius: 3, backgroundColor: deep },
  done: { backgroundColor: teal, borderColor: teal },
  check: { color: '#FFF', fontSize: 11, lineHeight: 13, fontWeight: '700' },
  stage: { flex: 1, color: muted, fontSize: 14, lineHeight: 20, paddingBottom: 6 },
  timing: { color: deep, fontWeight: '600' },
  next: { color: muted, fontSize: 14, lineHeight: 20, borderTopWidth: 1, borderTopColor: line, paddingTop: 10 },
  noteToggle: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    justifyContent: 'space-between', paddingVertical: 6, gap: 8 },
  resultTitle: { color: '#075B53', fontWeight: '700', fontSize: 16, lineHeight: 22,
    flexGrow: 1, flexBasis: 136, flexShrink: 1 },
  result: { color: ink, fontSize: 16, lineHeight: 23 },
  disclosure: { color: '#3A5F60', fontSize: 13, lineHeight: 19, borderTopWidth: 1,
    borderTopColor: '#B6DAD3', paddingTop: 8 },
  pressed: { opacity: 0.74 },
  disabled: { opacity: 0.58 },
});
