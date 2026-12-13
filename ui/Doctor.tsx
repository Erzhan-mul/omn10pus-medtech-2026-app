import { useLocale, type Lang } from './locale';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, FlatList, Keyboard,
  Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions,
} from 'react-native';
import { Text, TextInput } from './typography';
import { PressMotion } from './PressMotion';
import { StudioHeader } from './StudioBackdrop';
import { visitReference, type Api, type Appointment, type Catalog } from '../api';
import { useTheme, type Palette, shape } from './theme';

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
  const { t } = useLocale();
  const s = useStyles();
  const { palette: p } = useTheme();
  const published = visit.status === 'published', draft = visit.status === 'draft';
  const color = published ? p.success : draft ? p.warning : p.doctor;
  const backgroundColor = published ? p.successTint : draft ? p.warningTint : p.doctorTint;
  return (
    <View style={[s.tag, { backgroundColor }]}>
      <View accessible={false} style={published ? s.check : [s.dot, { backgroundColor: color }]} />
      <Text style={[s.tagText, { color }]}>{visit.status === "booked" ? t("Запись подтверждена") : t(labels[visit.status])}</Text>
    </View>
  );
}

const dayKey = (iso?: string) => iso?.split('T')[0] ?? '';
const weekdays = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function recordCount(count: number, t: (key: string) => string, lang: Lang) {
  if (lang !== "ru") return count + t(count === 1 ? " запись" : " записей");
  const tail = count % 100;
  if (tail >= 11 && tail <= 14) return count + t(' записей');
  return count + t(count % 10 === 1 ? ' запись' : count % 10 >= 2 && count % 10 <= 4 ? ' записи' : ' записей');
}

function DateChoice({ title, day, count, selected, onPress }: {
  title: string; day?: string; count: number; selected: boolean; onPress: () => void;
}) {
  const s = useStyles();
  const { t, lang } = useLocale();
  return (
    <PressMotion testID={day ? "doctor-date-" + day : "doctor-date-all"} selected={selected} contentStyle={s.dateMotion} accessibilityRole="radio" aria-checked={selected}
      accessibilityLabel={title + ', ' + recordCount(count, t, lang)}
      style={({ pressed }) => [s.choice, selected && s.chosen, pressed && (selected ? s.activePress : s.datePress)]} onPress={onPress}
    >
      <Text style={[s.choiceText, selected && s.inverse]}>{title}</Text>
      <Text style={[s.choiceCount, selected && s.inverse]}>{recordCount(count, t, lang)}</Text>
    </PressMotion>
  );
}

function ClinicMark() {
  const s = useStyles();
  return (
    <View style={s.clinicMark} accessible={false}>
      <View style={s.building}>
        <View style={s.cross} />
        <View style={[s.cross, s.vertical]} />
        <View style={s.door} />
      </View>
    </View>
  );
}

type ActionProps = {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; testID?: string;
};
function Action({ title, onPress, disabled, secondary, testID }: ActionProps) {
  const s = useStyles();
  const { palette: p } = useTheme();
  return (
    <Pressable
      testID={testID} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.button, secondary && s.secondary, disabled && s.disabled, pressed && s.pressed]}
    >
      <Text style={[s.actionText, secondary && s.secondaryText, disabled && { color: p.muted }]}>{title}</Text>
    </Pressable>
  );
}

function Summary({ visit }: { visit: Appointment }) {
  const { t, visitTime } = useLocale();
  const s = useStyles();
  return (
    <View style={s.summary}>
      <View style={s.row}>
        <Text style={s.time}>{visitTime(visit.startsAt, visit.slotLabel)}</Text>
        <Status visit={visit} />
      </View>
      <View style={s.group}>
        <View style={s.row}>
          <Text style={[s.name, s.shrink]}>{t(visit.patientName)}</Text>
          <Text style={s.reference}>№ {visitReference(visit.id)}</Text>
        </View>
        <Text style={s.body}>{t(visit.serviceName)}</Text>
        <Text style={s.caption}>{t(visit.clinicName)} · {t(visit.doctorName)}</Text>
      </View>
    </View>
  );
}

type DoctorProps = { api: Api; onEditorState?: (state: 'idle' | 'dirty' | 'saving') => void };

export default function Doctor({ api, onEditorState }: DoctorProps) {
  const { t, dayLabel, lang } = useLocale();
  const s = useStyles();
  const { palette: p } = useTheme();
  const compact = useWindowDimensions().width < 360;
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
      if (request.current === version) {
        const message = e instanceof Error ? e.message : 'Не удалось обновить список.';
        if (/Сессия истекла|недоступно для этой роли/.test(message)) {
          setVisits([]);
          setCatalog({ clinics: [], slots: [], services: [] });
          setClinic('');
          setDay('');
          setSelected(null);
          setFailed('Нет доступа. Смените роль, чтобы открыть кабинет заново.');
        } else {
          setFailed(message);
        }
      }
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
  // A published visit may predate the catalog's open booking window.
  const counts = new Map<string, number>();
  for (const v of roster) {
    const iso = dayKey(v.startsAt);
    if (!iso) continue;
    counts.set(iso, (counts.get(iso) ?? 0) + 1);
    if (!dates.has(iso)) dates.set(iso, v.slotLabel.split(' · ')[0]);
  }
  const date = dates.has(day) ? day : '';
  const onDay = slots.filter(slot => dayKey(slot.startsAt) === date)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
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
      style={s.screen} contentContainerStyle={[s.page, compact && s.compact]} data={listed}
      keyExtractor={v => String(v.id)} refreshing={loading} onRefresh={refresh}
      ListHeaderComponent={
        <View style={s.section}>
          <StudioHeader role="doctor" title={t("Приёмы")}>
            <Pressable testID="doctor-refresh" accessibilityRole="button" accessibilityLabel={t("Обновить приёмы")}
              accessibilityState={{ disabled: loading, busy: loading }} disabled={loading} onPress={refresh}
              style={({ pressed }) => [s.refreshIcon, pressed && s.pressed]}>
              {loading ? <ActivityIndicator size="small" color={p.doctor} /> : (
                <View accessible={false} style={s.refreshCircle}><View style={s.refreshArrow} /></View>
              )}
            </Pressable>
          </StudioHeader>
          {failed ? <Text accessibilityRole="alert" style={s.error}>{t(failed)} {t("Обновите расписание.")}</Text> : null}
          {!!catalog.clinics.length && <>
            <View style={s.calendar}>
              {catalog.clinics.map(c => (
                <Pressable key={c.id} testID={'doctor-site-' + c.id}
                  accessibilityRole="radio" aria-checked={clinic === c.id}
                  style={({ pressed }) => [s.clinic, pressed && s.pressed]}
                  onPress={() => { setClinic(c.id); setDay(''); }}
                >
                  <ClinicMark />
                  <View style={s.clinicText}>
                    <Text style={s.subheading}>{t(c.name)}</Text>
                    <Text style={s.caption}>{t(c.address)}</Text>
                  </View>
                  {catalog.clinics.length > 1 && (
                    <View accessible={false} style={[s.radio, clinic === c.id && s.radioActive]} />
                  )}
                </Pressable>
              ))}
              <View style={s.calendarHeader}>
                <Text style={s.subheading}>{t("Расписание")}</Text>
                <Text style={s.caption}>{t("Время клиники · UTC+5")}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                style={s.rail} contentContainerStyle={s.days}>
                <DateChoice title={t("Все даты")} count={roster.length} selected={!date} onPress={() => setDay('')} />
                {Array.from(dates, ([iso, name]) => (
                  <DateChoice key={iso} day={iso} title={dayLabel(iso, weekdays[new Date(iso + 'T12:00:00Z').getUTCDay()] + ', ' + name, true)}
                    count={counts.get(iso) ?? 0} selected={date === iso} onPress={() => setDay(iso)} />
                ))}
              </ScrollView>
              {!!date && (onDay.length ? <View style={s.slotGrid}>
                {onDay.map(slot => (
                  <Text key={slot.id} style={[s.slot, slot.available && s.openSlot]}>
                    {slot.startsAt.slice(11, 16)}{slot.available ? t(" свободно") : t(" занято")}
                  </Text>
                ))}
              </View> : <Text style={s.caption}>{t("Расписание на эту дату недоступно.")}</Text>)}
            </View>
            <View style={s.row}>
              <Text style={s.subheading} accessibilityRole="header">{t("Журнал приёмов")}</Text>
              <Text style={s.caption}>{recordCount(listed.length, t, lang)}</Text>
            </View>
          </>}
        </View>
      }
      ListEmptyComponent={
        loading ? <ActivityIndicator accessibilityLabel={t("Загружаем приёмы")} color={p.doctor} size="large" /> : failed ? undefined : (
          <View style={s.card}>
            <Text style={s.name}>{date ? t("На эту дату записей нет") : t("Записей пока нет")}</Text>
            <Text style={s.body}>{date ? t("Выберите другую дату или откройте все записи.") : clinic
              ? t("В режиме пациента запишитесь в выбранную клинику, затем вернитесь и обновите расписание врача.")
              : t("Врач не имеет доступа к клиникам.")}</Text>
            {!!date && <Action title={t("Все даты")} secondary onPress={() => setDay('')} />}
          </View>
        )
      }
      renderItem={({ item }) => (
        <Pressable
          testID={'doctor-visit-' + item.id}
          accessibilityRole="button" accessibilityHint={t("Открыть протокол приёма")}
          disabled={loading || !!failed} onPress={() => setSelected(item.id)}
          style={({ pressed }) => [s.card, pressed && s.pressed, (failed || loading) && s.faded]}
        >
          <Summary visit={item} />
          <View style={s.protocolLink}>
            <Text style={[s.link, s.shrink]}>{item.status === 'published' ? t("Посмотреть протокол") : t("Открыть протокол")}</Text>
            <View accessible={false} style={s.chevron} />
          </View>
        </Pressable>
      )}
    />
  );
}

type EditorProps = DoctorProps & { visit: Appointment; history: Appointment[]; back: () => void; recheck: () => void; onSaved: (v: Appointment) => void };

function Editor({ api, visit, history, back, recheck, onSaved, onEditorState }: EditorProps) {
  const { t, visitTime, noteText } = useLocale();
  const s = useStyles();
  const { palette: p } = useTheme();
  const compact = useWindowDimensions().width < 360;
  const [focus, setFocus] = useState<keyof Protocol | null>(null);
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
      <ScrollView contentContainerStyle={[s.page, compact && s.compact]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={s.section}>
          <View style={s.row}>
            <Action title={t("‹ Приёмы")} onPress={leave} secondary disabled={saving} testID="doctor-back" />
            <Text accessibilityRole="header" style={[s.title, s.shrink]}>{t("Протокол")}</Text>
          </View>
        </View>
        <View style={s.card}>
          <Summary visit={visit} />
          <Pressable testID="doctor-history" accessibilityRole="button"
            aria-expanded={showHistory} style={s.history}
            onPress={() => setShowHistory(v => !v)}>
            <Text style={[s.link, s.shrink]}>{showHistory ? t("Скрыть историю") : t("История обращений")} · {history.length}</Text>
            <View accessible={false} style={[s.chevron, showHistory ? s.up : s.down]} />
          </Pressable>
          {showHistory && (history.length ? history.map(item => (
            <View key={item.id} style={[s.group, s.preview]}>
              <Text style={s.time}>{visitTime(item.startsAt, item.slotLabel)} · {t(item.serviceName)}</Text>
              <Text style={s.body}>{item.note ? noteText(item.note) : ""}</Text>
            </View>
          )) : <Text style={s.caption}>{t("Нет предыдущих опубликованных протоколов в этой клинике.")}</Text>)}
        </View>
        <View style={s.card}>
          <Text style={s.name}>{t("Организационный протокол")}</Text>
          <Text style={s.noticeText}>{t("Учебный шаблон · Без отправки в MyDoc")}</Text>
          {published ? (
            <>
              <View style={s.group}>
                <Text style={s.subheading}>{t("Итог визита")}</Text>
                <Text selectable style={s.body}>{protocol.summary || t("Текст недоступен")}</Text>
              </View>
              {!!protocol.next && <View style={s.group}>
                <Text style={s.subheading}>{t("Следующий шаг")}</Text>
                <Text selectable style={s.body}>{protocol.next}</Text>
              </View>}
              <Text style={s.success} accessibilityLiveRegion="polite">{t("Опубликовано для демопациента. Редактирование закрыто.")}</Text>
            </>
          ) : (
            <>
              <Text style={s.caption}>{t("Не вводите личные или медицинские данные.")}</Text>
              <View style={s.group}>
                <Text style={s.subheading}>{t("Итог визита")}</Text>
                <TextInput
                  testID="doctor-note" accessibilityLabel={t("Итог визита")}
                  multiline maxLength={limit} textAlignVertical="top" editable={!saving && !needsCheck}
                  value={protocol.summary} onChangeText={summary => { setProtocol(p => ({ ...p, summary })); setError(''); }}
                  placeholder={t("Что уточнили по записи?")} placeholderTextColor={p.muted} selectionColor={p.doctor}
                  onFocus={() => setFocus('summary')} onBlur={() => setFocus(null)}
                  style={[s.field, focus === 'summary' && s.focused]}
                />
              </View>
              <View style={s.group}>
                <Text style={s.subheading}>{t("Следующий шаг")}<Text style={s.caption}>{t("· необязательно")}</Text></Text>
                <TextInput
                  testID="doctor-next-step" accessibilityLabel={t("Следующий шаг, необязательно")}
                  maxLength={limit} editable={!saving && !needsCheck} returnKeyType="done"
                  value={protocol.next} onChangeText={next => {
                    setProtocol(p => ({ ...p, next: next.replace(/[\r\n]+/g, ' ') })); setError('');
                  }}
                  placeholder={t("Что сделать пациенту?")} placeholderTextColor={p.muted} selectionColor={p.doctor}
                  onFocus={() => setFocus('next')} onBlur={() => setFocus(null)}
                  style={[s.field, s.single, focus === 'next' && s.focused]}
                />
              </View>
              <View style={s.row}>
                {!note ? (
                  <Action title={t("Вставить пример")} secondary disabled={saving || needsCheck} onPress={() => setProtocol({ summary: t(example.summary), next: t(example.next) })} testID="doctor-example" />
                ) : <Text style={[s.caption, s.shrink, s.stateLabel, needsCheck || dirty ? s.unsaved : s.saved]}>{needsCheck ? t("Статус не проверен") : dirty ? t("Есть несохранённые изменения") : t("Черновик сохранён")}</Text>}
                <Text style={s.counter}>{note.length}/{limit}</Text>
              </View>
              {error || invalid ? <Text style={s.error} accessibilityRole="alert">{t(error || invalid)}</Text> : null}
              {needsCheck ? <>
                <Text style={s.caption}>{t("Не повторяйте действие, пока не проверите протокол. При обновлении откроется список приёмов; местные правки не сохранятся.")}</Text>
                <Action title={t("Обновить список приёмов")} secondary onPress={recheck} testID="doctor-recheck" />
              </> : <Text style={s.caption}>{ready ? t("Пока пациент не видит черновик.") : t("Сначала сохраните черновик. Пациент его не увидит.")}</Text>}
              <Action
                title={saving && !ready ? t("Сохраняем…") : t("Сохранить черновик")} testID="doctor-draft"
                secondary={ready} disabled={saving || needsCheck || !dirty || !note || !!invalid} onPress={() => void save(false)}
              />
              <Action title={saving && ready ? t("Публикуем…") : t("Опубликовать")} testID="doctor-publish" disabled={!ready || saving || needsCheck}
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
                {dialog === 'publish' ? t("Опубликовать протокол?") : t("Выйти без сохранения?")}
              </Text>
              {dialog === 'publish' ? (
                <>
                  <Text style={s.body}>{t(visit.patientName)} · {visitTime(visit.startsAt, visit.slotLabel)} · № {visitReference(visit.id)}</Text>
                  <View style={s.preview}><Text style={s.body}>{noteText(note)}</Text></View>
                  <Text style={s.caption}>{t("Демопациент увидит заметку. Изменить её после публикации нельзя. В MyDoc данные не попадут.")}</Text>
                </>
              ) : <Text style={s.body}>{t("Несохранённый текст будет потерян.")}</Text>}
            </ScrollView>
            <Action title={dialog === 'publish' ? t("Да, опубликовать") : t("Выйти без сохранения")}
              testID="doctor-confirm" onPress={() => dialog === 'publish' ? void save(true) : exit()} />
            <Action title={t("Отмена")} secondary onPress={() => setDialog(null)} testID="doctor-cancel" />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (p: Palette, dark: boolean) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: p.canvas },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 14, paddingBottom: 32 },
  compact: { paddingHorizontal: 14 },
  section: { gap: 14, marginBottom: 12 },
  refreshIcon: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center',
    backgroundColor: p.surface, borderRadius: shape.button, borderColor: p.line, borderWidth: 1 },
  refreshCircle: { width: 18, height: 18, borderRadius: 9, borderColor: p.doctor, borderWidth: 2,
    borderRightColor: 'transparent', transform: [{ rotate: '20deg' }] },
  refreshArrow: { position: 'absolute', right: -2, top: -3, width: 7, height: 7,
    borderRightWidth: 2, borderBottomWidth: 2, borderColor: p.doctor },
  calendar: {
    backgroundColor: p.surface, borderRadius: shape.card, borderWidth: 1, borderColor: p.line,
    paddingHorizontal: 16, paddingBottom: 16, paddingTop: 12, gap: 12, overflow: 'hidden',
    boxShadow: '0px 3px 13px rgba(22,50,94,0.055)',
  },
  clinic: { flexDirection: 'row', minHeight: 48, alignItems: 'center', gap: 12 },
  clinicMark: {
    width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
    borderRadius: 14, backgroundColor: p.doctorTint,
  },
  building: { width: 18, height: 22, borderRadius: 4, borderWidth: 2, borderColor: p.doctor, alignItems: 'center' },
  cross: { position: 'absolute', top: 6, width: 8, height: 2, backgroundColor: p.doctor, borderRadius: 1 },
  vertical: { transform: [{ rotate: '90deg' }] },
  door: { position: 'absolute', bottom: 0, width: 6, height: 5, backgroundColor: p.doctor, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  clinicText: { flex: 1, gap: 2 },
  radio: { width: 20, height: 20, borderWidth: 1, borderColor: p.muted, borderRadius: 10 },
  radioActive: { borderColor: p.doctor, borderWidth: 6 },
  calendarHeader: {
    paddingTop: 12, borderTopColor: p.line, borderTopWidth: 1, flexDirection: 'row',
    alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, rowGap: 2,
  },
  rail: { flexGrow: 0, marginHorizontal: -16 },
  days: { gap: 8, paddingHorizontal: 16 },
  choice: {
    minHeight: 62, minWidth: 86, justifyContent: 'center', alignItems: 'center', gap: 2,
    paddingVertical: 9, paddingHorizontal: 12, borderRadius: shape.button, borderWidth: 1,
    backgroundColor: p.surface, borderColor: p.line,
  },
  chosen: { backgroundColor: p.filledDoctor, borderColor: p.filledDoctor, boxShadow: '0px 2px 7px rgba(23,85,181,0.18)' },
  dateMotion: { alignItems: 'center', gap: 2 },
  datePress: { backgroundColor: p.doctorTint, borderColor: p.doctor },
  activePress: { opacity: 0.82 },
  choiceText: { color: p.heading, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  choiceCount: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  inverse: { color: p.onFill },
  slotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: {
    flexGrow: 1, flexBasis: '45%', minWidth: 114, backgroundColor: p.canvas, color: p.muted,
    borderRadius: shape.input, paddingVertical: 9, paddingHorizontal: 4, textAlign: 'center',
    fontSize: 13, lineHeight: 19, fontWeight: '600', fontVariant: ['tabular-nums'],
  },
  openSlot: { backgroundColor: p.successTint, color: p.success },
  card: {
    gap: 14, backgroundColor: p.surface, borderRadius: shape.card, borderColor: p.line,
    borderWidth: 1, padding: 17, marginBottom: 12, boxShadow: '0px 2px 12px rgba(22,50,94,0.05)',
  },
  group: { gap: 6 },
  summary: { gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, rowGap: 6, flexWrap: 'wrap' },
  shrink: { flexShrink: 1 },
  title: { color: p.heading, fontSize: 28, lineHeight: 35, fontWeight: '700', letterSpacing: -0.7 },
  name: { color: p.heading, fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: -0.35 },
  subheading: { color: p.heading, fontSize: 16, lineHeight: 21, fontWeight: '600' },
  reference: { fontSize: 13, lineHeight: 19, fontWeight: '500', color: p.muted, fontVariant: ['tabular-nums'] },
  time: { color: p.doctor, fontSize: 16, lineHeight: 21, fontWeight: '700', fontVariant: ['tabular-nums'] },
  body: { color: p.body, fontSize: 15, lineHeight: 22, fontWeight: '400' },
  caption: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  counter: { color: p.muted, fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  success: {
    color: p.success, backgroundColor: p.successTint, borderRadius: shape.input, padding: 12,
    fontWeight: '600', fontSize: 15, lineHeight: 22,
  },
  error: { color: p.error, backgroundColor: p.errorTint, borderRadius: shape.input, padding: 12, fontSize: 15, lineHeight: 22 },
  history: {
    minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    borderTopWidth: 1, borderTopColor: p.line, paddingTop: 10, paddingRight: 5,
  },
  noticeText: {
    color: p.doctor, backgroundColor: p.doctorTint, borderRadius: shape.input,
    paddingHorizontal: 12, paddingVertical: 9, fontSize: 13, lineHeight: 19, fontWeight: '500',
  },
  stateLabel: { fontWeight: '600' },
  unsaved: { color: p.warning },
  saved: { color: p.success },
  tag: {
    flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 6,
    borderRadius: 20, paddingVertical: 5, paddingHorizontal: 10,
  },
  tagText: { flexShrink: 1, fontWeight: '600', fontSize: 13, lineHeight: 19 },
  check: { width: 10, height: 6, marginTop: -2, borderColor: p.success, borderBottomWidth: 2, borderLeftWidth: 2, transform: [{ rotate: '-45deg' }] },
  dot: { width: 7, height: 7, borderRadius: 4 },
  button: {
    minHeight: 50, maxWidth: '100%', paddingHorizontal: 16, paddingVertical: 12,
    justifyContent: 'center', alignItems: 'center', borderRadius: shape.button, backgroundColor: p.filledDoctor,
  },
  secondary: { minHeight: 48, paddingVertical: 10, backgroundColor: p.surface, borderWidth: 1, borderColor: p.line },
  actionText: { maxWidth: '100%', color: p.onFill, fontWeight: '600', fontSize: 16, lineHeight: 21, textAlign: 'center' },
  secondaryText: { color: p.doctor, fontSize: 15, lineHeight: 22 },
  link: { fontSize: 15, lineHeight: 22, fontWeight: '600', color: p.doctor },
  protocolLink: {
    paddingTop: 13, borderTopWidth: 1, borderTopColor: p.line, paddingRight: 5, gap: 8,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  chevron: {
    width: 9, height: 9, borderTopWidth: 2, borderRightWidth: 2, borderColor: p.doctor,
    transform: [{ rotate: '45deg' }],
  },
  down: { transform: [{ rotate: '135deg' }] },
  up: { transform: [{ rotate: '-45deg' }] },
  disabled: { backgroundColor: p.inactive, borderColor: p.inactive },
  pressed: { opacity: 0.76 },
  faded: { opacity: 0.6 },
  field: {
    borderRadius: shape.input, borderWidth: 1, borderColor: p.field, backgroundColor: p.surface,
    padding: 12, minHeight: 94, maxHeight: 200, color: p.body, fontSize: 16, lineHeight: 22,
  },
  focused: { borderColor: p.doctor, borderWidth: 2, padding: 11 },
  single: { minHeight: 50 },
  overlay: { flex: 1, backgroundColor: dark ? 'rgba(5,8,17,0.75)' : 'rgba(6,20,52,0.48)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  dialog: { maxHeight: '92%', width: '100%', maxWidth: 480, backgroundColor: p.surface, borderRadius: shape.card, padding: 20, gap: 12 },
  modalBody: { flexGrow: 0, flexShrink: 1 },
  modalContent: { gap: 12 },
  preview: { backgroundColor: p.canvas, padding: 12, borderRadius: shape.input },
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
