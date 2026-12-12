import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Platform,
  Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { login, type Api, type Role } from './api';
import Patient from './ui/Patient';
import Doctor from './ui/Doctor';

declare const process: { env: { EXPO_PUBLIC_DEMO_URL?: string } };

const teal = '#087E78';
const ink = '#10243B';
const paper = '#F3F7FA';
const muted = '#496278';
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

function RoleIcon({ patient }: { patient: boolean }) {
  return (
    <View style={[s.iconBox, patient && s.iconPatient]} accessible={false}>
      {patient ? (
        <>
          <View style={s.head} />
          <View style={s.shoulders} />
        </>
      ) : (
        <>
          <View style={s.plus} />
          <View style={[s.plus, s.plusSide]} />
        </>
      )}
    </View>
  );
}

export default function App() {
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
        <View style={s.banner}>
          <View style={s.dot} />
          <Text style={s.bannerText}>Демо · Вымышленные данные</Text>
        </View>
        {session ? (
          <View style={s.flex}>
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
              <View style={s.brandRow}>
                <Text style={s.brand}>My<Text style={s.brandAccent}>Doc</Text></Text>
                <Text style={s.label}>OMN10PUS</Text>
              </View>
              <Text accessibilityRole="header" style={s.heading}>Выберите роль</Text>
              <Text style={s.lead}>Запишитесь в клинику «Север» как пациент. Затем откройте запись как врач.</Text>
              {roles.map(({ role, title, description }) => {
                const patient = role === 'patient';
                const busy = pending === role;
                return (
                  <Pressable
                    key={role} testID={'enter-' + role}
                    accessibilityRole="button" accessibilityLabel={title} accessibilityHint={description}
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy} onPress={() => enter(role)}
                    style={({ pressed }) => [s.card, patient && s.primary, pressed && s.pressed]}
                  >
                    <RoleIcon patient={patient} />
                    <View style={s.flex}>
                      <Text style={[s.cardTitle, patient && s.white]}>{busy ? 'Входим…' : title}</Text>
                      <Text style={[s.description, patient && s.light]}>{description}</Text>
                    </View>
                    {busy ? <ActivityIndicator color={patient ? '#FFF' : teal} />
                      : <Text style={[s.arrow, patient && s.white]}>›</Text>}
                  </Pressable>
                );
              })}
              {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
              <View style={s.settings}>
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
  banner: { backgroundColor: '#FFF1D4', paddingVertical: 7, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#AD6600' },
  bannerText: { flexShrink: 1, fontSize: 12, fontWeight: '600', color: '#794500' },
  scroll: { flexGrow: 1, paddingHorizontal: 20, paddingBottom: 28 },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center' },
  brandRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 24, marginBottom: 32 },
  brand: { fontSize: 28, letterSpacing: -1.3, fontWeight: '800', color: ink },
  brandAccent: { color: teal },
  label: { color: muted, fontSize: 11, fontWeight: '700', letterSpacing: 1.5 },
  heading: { color: ink, fontWeight: '800', fontSize: 32, letterSpacing: -1 },
  lead: { marginTop: 9, marginBottom: 24, color: muted, fontSize: 16, lineHeight: 23 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 22, paddingHorizontal: 17, marginBottom: 13, backgroundColor: '#FFF', borderColor: '#D5E2EB', borderWidth: 1, borderRadius: 21 },
  primary: { backgroundColor: teal, borderColor: teal },
  iconBox: { width: 44, height: 44, borderRadius: 15, backgroundColor: '#DEF4EF', justifyContent: 'center', alignItems: 'center', gap: 3 },
  iconPatient: { backgroundColor: '#FFFFFF20' },
  head: { width: 12, height: 12, borderWidth: 2, borderColor: '#FFF', borderRadius: 6 },
  shoulders: { width: 22, height: 9, borderWidth: 2, borderColor: '#FFF', borderTopLeftRadius: 12, borderTopRightRadius: 12, borderBottomWidth: 0 },
  plus: { width: 6, height: 21, backgroundColor: teal, borderRadius: 2 },
  plusSide: { position: 'absolute', transform: [{ rotate: '90deg' }] },
  cardTitle: { color: ink, fontSize: 21, fontWeight: '700' },
  description: { fontSize: 14, lineHeight: 19, color: muted, marginTop: 5 },
  white: { color: '#FFF' },
  light: { color: '#ECFFFE' },
  arrow: { fontSize: 32, color: teal, fontWeight: '400' },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.5 },
  settings: { marginTop: 14, paddingHorizontal: 16, borderWidth: 1, borderColor: '#D5E2EB', borderRadius: 17, backgroundColor: '#FFF' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, gap: 12 },
  mode: { fontSize: 16, fontWeight: '600', color: ink, marginTop: 3 },
  guard: { paddingVertical: 5, paddingHorizontal: 16, backgroundColor: '#FFF1D4', color: '#794500', fontSize: 12, lineHeight: 16 },
  error: { color: '#982C30', fontSize: 14, lineHeight: 20, marginTop: 4 },
  panel: { borderTopWidth: 1, borderTopColor: '#E1E8ED', paddingTop: 14, paddingBottom: 4, gap: 10 },
  note: { color: muted, fontSize: 14, lineHeight: 20 },
  input: { minHeight: 48, borderRadius: 12, paddingHorizontal: 12, borderColor: '#A4B8C7', borderWidth: 1, color: ink, fontSize: 16 },
  action: { minHeight: 48, borderRadius: 12, backgroundColor: teal, justifyContent: 'center', alignItems: 'center', padding: 9 },
  actionText: { color: '#FFF', fontSize: 15, fontWeight: '700' },
  local: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  link: { color: '#076E69', fontSize: 14, fontWeight: '700' },
  foot: { color: muted, fontSize: 13, lineHeight: 19, marginTop: 10, marginHorizontal: 4 },
  toolbar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 5, gap: 10, backgroundColor: '#FFF', borderBottomColor: '#DDE7ED', borderBottomWidth: 1 },
  identity: { fontSize: 15, color: ink, fontWeight: '700', marginBottom: 2 },
  sub: { color: muted, fontSize: 12 },
  switchRole: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 3 },
});
