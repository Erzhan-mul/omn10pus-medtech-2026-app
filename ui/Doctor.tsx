import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, FlatList, Keyboard,
  Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { visitReference, type Api, type Appointment, type Catalog } from '../api';

const ink = '#102B35', teal = '#087D73', muted = '#48656B', stroke = '#DCE9E8';
const canvas = '#F2F7F7', deep = '#0D353B', darkTeal = '#056359';
const labels = { booked: 'Запись', draft: 'Черновик', published: 'Опубликовано' } as const;
const example = { summary: 'Уточнили время и филиал.', next: 'Проверить номер визита в разделе «Мои приёмы».' };
const limit = 2000;

// Use a readable note so the existing API and older clients need no migration.
// The optional last line is a single-line field; keep legacy free text intact.
const summaryLabel = 'Итог: ';
const nextLabel = '\nСледующий шаг: ';
type Protocol = { summary: string; next: string };
function readProtocol(note = ''): Protocol {
  const split = note.lastIndexOf(nextLabel);
  if (note.startsWith(summaryLabel) && split > summaryLabel.length) {
    const summary = note.slice(summaryLabel.length, split);
    const next = note.slice(split + nextLabel.length);
    if (summary.trim() && next.trim() && !/[\r\n]/.test(next) &&
        formatProtocol({ summary, next }) === note) return { summary, next };
  }
  return { summary: note, next: '' };
}

function formatProtocol({ summary, next }: Protocol): string {
  return next.trim() ? summaryLabel + summary.trim() + nextLabel + next.trim() : summary.trim();
}

function Status({ visit }: { visit: Appointment }) {
  const done = visit.status === 'published', draft = visit.status === 'draft';
  return (
    <View style={[s.tag, done ? s.green : draft ? s.amber : s.blue]}>
      <View accessible={false} style={done ? s.check : draft ? s.pendingDot : s.bookedDot} />
      <Text style={[s.tagText, { color: done ? '#FFFFFF' : draft ? '#794500' : '#244F7B' }]}>
        {labels[visit.status]}
      </Text>
    </View>
  );
}

function Choice({ title, selected, onPress, clinic }: {
  title: string; selected: boolean; onPress: () => void; clinic?: boolean;
}) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }}
      style={({ pressed }) => [s.choice, selected && (clinic ? s.siteChosen : s.chosen), pressed && s.pressed]} onPress={onPress}
    >
      <Text style={[s.choiceText, selected && { color: clinic ? darkTeal : 'white' }]}>{title}</Text>
    </Pressable>
  );
}

const dayKey = (iso?: string) => iso?.split('T')[0] ?? '';

type ActionProps = {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; testID?: string;
};
function Action({ title, onPress, disabled, secondary, testID }: ActionProps) {
  return (
    <Pressable
      testID={testID} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.button, secondary && s.secondary, disabled && s.disabled, pressed && s.pressed]}
    >
      <Text style={[s.actionText, secondary && { color: '#07665F', fontSize: 14 }, disabled && { color: muted }]}>{title}</Text>
    </Pressable>
  );
}

function Summary({ visit }: { visit: Appointment }) {
  return (
    <View style={s.group}>
      <View style={[s.row, s.visitHeader]}>
        <Text style={[s.time, s.shrink]}>{visit.slotLabel}</Text>
        <Status visit={visit} />
      </View>
      <View style={s.row}>
        <Text style={[s.name, s.shrink]}>{visit.patientName}</Text>
        <Text style={s.reference}>№ {visitReference(visit.id)}</Text>
      </View>
      <Text style={s.body}>{visit.serviceName}</Text>
      <Text style={s.caption}>{visit.clinicName} · {visit.doctorName}</Text>
    </View>
  );
}

type DoctorProps = { api: Api; onEditorState?: (state: 'idle' | 'dirty' | 'saving') => void };

export default function Doctor({ api, onEditorState }: DoctorProps) {
  const [visits, setVisits] = useState<Appointment[]>([]);
  const [catalog, setCatalog] = useState<Catalog>({ clinics: [], slots: [], services: [] });
  const [clinic, setClinic] = useState('');
  const [day, setDay] = useState('');
  const [selected, setSelected] = useState<Appointment['id'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++request.current;
    setLoading(true);
    setFailed('');
    try {
      const [roster, result] = await Promise.all([api.catalog(), api.appointments()]);
      if (request.current !== version) return;
      setCatalog(roster);
      setClinic(current => roster.clinics.some(c => c.id === current) ? current : roster.clinics[0]?.id ?? '');
      setVisits(result.appointments);
    } catch (e) {
      if (request.current === version) setFailed(e instanceof Error ? e.message : 'Не удалось обновить список.');
    } finally {
      if (request.current === version) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    setSelected(null);
    setVisits([]);
    setClinic('');
    setDay('');
    setCatalog({ clinics: [], slots: [], services: [] });
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  const roster = visits.filter(v => clinic && v.clinicId === clinic);
  const slots = catalog.slots.filter(slot => slot.clinicId === clinic);
  const dates = new Map(slots.map(slot => [dayKey(slot.startsAt), slot.label.split(' · ')[0]]));
  const date = dates.has(day) ? day : '';
  const onDay = slots.filter(slot => dayKey(slot.startsAt) === date);
  const listed = roster.filter(v => !date || dayKey(v.startsAt) === date);
  const visit = roster.find(v => v.id === selected);
  if (visit) {
    return (
      <Editor
        key={visit.id} api={api} visit={visit} onEditorState={onEditorState} back={() => setSelected(null)}
        recheck={() => { setSelected(null); void refresh(); }}
        history={roster.filter(v => v.id !== visit.id && v.status === 'published' &&
          visit.patientId && v.patientId === visit.patientId && v.startsAt && visit.startsAt &&
          Date.parse(v.startsAt) < Math.min(Date.now(), Date.parse(visit.startsAt)))}
        onSaved={next => setVisits(prev => prev.map(v => v.id === next.id ? next : v))}
      />
    );
  }

  return (
    <FlatList
      style={s.screen} contentContainerStyle={s.page} data={listed}
      keyExtractor={v => String(v.id)} refreshing={loading} onRefresh={refresh}
      ListHeaderComponent={
        <View style={s.section}>
          <View style={s.row}>
            <Text style={[s.title, s.shrink]} accessibilityRole="header">Приёмы</Text>
            <Action title="Обновить" secondary disabled={loading} onPress={refresh} testID="doctor-refresh" />
          </View>
          {failed ? <Text accessibilityRole="alert" style={s.error}>{failed} Обновите расписание.</Text> : null}
          {!!catalog.clinics.length && <>
            <View style={s.row}>
              <Text style={s.subheading}>Доступные клиники</Text>
              {catalog.clinics.map(c => (
                <Choice clinic key={c.id} title={c.name} selected={clinic === c.id}
                  onPress={() => { setClinic(c.id); setDay(''); }} />
              ))}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.days}>
              <Choice title="Все даты" selected={!date} onPress={() => setDay('')} />
              {Array.from(dates, ([iso, name]) => (
                <Choice key={iso} title={name} selected={date === iso} onPress={() => setDay(iso)} />
              ))}
            </ScrollView>
            {date ? <View style={s.group}>
              <Text style={s.caption}>Расписание · время клиники (UTC+5)</Text>
              <View style={s.slotGrid}>
                {onDay.map(slot => (
                  <Text key={slot.id} style={[s.slot, slot.available && s.openSlot]}>
                    {slot.startsAt.slice(11, 16)}{slot.available ? ' свободно' : ' занято'}
                  </Text>
                ))}
              </View>
            </View> : <Text style={s.caption}>Записей: {listed.length} · Выберите дату, чтобы посмотреть свободное время.</Text>}
          </>}
        </View>
      }
      ListEmptyComponent={
        loading ? <ActivityIndicator accessibilityLabel="Загружаем приёмы" color={teal} size="large" /> : failed ? undefined : (
          <View style={s.card}>
            <Text style={s.name}>Записей пока нет</Text>
            <Text style={s.body}>{clinic
              ? 'В режиме пациента запишитесь в выбранную клинику, затем вернитесь и обновите расписание врача.'
              : 'Врач не имеет доступа к клиникам.'}</Text>
          </View>
        )
      }
      renderItem={({ item }) => (
        <Pressable
          testID={'doctor-visit-' + item.id}
          accessibilityRole="button" accessibilityHint="Открыть протокол приёма"
          disabled={loading || !!failed} onPress={() => setSelected(item.id)}
          style={({ pressed }) => [s.card, pressed && s.pressed, (failed || loading) && s.faded]}
        >
          <Summary visit={item} />
          <Text style={[s.link, s.protocolLink]}>{item.status === 'published' ? 'Посмотреть протокол' : 'Открыть протокол'} ›</Text>
        </Pressable>
      )}
    />
  );
}

type EditorProps = DoctorProps & { visit: Appointment; history: Appointment[]; back: () => void; recheck: () => void; onSaved: (v: Appointment) => void };

function Editor({ api, visit, history, back, recheck, onSaved, onEditorState }: EditorProps) {
  const [showHistory, setShowHistory] = useState(false);
  const [protocol, setProtocol] = useState(() => readProtocol(visit.note));
  const note = formatProtocol(protocol);
  const invalid = note.length > limit ? 'Сократите текст: превышен общий лимит в 2 000 знаков.'
    : /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note) ? 'Удалите из текста служебные символы.'
    : !protocol.summary.trim() && protocol.next.trim() ? 'Сначала заполните итог визита.' : '';
  const [dialog, setDialog] = useState<'publish' | 'discard' | null>(null);
  const [saving, setSaving] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const lock = useRef(false);
  const published = visit.status === 'published';
  const dirty = note !== (visit.note ?? '').trim();
  const ready = visit.status === 'draft' && !dirty && !!note && !invalid;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; onEditorState?.('idle'); };
  }, [onEditorState]);

  useEffect(() => {
    onEditorState?.(saving ? 'saving' : dirty ? 'dirty' : 'idle');
  }, [dirty, saving, onEditorState]);

  const exit = needsCheck ? recheck : back;

  const leave = useCallback(() => {
    if (lock.current) return;
    Keyboard.dismiss();
    if (dirty) setDialog('discard');
    else exit();
  }, [exit, dirty]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leave(); return true; });
    return () => sub.remove();
  }, [leave]);

  async function save(publish: boolean) {
    if (lock.current || needsCheck || published || !note || invalid || (publish && (!ready || dialog !== 'publish'))) return;
    lock.current = true;
    Keyboard.dismiss();
    setDialog(null);
    setSaving(true);
    setError('');
    try {
      const { appointment } = await api.update(visit.id, note, publish);
      if (!alive.current) return;
      if (appointment.id !== visit.id || appointment.note !== note || appointment.status !== (publish ? 'published' : 'draft')) {
        throw new Error('Сервер не подтвердил изменение. Обновите список записей.');
      }
      setProtocol(readProtocol(appointment.note));
      onSaved(appointment);
    } catch (e) {
      if (alive.current) {
        setNeedsCheck(true);
        setError(e instanceof Error ? e.message : 'Действие не подтверждено. Обновите список записей.');
      }
    } finally {
      lock.current = false;
      if (alive.current) setSaving(false);
    }
  }

  return (
    <View style={s.screen}>
      <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={s.section}>
          <View style={s.row}>
            <Action title="‹ Приёмы" onPress={leave} secondary disabled={saving} testID="doctor-back" />
            <Text accessibilityRole="header" style={[s.title, s.shrink]}>Протокол</Text>
          </View>
        </View>
        <View style={s.card}>
          <Summary visit={visit} />
          <Pressable testID="doctor-history" accessibilityRole="button"
            accessibilityState={{ expanded: showHistory }} style={s.history}
            onPress={() => setShowHistory(v => !v)}>
            <Text style={s.link}>{showHistory ? 'Скрыть историю' : 'История обращений'} · {history.length}</Text>
          </Pressable>
          {showHistory && (history.length ? history.map(item => (
            <View key={item.id} style={[s.group, s.preview]}>
              <Text style={s.time}>{item.slotLabel} · {item.serviceName}</Text>
              <Text style={s.body}>{item.note}</Text>
            </View>
          )) : <Text style={s.caption}>Нет предыдущих опубликованных протоколов в этой клинике.</Text>)}
        </View>
        <View style={s.card}>
          <Text style={s.name}>Организационный протокол</Text>
          <Text style={s.noticeText}>Учебный шаблон · Без отправки в MyDoc</Text>
          {published ? (
            <>
              <Text selectable style={s.body}>{visit.note}</Text>
              <Text style={s.success} accessibilityLiveRegion="polite">Опубликовано для демопациента. Редактирование закрыто.</Text>
            </>
          ) : (
            <>
              <Text style={s.caption}>Не вводите личные или медицинские данные.</Text>
              <View style={s.group}>
                <Text style={s.subheading}>Итог визита</Text>
                <TextInput
                  testID="doctor-note" accessibilityLabel="Итог визита"
                  multiline maxLength={limit} textAlignVertical="top" editable={!saving && !needsCheck}
                  value={protocol.summary} onChangeText={summary => { setProtocol(p => ({ ...p, summary })); setError(''); }}
                  placeholder="Что уточнили по записи?" placeholderTextColor="#536F74" selectionColor={teal} style={s.field}
                />
              </View>
              <View style={s.group}>
                <Text style={s.subheading}>Следующий шаг <Text style={s.caption}>· необязательно</Text></Text>
                <TextInput
                  testID="doctor-next-step" accessibilityLabel="Следующий шаг, необязательно"
                  maxLength={limit} editable={!saving && !needsCheck} returnKeyType="done"
                  value={protocol.next} onChangeText={next => {
                    setProtocol(p => ({ ...p, next: next.replace(/[\r\n]+/g, ' ') })); setError('');
                  }}
                  placeholder="Что сделать пациенту?" placeholderTextColor="#536F74" selectionColor={teal} style={[s.field, s.single]}
                />
              </View>
              <View style={s.row}>
                {!note ? (
                  <Action title="Вставить пример" secondary disabled={saving || needsCheck} onPress={() => setProtocol(example)} testID="doctor-example" />
                ) : <Text style={[s.caption, s.shrink, s.stateLabel, dirty ? s.unsaved : s.saved]}>{needsCheck ? 'Статус не проверен' : dirty ? 'Есть несохранённые изменения' : 'Черновик сохранён'}</Text>}
                <Text style={s.counter}>{note.length}/{limit}</Text>
              </View>
              {error || invalid ? <Text style={s.error} accessibilityRole="alert">{error || invalid}</Text> : null}
              {needsCheck ? <>
                <Text style={s.caption}>Не повторяйте действие, пока не проверите протокол. При обновлении откроется список приёмов; местные правки не сохранятся.</Text>
                <Action title="Обновить список приёмов" secondary onPress={recheck} testID="doctor-recheck" />
              </> : <Text style={s.caption}>{ready ? 'Пока пациент не видит черновик.' : 'Сначала сохраните черновик. Пациент его не увидит.'}</Text>}
              <Action
                title={saving ? 'Сохраняем…' : 'Сохранить черновик'} testID="doctor-draft"
                secondary={ready} disabled={saving || needsCheck || !dirty || !note || !!invalid} onPress={() => void save(false)}
              />
              <Action title="Опубликовать" testID="doctor-publish" disabled={!ready || saving || needsCheck}
                onPress={() => { Keyboard.dismiss(); setDialog('publish'); }} />
            </>
          )}
        </View>
      </ScrollView>
      <Modal transparent visible={dialog !== null} animationType="fade" onRequestClose={() => setDialog(null)}>
        <View style={s.overlay}>
          <View style={s.dialog} accessibilityViewIsModal>
            <ScrollView style={s.modalBody} contentContainerStyle={s.modalContent}>
              <Text style={s.name} accessibilityRole="header">
                {dialog === 'publish' ? 'Опубликовать протокол?' : 'Выйти без сохранения?'}
              </Text>
              {dialog === 'publish' ? (
                <>
                  <Text style={s.body}>{visit.patientName} · {visit.slotLabel} · № {visitReference(visit.id)}</Text>
                  <View style={s.preview}><Text style={s.body}>{note}</Text></View>
                  <Text style={s.caption}>Демопациент увидит заметку. Изменить её после публикации нельзя. В MyDoc данные не попадут.</Text>
                </>
              ) : <Text style={s.body}>Несохранённый текст будет потерян.</Text>}
            </ScrollView>
            <Action title={dialog === 'publish' ? 'Да, опубликовать' : 'Выйти без сохранения'}
              testID="doctor-confirm" onPress={() => dialog === 'publish' ? void save(true) : exit()} />
            <Action title="Отмена" secondary onPress={() => setDialog(null)} testID="doctor-cancel" />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: canvas },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 16, paddingBottom: 32 },
  section: { gap: 12, marginBottom: 14 },
  card: {
    gap: 12, backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: stroke,
    borderWidth: 1, padding: 16, marginBottom: 12,
  },
  group: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  shrink: { flexShrink: 1 },
  title: { color: ink, fontSize: 23, lineHeight: 30, fontWeight: '700', letterSpacing: -0.5 },
  name: { color: ink, fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.3 },
  subheading: { color: ink, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  visitHeader: { marginBottom: 4 },
  reference: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: muted, letterSpacing: 0.35, fontVariant: ['tabular-nums'] },
  time: { color: darkTeal, fontSize: 16, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  body: { color: ink, fontSize: 16, lineHeight: 23 },
  caption: { color: muted, fontSize: 14, lineHeight: 20 },
  counter: { color: muted, fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  success: {
    color: '#075C50', backgroundColor: '#E0F5EC', borderRadius: 12, padding: 12,
    fontWeight: '600', fontSize: 15, lineHeight: 21,
  },
  error: { color: '#8B2634', backgroundColor: '#FFF0F1', borderRadius: 10, padding: 12, fontSize: 15, lineHeight: 21 },
  history: { minHeight: 44, justifyContent: 'center', borderTopWidth: 1, borderTopColor: stroke, paddingTop: 6 },
  days: { gap: 6 },
  choice: {
    minHeight: 44, justifyContent: 'center', paddingHorizontal: 11, paddingVertical: 6,
    borderRadius: 13, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: stroke,
  },
  chosen: { backgroundColor: deep, borderColor: deep },
  siteChosen: { backgroundColor: '#E0F3EF', borderColor: '#92CCC1' },
  choiceText: { color: ink, fontSize: 14, fontWeight: '600', lineHeight: 20 },
  slotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  slot: {
    flexGrow: 1, flexBasis: '45%', minWidth: 120, backgroundColor: '#E3EBED', color: '#3D5660',
    borderRadius: 10, paddingVertical: 8, paddingHorizontal: 6, textAlign: 'center',
    fontSize: 14, lineHeight: 20, fontWeight: '600', fontVariant: ['tabular-nums'],
  },
  openSlot: { backgroundColor: '#DDF3EB', color: '#035C4C' },
  noticeText: { color: '#734709', fontSize: 14, lineHeight: 20, fontWeight: '500' },
  stateLabel: { fontWeight: '600' },
  unsaved: { color: '#834600' },
  saved: { color: darkTeal },
  tag: {
    flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 6,
    borderRadius: 20, paddingVertical: 5, paddingHorizontal: 10,
  },
  tagText: { flexShrink: 1, fontWeight: '700', fontSize: 13, lineHeight: 18 },
  green: { backgroundColor: '#08665A' },
  blue: { backgroundColor: '#E8F0FD' },
  amber: { backgroundColor: '#FFF0CB' },
  check: { width: 10, height: 6, marginTop: -2, borderColor: '#FFFFFF', borderBottomWidth: 2, borderLeftWidth: 2, transform: [{ rotate: '-45deg' }] },
  pendingDot: { width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: '#925100' },
  bookedDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#37699C' },
  button: {
    minHeight: 48, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 11,
    justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: teal,
  },
  secondary: { minHeight: 44, paddingVertical: 9, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: stroke },
  actionText: { maxWidth: '100%', color: '#FFFFFF', fontWeight: '700', fontSize: 15, lineHeight: 21, textAlign: 'center' },
  link: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: darkTeal },
  protocolLink: { paddingTop: 12, borderTopWidth: 1, borderTopColor: stroke },
  disabled: { backgroundColor: '#E8EFEE' },
  pressed: { opacity: 0.72 },
  faded: { opacity: 0.6 },
  field: {
    borderRadius: 13, borderWidth: 1, borderColor: '#86A6A5', backgroundColor: '#FBFDFD',
    padding: 12, minHeight: 78, maxHeight: 200, color: ink, fontSize: 16, lineHeight: 23,
  },
  single: { minHeight: 50 },
  overlay: { flex: 1, backgroundColor: 'rgba(7,33,36,0.60)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  dialog: { maxHeight: '92%', width: '100%', maxWidth: 480, backgroundColor: '#FFFFFF', borderRadius: 20, padding: 18, gap: 12 },
  modalBody: { flexGrow: 0, flexShrink: 1 },
  modalContent: { gap: 12 },
  preview: { backgroundColor: canvas, padding: 12, borderRadius: 12 },
});
