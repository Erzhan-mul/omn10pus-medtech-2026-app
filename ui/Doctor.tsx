import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, FlatList, Keyboard,
  Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { visitReference, type Api, type Appointment, type Catalog } from '../api';

const ink = '#10243B', teal = '#087E78', muted = '#506578', stroke = '#DCE6EC';
const labels = { booked: 'Запись', draft: 'Черновик', published: 'Опубликовано' } as const;
const example = 'Учебный пример. Вопросы по расписанию уточнены.';
const limit = 2000;

function Status({ visit }: { visit: Appointment }) {
  const done = visit.status === 'published', draft = visit.status === 'draft';
  return (
    <View style={[s.tag, done ? s.green : draft ? s.amber : s.blue]}>
      <Text style={[s.tagText, { color: done ? '#04625D' : draft ? '#855000' : '#28578C' }]}>
        {labels[visit.status]}
      </Text>
    </View>
  );
}

function Choice({ title, selected, onPress }: { title: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }}
      style={({ pressed }) => [s.choice, selected && s.chosen, pressed && s.pressed]} onPress={onPress}
    >
      <Text style={[s.choiceText, selected && { color: 'white' }]}>{title}</Text>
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
      <Text style={[s.actionText, secondary && { color: '#04625D' }, disabled && { color: muted }]}>{title}</Text>
    </Pressable>
  );
}

function Summary({ visit }: { visit: Appointment }) {
  return (
    <View style={s.group}>
      <View style={s.row}>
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
              <Text style={s.caption}>Доступные клиники</Text>
              {catalog.clinics.map(c => (
                <Choice key={c.id} title={c.name} selected={clinic === c.id}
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
              <Text style={s.body}>{onDay.map(slot =>
                slot.startsAt.slice(11, 16) + (slot.available ? ' свободно' : ' занято')).join('   ')}</Text>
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
          <Text style={s.link}>{item.status === 'published' ? 'Посмотреть протокол' : 'Открыть протокол'} ›</Text>
        </Pressable>
      )}
    />
  );
}

type EditorProps = DoctorProps & { visit: Appointment; history: Appointment[]; back: () => void; onSaved: (v: Appointment) => void };

function Editor({ api, visit, history, back, onSaved, onEditorState }: EditorProps) {
  const [showHistory, setShowHistory] = useState(false);
  const [note, setNote] = useState(visit.note ?? '');
  const [dialog, setDialog] = useState<'publish' | 'discard' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const lock = useRef(false);
  const published = visit.status === 'published';
  const dirty = note.trim() !== (visit.note ?? '').trim();
  const ready = visit.status === 'draft' && !dirty && !!note.trim();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; onEditorState?.('idle'); };
  }, [onEditorState]);

  useEffect(() => {
    onEditorState?.(saving ? 'saving' : dirty ? 'dirty' : 'idle');
  }, [dirty, saving, onEditorState]);

  const leave = useCallback(() => {
    if (lock.current) return;
    Keyboard.dismiss();
    if (dirty) setDialog('discard');
    else back();
  }, [back, dirty]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leave(); return true; });
    return () => sub.remove();
  }, [leave]);

  async function save(publish: boolean) {
    if (lock.current || published || !note.trim() || (publish && (!ready || dialog !== 'publish'))) return;
    lock.current = true;
    Keyboard.dismiss();
    setDialog(null);
    setSaving(true);
    setError('');
    try {
      const { appointment } = await api.update(visit.id, note.trim(), publish);
      if (!alive.current) return;
      if (appointment.id !== visit.id || appointment.status !== (publish ? 'published' : 'draft')) {
        throw new Error('Сервер не подтвердил изменение. Обновите список записей.');
      }
      setNote(appointment.note ?? '');
      onSaved(appointment);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Действие не подтверждено. Обновите список записей.');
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
            <View key={item.id} style={s.group}>
              <Text style={s.time}>{item.slotLabel} · {item.serviceName}</Text>
              <Text style={s.body}>{item.note}</Text>
            </View>
          )) : <Text style={s.caption}>Нет предыдущих опубликованных протоколов в этой клинике.</Text>)}
        </View>
        <View style={s.card}>
          <Text style={s.name}>Организационная заметка</Text>
          <Text style={s.noticeText}>Учебный шаблон · Без отправки в MyDoc</Text>
          {published ? (
            <>
              <Text selectable style={s.body}>{visit.note}</Text>
              <Text style={s.success} accessibilityLiveRegion="polite">Опубликовано для демопациента. Редактирование закрыто.</Text>
            </>
          ) : (
            <>
              <Text style={s.caption}>Только учебный пример. Не вводите личные или медицинские данные.</Text>
              <TextInput
                testID="doctor-note" accessibilityLabel="Организационная заметка"
                multiline maxLength={limit} textAlignVertical="top" editable={!saving}
                value={note} onChangeText={t => { setNote(t); setError(''); }}
                placeholder="Добавьте заметку о визите" placeholderTextColor="#647A8B" style={s.field}
              />
              <View style={s.row}>
                {!note.trim() ? (
                  <Action title="Вставить пример" secondary disabled={saving} onPress={() => setNote(example)} testID="doctor-example" />
                ) : <Text style={[s.caption, s.shrink]}>{dirty ? 'Есть несохранённые изменения' : 'Черновик сохранён'}</Text>}
                <Text style={s.caption}>{note.length}/{limit}</Text>
              </View>
              {error ? <Text style={s.error} accessibilityRole="alert">{error}</Text> : null}
              <Text style={s.caption}>{ready ? 'Пока пациент не видит черновик.' : 'Сначала сохраните черновик. Пациент его не увидит.'}</Text>
              <Action
                title={saving ? 'Сохраняем…' : 'Сохранить черновик'} testID="doctor-draft"
                secondary={ready} disabled={saving || !dirty || !note.trim()} onPress={() => void save(false)}
              />
              <Action title="Опубликовать" testID="doctor-publish" disabled={!ready || saving}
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
                <View style={s.preview}><Text style={s.body}>{note.trim()}</Text></View>
                <Text style={s.caption}>Демопациент увидит заметку. Изменить её после публикации нельзя. В MyDoc данные не попадут.</Text>
              </>
            ) : <Text style={s.body}>Несохранённый текст будет потерян.</Text>}
            </ScrollView>
            <Action title={dialog === 'publish' ? 'Да, опубликовать' : 'Выйти без сохранения'}
              testID="doctor-confirm" onPress={() => dialog === 'publish' ? void save(true) : back()} />
            <Action title="Отмена" secondary onPress={() => setDialog(null)} testID="doctor-cancel" />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F3F7FA' },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 16, paddingBottom: 32 },
  section: { gap: 12, marginBottom: 14 },
  card: { gap: 12, backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: stroke, borderWidth: 1, padding: 16, marginBottom: 12 },
  group: { gap: 5 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  shrink: { flexShrink: 1 },
  title: { color: ink, fontSize: 25, fontWeight: '700', letterSpacing: -0.6 },
  name: { color: ink, fontSize: 18, lineHeight: 24, fontWeight: '700' },
  reference: { fontSize: 13, fontWeight: '600', color: muted, letterSpacing: 0.3 },
  time: { color: '#086B65', fontSize: 15, fontWeight: '700' },
  body: { color: ink, fontSize: 16, lineHeight: 23 },
  caption: { color: muted, fontSize: 14, lineHeight: 20 },
  success: { color: '#04625D', fontWeight: '600', fontSize: 15, lineHeight: 21 },
  error: { color: '#9B232F', fontSize: 15, lineHeight: 21 },
  history: { minHeight: 44, justifyContent: 'center', borderTopWidth: 1, borderTopColor: stroke },
  days: { gap: 7 },
  choice: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: stroke },
  chosen: { backgroundColor: teal, borderColor: teal },
  choiceText: { color: ink, fontSize: 14, fontWeight: '600' },
  noticeText: { color: '#794708', backgroundColor: '#FFF1D5', borderRadius: 8, padding: 9, fontSize: 13, lineHeight: 18, fontWeight: '500' },
  tag: { borderRadius: 10, paddingVertical: 5, paddingHorizontal: 9, alignSelf: 'flex-start' },
  tagText: { fontWeight: '700', fontSize: 13 },
  green: { backgroundColor: '#DDF4F0' }, blue: { backgroundColor: '#EBF2FF' }, amber: { backgroundColor: '#FFF1D5' },
  button: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 11, justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: teal },
  secondary: { backgroundColor: '#E1F2F0' },
  actionText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15, textAlign: 'center' },
  link: { fontSize: 15, fontWeight: '700', color: '#046D68', marginTop: 2 },
  disabled: { backgroundColor: '#E8EEF2' }, pressed: { opacity: 0.7 }, faded: { opacity: 0.55 },
  field: { borderRadius: 12, borderWidth: 1, borderColor: '#9BAEBE', padding: 12, minHeight: 100, maxHeight: 200, color: ink, fontSize: 16, lineHeight: 22 },
  overlay: { flex: 1, backgroundColor: 'rgba(16,36,59,.55)', justifyContent: 'center', alignItems: 'center', padding: 18 },
  dialog: { maxHeight: '92%', width: '100%', maxWidth: 480, backgroundColor: 'white', borderRadius: 20, padding: 20, gap: 14 },
  modalBody: { flexGrow: 0, flexShrink: 1 },
  modalContent: { gap: 12 },
  preview: { backgroundColor: '#F3F7FA', padding: 12, borderRadius: 10 },
});
