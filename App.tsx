import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Platform,
  Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { login, type Api, type Role } from './api';
import Patient from './ui/Patient';
import Doctor from './ui/Doctor';
import MyDocPilot, { pilotEnabled } from './ui/MyDocPilot';

declare const process: { env: { EXPO_PUBLIC_DEMO_URL?: string } };

const teal = '#087D73';
const ink = '#102B35';
const paper = '#F2F7F7';
const muted = '#4A656C';
const deep = '#0D353B';
const line = '#DCE9E8';
const roles = [
  { role: 'patient', title: 'Пациент', description: 'Записаться на приём и посмотреть результаты' },
  { role: 'doctor', title: 'Врач', description: 'Открыть расписание и заполнить протокол' },
] as const;
type Session = { role: Role; api: Api; name: string };
const configuredURL = process.env.EXPO_PUBLIC_DEMO_URL?.trim() || '';

// This field is for a synthetic demo server, never the clinical system.
// Refuse pasted invite links, embedded secrets and public cleartext URLs.
function demoOrigin(input: string): string | null {
  const value = input.trim().replace(/\/+$/, '');
  if (!value) return '';
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || /(^|\.)(my-doc|mydoc)\.kz$/.test(host)) return null;
    const local = /^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(host);
    if (url.protocol !== 'https:' && !local) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function DemoBadge({ onDark = false }: { onDark?: boolean }) {
  return (
    <View style={[s.banner, onDark && s.heroBadge]}>
      <View style={[s.dot, onDark && s.brightDot]} />
      <Text style={[s.bannerText, onDark && s.badgeText]}>Демо · Вымышленные данные</Text>
    </View>
  );
}

function RoleIcon({ patient }: { patient: boolean }) {
  return (
    <View style={[s.iconBox, patient && s.iconPatient]} accessible={false}>
      {patient ? (
        <>
          <View style={s.head} />
          <View style={s.shoulders} />
        </>
      ) : (
        <View style={s.caseBody}>
          <View style={s.handle} />
          <View style={s.plus} />
          <View style={[s.plus, s.plusSide]} />
        </View>
      )}
    </View>
  );
}

export default function App() {
  const [pilot, setPilot] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [editor, setEditor] = useState<'idle' | 'dirty' | 'saving'>('idle');
  const [pending, setPending] = useState<Role | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [draft, setDraft] = useState(configuredURL);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A cancelled or slow login must not reopen a role after switching.
  function invalidate() {
    attempt.current += 1;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  function reset() {
    invalidate();
    Keyboard.dismiss();
    setPending(null);
    setSession(null);
    setEditor('idle');
    setError('');
    setExpanded(false);
    // Synthetic records live in the API module. Never hold on to a previous role's UI.
  }

  useEffect(() => () => invalidate(), []);
  useEffect(() => {
    if (Platform.OS !== 'android' || editor !== 'idle' || !(session || pending || expanded)) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      reset();
      return true;
    });
    return () => subscription.remove();
  }, [session, pending, expanded, editor]);

  function applyMode(input: string) {
    const next = demoOrigin(input);
    if (next === null) {
      setError('Укажите адрес демостенда в формате https://имя-сервера без пути, логина или ключа.');
      return;
    }
    reset();
    setBaseUrl(next);
    setDraft(next || configuredURL);
  }

  async function enter(role: Role) {
    invalidate();
    const id = attempt.current;
    Keyboard.dismiss();
    setError('');
    setExpanded(false);
    setPending(role);
    timer.current = setTimeout(() => {
      if (id !== attempt.current) return;
      invalidate();
      setPending(null);
      setError('Сервер не ответил. Проверьте подключение или выберите режим на этом устройстве.');
    }, 12000);
    try {
      const { api, name } = await login(role, baseUrl);
      if (id !== attempt.current) return;
      setSession({ role, api, name });
    } catch {
      if (id !== attempt.current) return;
      setError(baseUrl
        ? 'Не удалось войти. Проверьте адрес демостенда и сеть. Для повтора нажмите на карточку.'
        : 'Не удалось открыть кабинет. Выберите роль ещё раз.');
    } finally {
      if (id === attempt.current) {
        invalidate();
        setPending(null);
      }
    }
  }

  const mode = baseUrl ? 'Общий демостенд' : 'На этом устройстве';
  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="dark-content" />
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {pilotEnabled && pilot ? (
          <MyDocPilot onClose={() => setPilot(false)} />
        ) : session ? (
          <View style={s.flex}>
            <DemoBadge />
            <View style={s.toolbar}>
              <View style={s.flex}>
                <Text style={s.identity} numberOfLines={1}>
                  {session.role === 'patient' ? 'Пациент · ' + session.name : session.name}
                </Text>
                <Text style={s.sub}>{mode}</Text>
              </View>
              <Pressable
                accessibilityRole="button" accessibilityLabel="Выйти и сменить роль"
                testID="switch-role" disabled={editor !== 'idle'}
                onPress={reset} style={({ pressed }) => [s.switchRole, editor !== 'idle' && s.disabled, pressed && s.pressed]}
              >
                <Text style={s.link}>Сменить роль</Text>
              </Pressable>
            </View>
            {editor === 'dirty' && (
              <Text accessibilityLiveRegion="polite" style={s.guard}>Перед сменой роли сохраните черновик или вернитесь к приёмам.</Text>
            )}
            {session.role === 'patient' ? <Patient api={session.api} /> : <Doctor api={session.api} onEditorState={setEditor} />}
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={s.scroll}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
          >
            <View style={s.content}>
              <View style={s.hero}>
                <View style={s.brandRow}>
                  <View style={s.wordmark}>
                    <View style={s.mark} accessible={false}>
                      <View style={s.markV} />
                      <View style={s.markH} />
                    </View>
                    <Text style={s.brand}>My<Text style={s.brandAccent}>Doc</Text></Text>
                  </View>
                  <Text style={s.label}>OMN10PUS</Text>
                </View>
                <Text accessibilityRole="header" style={s.heading}>Выберите роль</Text>
                <Text style={s.lead}>Запишитесь в клинику «Север» как пациент. Затем откройте запись как врач.</Text>
                <DemoBadge onDark />
              </View>
              {roles.map(({ role, title, description }) => {
                const patient = role === 'patient';
                const busy = pending === role;
                return (
                  <Pressable
                    key={role} testID={'enter-' + role}
                    accessibilityRole="button" accessibilityLabel={title} accessibilityHint={description}
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy} onPress={() => enter(role)}
                    style={({ pressed }) => [s.card, pressed && s.cardPressed]}
                  >
                    <RoleIcon patient={patient} />
                    <View style={s.flex}>
                      <Text style={s.cardTitle}>{busy ? 'Входим…' : title}</Text>
                      <Text style={s.description}>{description}</Text>
                    </View>
                    {busy ? <ActivityIndicator color={teal} /> : (
                      <View style={s.arrow} accessible={false}>
                        <View style={s.shaft} />
                        <View style={s.tip} />
                      </View>
                    )}
                  </Pressable>
                );
              })}
              {!!error && !expanded && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
              <View style={[s.settings, expanded && s.settingsOpen]}>
                <Pressable
                  accessibilityRole="button" accessibilityState={{ expanded }}
                  accessibilityLabel={'Режим: ' + mode + '. Настроить демостенд'}
                  onPress={() => {
                    reset();
                    setDraft(baseUrl || configuredURL);
                    setExpanded(!expanded);
                  }}
                  style={({ pressed }) => [s.row, pressed && s.pressed]}
                >
                  <View style={s.flex}>
                    <Text style={s.sub}>Данные</Text>
                    <Text style={s.mode}>{mode}</Text>
                  </View>
                  <Text style={s.link}>{expanded ? 'Свернуть' : 'Изменить'}</Text>
                </Pressable>
                {expanded && (
                  <View style={s.panel}>
                    <Text style={s.note}>Для работы на двух телефонах укажите один адрес тестового сервера команды. Не вводите адрес МИС или персональные данные.</Text>
                    <TextInput
                      testID="demo-url" accessibilityLabel="Адрес демостенда"
                      value={draft} placeholder="https://demo.example.org" placeholderTextColor="#657B8C"
                      autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={256}
                      returnKeyType="done" onSubmitEditing={() => applyMode(draft)}
                      onChangeText={text => { setDraft(text); setError(''); }}
                      style={s.input}
                    />
                    {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
                    <Pressable accessibilityRole="button" disabled={!draft.trim()}
                      onPress={() => applyMode(draft)}
                      style={({ pressed }) => [s.action, !draft.trim() && s.disabled, pressed && s.pressed]}>
                      <Text style={s.actionText}>Использовать демостенд</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" onPress={() => applyMode('')}
                      style={({ pressed }) => [s.local, pressed && s.pressed]}>
                      <Text style={s.link}>На этом устройстве</Text>
                    </Pressable>
                  </View>
                )}
              </View>
              {!expanded && <Text style={s.foot}>{baseUrl
                ? 'Для работы с общими данными нужна сеть.'
                : 'Записи сохраняются при смене роли до перезапуска приложения.'}</Text>}
              {pilotEnabled && !expanded && (
                <Pressable testID="open-mydoc-pilot" accessibilityRole="button"
                  onPress={() => { reset(); setPilot(true); }}
                  style={({ pressed }) => [s.local, pressed && s.pressed]}>
                  <Text style={s.link}>Закрытый пилот MyDoc</Text>
                </Pressable>
              )}
            </View>
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: paper },
  flex: { flex: 1 },
  scroll: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 28 },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center' },
  hero: { backgroundColor: deep, borderRadius: 24, paddingHorizontal: 21, paddingVertical: 20, marginBottom: 16 },
  brandRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  mark: { width: 26, height: 26, justifyContent: 'center', alignItems: 'center' },
  markV: { position: 'absolute', width: 10, height: 26, backgroundColor: '#6FD9C5', borderRadius: 3 },
  markH: { width: 26, height: 10, borderRadius: 3, backgroundColor: '#A5F1DB' },
  brand: { fontSize: 23, letterSpacing: -0.9, fontWeight: '800', color: '#FFFFFF' },
  brandAccent: { color: '#96E7D5' },
  label: { color: '#B0CDC9', fontSize: 10, fontWeight: '700', letterSpacing: 1.7 },
  heading: { color: '#FFFFFF', fontWeight: '700', fontSize: 32, letterSpacing: -1, marginTop: 26 },
  lead: { marginTop: 8, color: '#D2E8E5', fontSize: 15, lineHeight: 22 },
  banner: {
    backgroundColor: '#FFF4DA', paddingVertical: 6, paddingHorizontal: 16,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#A5680F' },
  bannerText: { flexShrink: 1, fontSize: 12, fontWeight: '600', lineHeight: 16, color: '#744808' },
  heroBadge: { alignSelf: 'flex-start', backgroundColor: '#314849', paddingHorizontal: 10, marginTop: 16, borderRadius: 9 },
  brightDot: { backgroundColor: '#FFC369' },
  badgeText: { color: '#FFE3AC' },

  card: {
    flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 110,
    paddingVertical: 19, paddingHorizontal: 16, marginBottom: 12,
    backgroundColor: '#FFFFFF', borderColor: line, borderWidth: 1, borderRadius: 19,
  },
  cardPressed: { backgroundColor: '#E9F6F3', borderColor: '#91CBC1' },
  cardTitle: { color: ink, fontSize: 21, fontWeight: '700', letterSpacing: -0.4 },
  description: { fontSize: 14, lineHeight: 20, color: muted, marginTop: 4 },
  iconBox: {
    width: 46, height: 46, borderRadius: 15, backgroundColor: '#E6EFF3',
    justifyContent: 'center', alignItems: 'center', gap: 3,
  },
  iconPatient: { backgroundColor: '#DDF5EE' },
  head: { width: 12, height: 12, borderWidth: 2, borderColor: teal, borderRadius: 6 },
  shoulders: {
    width: 22, height: 9, borderWidth: 2, borderColor: teal, borderTopLeftRadius: 10,
    borderTopRightRadius: 10, borderBottomLeftRadius: 3, borderBottomRightRadius: 3,
  },
  caseBody: {
    width: 24, height: 19, borderColor: '#33586C', borderWidth: 2, borderRadius: 5,
    justifyContent: 'center', alignItems: 'center', marginTop: 4,
  },
  handle: {
    position: 'absolute', top: -7, height: 6, width: 12, borderColor: '#33586C',
    borderWidth: 2, borderBottomWidth: 0, borderTopLeftRadius: 4, borderTopRightRadius: 4,
  },
  plus: { width: 2, height: 9, backgroundColor: '#33586C', borderRadius: 1 },
  plusSide: { position: 'absolute', transform: [{ rotate: '90deg' }] },
  arrow: { width: 20, height: 20, justifyContent: 'center' },
  shaft: { height: 2, width: 17, borderRadius: 1, backgroundColor: teal },
  tip: {
    position: 'absolute', width: 10, height: 10, right: 4, borderColor: teal,
    borderTopWidth: 2, borderRightWidth: 2, transform: [{ rotate: '45deg' }],
  },

  settings: { marginTop: 8, paddingHorizontal: 5, borderTopWidth: 1, borderColor: '#D0E1E0' },
  settingsOpen: { backgroundColor: '#FFFFFF', paddingHorizontal: 16, borderRadius: 18, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', paddingTop: 15, paddingBottom: 9, gap: 12, minHeight: 62 },
  mode: { fontSize: 16, fontWeight: '600', color: ink, marginTop: 3 },
  panel: { borderTopWidth: 1, borderTopColor: line, paddingTop: 14, paddingBottom: 4, gap: 10 },
  note: { color: muted, fontSize: 14, lineHeight: 20 },
  input: {
    minHeight: 50, borderRadius: 12, paddingHorizontal: 13, borderColor: '#9BB5B6',
    borderWidth: 1, backgroundColor: '#F8FBFB', color: ink, fontSize: 16,
  },
  action: { minHeight: 50, borderRadius: 12, backgroundColor: teal, justifyContent: 'center', alignItems: 'center', padding: 10 },
  actionText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  local: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  link: { color: '#076D65', fontSize: 14, fontWeight: '700' },
  foot: { color: muted, fontSize: 13, lineHeight: 19, marginHorizontal: 5 },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.5 },
  error: { color: '#902D37', backgroundColor: '#FDEEEF', fontSize: 14, lineHeight: 20, padding: 12, borderRadius: 10 },

  toolbar: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 8,
    gap: 10, backgroundColor: '#FFFFFF', borderBottomColor: line, borderBottomWidth: 1,
  },
  identity: { fontSize: 15, color: ink, fontWeight: '700', marginBottom: 3 },
  sub: { color: muted, fontSize: 12, fontWeight: '500' },
  switchRole: {
    minHeight: 44, justifyContent: 'center', paddingHorizontal: 12,
    backgroundColor: '#E7F5F1', borderRadius: 13,
  },
  guard: { paddingVertical: 6, paddingHorizontal: 18, backgroundColor: '#FFF4DA', color: '#744808', fontSize: 12, lineHeight: 17 },
});
