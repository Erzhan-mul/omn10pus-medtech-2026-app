import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, BackHandler, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, View,
} from 'react-native';
import { visitReference, type Api, type Appointment, type Catalog, type Clinic, type Slot } from '../api';

type Screen = 'schedule' | 'visits' | 'review';
type Notice = { kind: 'ok' | 'error'; text: string };
const ink = '#10243B', teal = '#087E78', muted = '#496077', line = '#D8E4EC';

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

function Heading({ children }: { children: React.ReactNode }) {
  return <Text accessibilityRole="header" style={s.heading}>{children}</Text>;
}

function Path({ ready }: { ready: boolean }) {
  return (
    <View style={s.path} accessible accessibilityLabel={ready
      ? 'Путь визита: запись, приём и заключение готовы'
      : 'Путь визита: запись подтверждена, заключение пока недоступно'}>
      <Text style={s.pathTitle}>Путь визита</Text>
      <View style={s.steps}>
        {['Запись', 'Приём', 'Заключение'].map((name, index) => {
          const done = index === 0 || ready;
          return (
            <View key={name} style={[s.step, index === 2 && { flex: 1.5 }]}>
              <View style={[s.line, done && s.done]} />
              <Text style={[s.stage, done && s.activeText]}>{done ? '✓ ' : ''}{name}</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function VisitCard({ item, site }: { item: Appointment; site: Clinic }) {
  const published = item.status === 'published' && !!item.note?.trim();
  return (
    <View style={s.card} testID={'patient-visit-' + item.id}>
      <View style={s.spread}>
        <Text style={s.date}>{item.slotLabel}</Text>
        <Text style={s.id} selectable>№ {visitReference(item.id)}</Text>
      </View>
      <Text style={s.strong}>{item.serviceName}</Text>
      <Text style={s.body}>{item.doctorName}</Text>
      <Text style={s.caption}>{site.name} · {site.address}</Text>
      <Path ready={published} />
      {published ? (
        <View style={s.published}>
          <Text style={s.resultTitle}>Заключение опубликовано</Text>
          <Text style={s.result} selectable>{item.note}</Text>
          <Text style={s.caption}>Демо-протокол · не отправлен в МИС</Text>
        </View>
      ) : (
        <Text style={s.caption}>Запись подтверждена. Заключение пока недоступно.</Text>
      )}
    </View>
  );
}

export default function Patient({ api }: { api: Api }) {
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const request = useRef(0);
  const lock = useRef(false);
  const [data, setData] = useState<Catalog | null>(null);
  const [visits, setVisits] = useState<Appointment[]>([]);
  const [screen, setScreen] = useState<Screen>('schedule');
  const [siteId, setSite] = useState('');
  const [serviceId, setService] = useState('');
  const [slotId, setSlot] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stale, setStale] = useState(false);

  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const open = (next: Screen) => {
    if (lock.current) return;
    if (!stale) setNotice(null);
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
      setData(catalog);
      setVisits(mine.appointments);
      setStale(false);
    } catch (error) {
      if (n === request.current) {
        setStale(true);
        if (error instanceof Error && /Сессия истекла|недоступно для этой роли/.test(error.message)) {
          setData(null);
          setVisits([]);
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
  const slots = siteSlots.filter(x => x.serviceId === service?.id && x.available &&
    !visits.some(a => a.slotId === x.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const selected = slots.find(x => x.id === slotId);
  const mine = data && site ? visits.filter(v => belongsTo(v, site, data)) : [];
  const upcoming = mine.filter(v => v.status !== 'published')
    .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
  const history = mine.filter(v => v.status === 'published')
    .sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
  const review = screen === 'review';
  const busy = sending || refreshing;

  async function confirm() {
    if (!selected || !site || !service || lock.current || stale || busy) return;
    lock.current = true;
    setSending(true);
    setNotice(null);
    const n = ++request.current;
    let result: Notice;
    try {
      const { appointment } = await api.book(selected.id);
      if (n !== request.current) return;
      if (appointment.slotId !== selected.id || !data || !belongsTo(appointment, site, data)) {
        throw new Error('unexpected booking response');
      }
      setVisits(prev => [appointment, ...prev.filter(v => v.id !== appointment.id)]);
      result = { kind: 'ok', text: 'Вы записаны: ' + appointment.slotLabel + '. Номер ' + visitReference(appointment.id) + '.' };
    } catch (error) {
      if (n !== request.current) return;
      // A lost response is ambiguous: reconcile by reading, never replay the POST.
      const conflict = error instanceof Error && error.message.startsWith('Время уже занято');
      result = { kind: 'error', text: conflict
        ? 'Это время уже занято. Выберите другое окно в разделе «Записаться».'
        : 'Не удалось подтвердить запись. Проверьте список приёмов перед повтором.' };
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
          <Text style={notice.kind === 'ok' ? s.resultTitle : s.error}>{notice.text}</Text>
        </View>
      )}
      {!data && refreshing && <ActivityIndicator size="large" color={teal} accessibilityLabel="Загрузка расписания" />}
      {data && !site && <Text style={s.body}>Доступных клиник пока нет.</Text>}
      {site && !review && (
        <View style={s.section}>
          <Heading>Клиника и филиал</Heading>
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
            <Heading>Услуга</Heading>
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
              <Heading>Свободное время</Heading>
              <Text style={s.caption}>Время клиники (UTC+5). Выберите врача и время.</Text>
              {!slots.length && <Text style={s.body}>Свободных окон нет. Выберите другую услугу или филиал.</Text>}
              {byDay(slots).map(([day, group]) => (
                <View key={day} style={s.card}>
                  <Text style={s.strong}>{group[0].label.split('·')[0].trim() || day}</Text>
                  {[...new Set(group.map(slot => slot.doctorName))].map(name => (
                    <View key={name} style={s.group}>
                      <Text style={s.body}>{name}</Text>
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
              <View style={s.card}>
                <Text style={s.date}>{selected.label}</Text>
                <Text style={s.strong}>{service.name}</Text>
                <Text style={s.body}>{selected.doctorName}</Text>
                <View style={s.divider} />
                <Text style={s.strong}>{site.name}</Text>
                <Text style={s.body}>{site.address}</Text>
              </View>
              <Text style={s.caption}>Это учебная запись. Она не создаёт визит в настоящей клинике.</Text>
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
          <View style={s.section}>
            <Heading>Предстоящие приёмы</Heading>
            {!upcoming.length && (
              <View style={s.card}>
                <Text style={s.body}>В этой клинике пока нет предстоящих приёмов.</Text>
                <Pressable accessibilityRole="button" style={s.refresh} onPress={() => open('schedule')}>
                  <Text style={s.link}>Выбрать время</Text>
                </Pressable>
              </View>
            )}
            {upcoming.map(v => <VisitCard key={v.id} item={v} site={site} />)}
          </View>
          <View style={s.section}>
            <Heading>История посещений</Heading>
            {history.length === 0 && <Text style={s.body}>В этой клинике пока нет завершённых приёмов.</Text>}
            {history.map(v => <VisitCard key={v.id} item={v} site={site} />)}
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
  page: { flex: 1, backgroundColor: '#F3F7FA' },
  content: { paddingHorizontal: 16, paddingBottom: 36, gap: 16 },
  spread: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  section: { gap: 10 },
  group: { gap: 8 },
  flow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  title: { fontSize: 22, fontWeight: '700', color: ink, flexShrink: 1, letterSpacing: -0.35 },
  refresh: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 3 },
  link: { fontSize: 15, fontWeight: '700', color: '#066A66' },
  tabs: { flexDirection: 'row', backgroundColor: '#E0EAF0', borderRadius: 16, padding: 4, marginTop: -10 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 7, minHeight: 46, borderRadius: 13 },
  tabActive: { backgroundColor: ink },
  tabText: { fontSize: 15, fontWeight: '700', textAlign: 'center', color: ink },
  white: { color: '#FFFFFF' },
  heading: { fontSize: 19, color: ink, fontWeight: '700', letterSpacing: -0.3 },
  clinic: { flexGrow: 1, flexBasis: 126, minHeight: 74, padding: 12, gap: 5,
    backgroundColor: '#FFF', borderRadius: 16, borderColor: line, borderWidth: 1.5 },
  option: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', minHeight: 48,
    backgroundColor: '#FFF', borderRadius: 14, padding: 10, borderColor: line, borderWidth: 1.5 },
  optionText: { color: ink, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  chosen: { borderColor: teal, backgroundColor: '#E6F7F4' },
  activeText: { color: '#075D59' },
  card: { borderColor: line, borderWidth: 1, backgroundColor: '#FFF', padding: 16, borderRadius: 18, gap: 7 },
  time: { minWidth: 86, flexGrow: 1, borderRadius: 12, minHeight: 46, alignItems: 'center',
    justifyContent: 'center', padding: 10, backgroundColor: '#DCF4EF' },
  timeText: { fontSize: 17, fontWeight: '700', color: '#055C58', fontVariant: ['tabular-nums'] },
  cta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 54, backgroundColor: teal, borderRadius: 16, padding: 14, marginTop: 6 },
  ctaText: { color: '#FFF', textAlign: 'center', fontSize: 17, fontWeight: '700', flexShrink: 1 },
  back: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  divider: { height: 1, marginVertical: 7, backgroundColor: line },
  date: { fontSize: 21, fontWeight: '700', color: '#076861', flexShrink: 1 },
  strong: { fontSize: 16, fontWeight: '700', color: ink },
  body: { fontSize: 16, lineHeight: 22, color: ink },
  caption: { color: muted, fontSize: 14, lineHeight: 20 },
  id: { color: muted, fontSize: 13, flexShrink: 1 },
  message: { padding: 14, borderRadius: 14, backgroundColor: '#DDF5EE' },
  warning: { backgroundColor: '#FFF1DB' },
  error: { color: '#78440B', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  published: { backgroundColor: '#EBF8F5', padding: 12, borderRadius: 12, gap: 6, marginTop: 4 },
  path: { marginTop: 6, gap: 6 },
  pathTitle: { color: muted, fontWeight: '600', fontSize: 13 },
  steps: { flexDirection: 'row', gap: 5 },
  step: { flex: 1, gap: 4 },
  line: { height: 4, borderRadius: 2, backgroundColor: '#DCE7EF' },
  done: { backgroundColor: teal },
  stage: { color: muted, fontSize: 13, fontWeight: '600' },
  resultTitle: { color: '#07635F', fontWeight: '700', fontSize: 15 },
  result: { color: ink, fontSize: 16, lineHeight: 23 },
  pressed: { opacity: 0.74 },
  disabled: { opacity: 0.52 },
});

