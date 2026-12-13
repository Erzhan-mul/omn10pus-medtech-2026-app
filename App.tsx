import { LocaleProvider, useLocale } from './ui/locale';
import { LanguagePicker } from './ui/LanguagePicker';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Platform,
  Pressable, ScrollView, StatusBar, StyleSheet, View, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { login, type Api, type Role } from './api';
import Patient from './ui/Patient';
import Doctor from './ui/Doctor';
import MyDocPilot, { pilotEnabled } from './ui/MyDocPilot';
import { StudioBackdrop } from './ui/StudioBackdrop';
import { useTheme, type Palette, shape, ThemeProvider } from './ui/theme';
import { Text, TextInput, TypographyProvider } from './ui/typography';

declare const process: { env: { EXPO_PUBLIC_DEMO_URL?: string } };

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

function DemoBadge({ embedded = false }: { embedded?: boolean }) {
  const { t, errorText } = useLocale();
  const s = useStyles();
  const { dark, toggle } = useTheme();
  return (
    <View style={[s.banner, embedded && s.heroBadge]}>
      <View style={s.bannerLabel}>
        <View style={s.dot} />
        <Text style={s.bannerText} accessibilityLabel={t("Демо · вымышленные данные")}>{t(embedded ? "Демо · вымышленные данные" : "Демо-данные")}</Text>
      </View>
      {!embedded && <Pressable testID="theme-session" accessibilityRole="switch"
        accessibilityLabel={t("Тёмная тема")} aria-checked={dark} accessibilityState={{ checked: dark }} onPress={toggle}
        style={({pressed}) => [s.themePill, pressed && s.themePressed]}>
        <Text style={s.themeLabel}>{dark ? t("Светлая") : t("Тёмная")}</Text>
      </Pressable>}
    </View>
  );
}

function PulseMark() {
  const s = useStyles();
  return (
    <View style={s.mark} accessible={false}>
      <View style={[s.pulse, s.pulseLeft]} />
      <View style={[s.pulse, s.pulseUp]} />
      <View style={[s.pulse, s.pulseDown]} />
      <View style={[s.pulse, s.pulseRight]} />
    </View>
  );
}

function RoleIcon({ patient }: { patient: boolean }) {
  const s = useStyles();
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

function AppScreen() {
  const { t, errorText } = useLocale();
  const s = useStyles();
  const { palette, dark, toggle } = useTheme();
  const [pilot, setPilot] = useState(false);
  const { width } = useWindowDimensions();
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
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {pilotEnabled && pilot ? (
          <View style={s.flex}><LanguagePicker banner><DemoBadge /></LanguagePicker><MyDocPilot onClose={() => setPilot(false)} /></View>
        ) : session ? (
          <View style={s.flex}>
            <LanguagePicker banner><DemoBadge /></LanguagePicker>
            <View style={[s.toolbar, width < 360 && s.narrow]}>
              <View style={[s.flex, s.sessionTitle]}>
                <View accessible={false} style={[s.sessionStripe, session.role === 'patient' && s.patientStripe]} />
                <View style={s.flex}>
                <Text style={s.identity} numberOfLines={1}>
                  {session.role === 'patient' ? t("Пациент · ") + t(session.name).replace(/\s*·\s*(демо|demo)$/iu, '') : t(session.name)}
                </Text>
                <Text style={s.sub}>{t(mode)}</Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button" accessibilityLabel={t("Выйти и сменить роль")}
                testID="switch-role" disabled={editor !== 'idle'}
                onPress={reset} style={({ pressed }) => [s.switchRole, session.role === 'patient' && s.switchPatient, editor !== 'idle' && s.disabled, pressed && s.pressed]}
              >
                <Text style={[s.link, session.role === 'patient' && s.patientLink]}>{t("Сменить роль")}</Text>
              </Pressable>
            </View>
            {editor === 'dirty' && (
              <Text accessibilityLiveRegion="polite" style={s.guard}>{t("Перед сменой роли сохраните черновик или вернитесь к приёмам.")}</Text>
            )}
            {session.role === 'patient' ? <Patient api={session.api} name={session.name} onBookingState={setEditor} /> : <Doctor api={session.api} onEditorState={setEditor} />}
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={[s.scroll, width < 360 && s.narrow]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
          >
            <View style={s.content}>
              <LanguagePicker><Text style={s.sub}>{t("Язык приложения")}</Text></LanguagePicker>
              <View style={[s.hero, width < 360 && s.heroNarrow]}>
                <StudioBackdrop />
                <View style={s.brandRow}>
                  <View style={s.wordmark}>
                    <PulseMark />
                    <Text style={s.brand}>My<Text style={s.brandAccent}>Doc</Text></Text>
                  </View>
                  <Text style={s.label}>OMN10PUS</Text>
                </View>
                <View style={s.heroStack}>
                  <Text style={s.heroKicker}>{t("ЛИЧНЫЙ КАБИНЕТ")}</Text>
                  <Text accessibilityRole="header" style={[s.heading, width < 360 && s.headingNarrow]}>{t("Приёмы\nпод рукой")}</Text>
                  <Text style={s.lead}>{t("Запись, расписание и заметки врача в одном месте.")}</Text>
                </View>
                <DemoBadge embedded />
              </View>
              <View style={s.roleHeading}>
                <Text accessibilityRole="header" style={s.roleTitle}>{t("Выберите роль")}</Text>
                <Text style={s.description}>{t("Для показа выберите «Север»: врач увидит вашу запись.")}</Text>
              </View>

              {roles.map(({ role, title, description }) => {
                const patient = role === 'patient';
                const busy = pending === role;
                return (
                  <Pressable
                    key={role} testID={'enter-' + role}
                    accessibilityRole="button" accessibilityLabel={t(title)} accessibilityHint={t(description)}
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy} onPress={() => enter(role)}
                    style={({ pressed }) => [s.card, pressed && (patient ? s.patientPressed : s.doctorPressed)]}
                  >
                    <RoleIcon patient={patient} />
                    <View style={s.flex}>
                      <Text style={s.cardTitle}>{busy ? t("Входим…") : t(title)}</Text>
                      <Text style={s.description}>{t(description)}</Text>
                    </View>
                    {busy ? <ActivityIndicator color={patient ? palette.patient : palette.doctor} /> : (
                      <View style={s.arrow} accessible={false}>
                        <View style={[s.shaft, patient && s.shaftPatient]} />
                        <View style={[s.tip, patient && s.tipPatient]} />
                      </View>
                    )}
                  </Pressable>
                );
              })}
              {!!error && !expanded && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{errorText(error)}</Text>}
              <Pressable testID="theme-entry" accessibilityRole="switch" accessibilityLabel={t("Тёмная тема")} aria-checked={dark}
                accessibilityState={{ checked: dark }} onPress={toggle}
                style={({pressed}) => [s.themeRow, pressed && s.themePressed]}>
                <View style={s.flex}><Text style={s.mode}>{t("Тёмная тема")}</Text></View>
                <View style={[s.themeTrack, dark && s.themeTrackOn]} accessible={false}>
                  <View style={s.themeThumb} />
                </View>
              </Pressable>
              <View style={[s.settings, expanded && s.settingsOpen]}>
                <Pressable
                  accessibilityRole="button" accessibilityState={{ expanded }}
                  accessibilityLabel={t("Режим: ") + t(mode) + t(". Настроить демостенд")}
                  onPress={() => {
                    reset();
                    setDraft(baseUrl || configuredURL);
                    setExpanded(!expanded);
                  }}
                  style={({ pressed }) => [s.row, pressed && s.pressed]}
                >
                  <View style={s.flex}>
                    <Text style={s.sub}>{t("Данные")}</Text>
                    <Text style={s.mode}>{t(mode)}</Text>
                  </View>
                  <Text style={s.link}>{expanded ? t("Свернуть") : t("Изменить")}</Text>
                </Pressable>
                {expanded && (
                  <View style={s.panel}>
                    <Text style={s.note}>{t("Для работы на двух телефонах укажите один адрес тестового сервера команды. Не вводите адрес МИС или персональные данные.")}</Text>
                    <TextInput
                      testID="demo-url" accessibilityLabel={t("Адрес демостенда")}
                      value={draft} placeholder="https://demo.example.org" placeholderTextColor={palette.muted}
                      autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={256}
                      returnKeyType="done" onSubmitEditing={() => applyMode(draft)}
                      onChangeText={text => { setDraft(text); setError(''); }}
                      style={s.input}
                    />
                    {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{errorText(error)}</Text>}
                    <Pressable accessibilityRole="button" disabled={!draft.trim()}
                      onPress={() => applyMode(draft)}
                      style={({ pressed }) => [s.action, !draft.trim() && s.disabled, pressed && s.pressed]}>
                      <Text style={s.actionText}>{t("Использовать демостенд")}</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" onPress={() => applyMode('')}
                      style={({ pressed }) => [s.local, pressed && s.pressed]}>
                      <Text style={s.link}>{t("На этом устройстве")}</Text>
                    </Pressable>
                  </View>
                )}
              </View>
              {!expanded && <Text style={s.foot}>{baseUrl
                ? t("Для работы с общими данными нужна сеть.")
                : t("Записи сохраняются при смене роли до перезапуска приложения.")}</Text>}
              {pilotEnabled && !expanded && (
                <Pressable testID="open-mydoc-pilot" accessibilityRole="button"
                  onPress={() => { reset(); setPilot(true); }}
                  style={({ pressed }) => [s.local, pressed && s.pressed]}>
                  <Text style={s.link}>{t("Закрытый пилот MyDoc")}</Text>
                </Pressable>
              )}
            </View>
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function App() {
  return <LocaleProvider><ThemeProvider><TypographyProvider><AppScreen /></TypographyProvider></ThemeProvider></LocaleProvider>;
}

const makeStyles = (palette: Palette, dark: boolean) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.canvas },
  flex: { flex: 1, minWidth: 0 },
  scroll: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 17, paddingBottom: 32 },
  narrow: { paddingHorizontal: 14 },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center' },
  hero: { backgroundColor: dark ? '#232841' : '#DEEBFB', overflow: 'hidden', borderWidth: 1, borderColor: dark ? palette.line : '#D2DDF1',
    borderRadius: 34, marginTop: 9, paddingHorizontal: 19, paddingVertical: 19, minHeight: 300, marginBottom: 23 },
  heroNarrow: { minHeight: 279, paddingHorizontal: 16 },
  brandRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { width: 36, height: 36, borderRadius: 13, backgroundColor: dark ? palette.surface : 'rgba(255,255,255,0.83)',
    borderColor: dark ? palette.line : '#FFFFFF', borderWidth: 1 },
  pulse: { position: 'absolute', height: 2.5, borderRadius: 2, backgroundColor: palette.brand },
  pulseLeft: { width: 7, top: 17, left: 5 },
  pulseUp: { width: 10, top: 13, left: 9, transform: [{ rotate: '-60deg' }] },
  pulseDown: { width: 12, top: 16, left: 14, transform: [{ rotate: '57deg' }] },
  pulseRight: { width: 7, top: 17, left: 23, backgroundColor: palette.doctor },
  brand: { fontSize: 24, letterSpacing: -0.9, fontWeight: '700', color: palette.heading },
  brandAccent: { color: palette.patient },
  label: { color: palette.muted, fontSize: 10, fontWeight: '700', letterSpacing: 1.3,
    backgroundColor: dark ? palette.surface : 'rgba(255,255,255,0.83)', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 5 },
  heroStack: { marginTop: 26, maxWidth: '65%' },
  heroKicker: { color: dark ? '#E0C5F2' : '#513A65', fontSize: 10, lineHeight: 15, fontWeight: '700', letterSpacing: 1.3, marginBottom: 8 },
  heading: { color: palette.heading, fontWeight: '700', fontSize: 37, lineHeight: 39, letterSpacing: -1.65 },
  headingNarrow: { fontSize: 31, lineHeight: 34, letterSpacing: -1.15 },
  lead: { marginTop: 6, color: dark ? palette.body : '#293C57', fontSize: 14, fontWeight: '500', lineHeight: 21, maxWidth: 158 },
  banner: { backgroundColor: palette.warningTint, paddingVertical: 2, paddingHorizontal: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 7 },
  bannerLabel: { minWidth: 0, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 7 },
  themePill: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 9, borderRadius: 15 },
  themeLabel: { color: palette.warning, fontSize: 13, lineHeight: 18, fontWeight: '700' },
  themePressed: { backgroundColor: dark ? '#39415B' : '#EFE5F2' },
  themeRow: { minHeight: 48, marginVertical: 4, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center',
    borderWidth: 1, borderColor: palette.line, borderRadius: shape.button, backgroundColor: palette.surface },
  themeTrack: { width: 39, minHeight: 24, borderRadius: 12, backgroundColor: '#68728A', padding: 3,
    alignItems: 'flex-start', justifyContent: 'center' },
  themeTrackOn: { backgroundColor: palette.filledPatient, alignItems: 'flex-end' },
  themeThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#FFFFFF' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: palette.warning },
  bannerText: { flexShrink: 1, fontSize: 12, fontWeight: '600', lineHeight: 17, color: palette.warning },
  heroBadge: { alignSelf: 'flex-start', paddingHorizontal: 10, marginTop: 13, borderRadius: 20, backgroundColor: palette.warningTint, paddingVertical: 5 },
  roleHeading: { marginBottom: 11, paddingHorizontal: 2 },
  roleTitle: { color: palette.heading, fontWeight: '700', fontSize: 23, lineHeight: 29, letterSpacing: -0.55 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 78,
    paddingVertical: 13, paddingHorizontal: 14, marginBottom: 10, backgroundColor: palette.surface,
    borderColor: palette.line, borderWidth: 1, borderRadius: shape.card, boxShadow: '0px 3px 12px rgba(29,39,75,0.05)' },
  doctorPressed: { backgroundColor: palette.doctorTint, borderColor: palette.doctor },
  patientPressed: { backgroundColor: palette.patientTint, borderColor: palette.patient },
  cardTitle: { color: palette.heading, fontSize: 19, fontWeight: '700', letterSpacing: -0.35 },
  description: { fontSize: 14, lineHeight: 19, color: palette.muted, marginTop: 3 },
  iconBox: { width: 46, height: 46, borderRadius: shape.button, backgroundColor: palette.doctorTint,
    justifyContent: 'center', alignItems: 'center', gap: 3 },
  iconPatient: { backgroundColor: palette.patientTint },
  head: { width: 12, height: 12, borderWidth: 2, borderColor: palette.patient, borderRadius: 6 },
  shoulders: { width: 22, height: 9, borderWidth: 2, borderColor: palette.patient, borderTopLeftRadius: 10,
    borderTopRightRadius: 10, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
  caseBody: { width: 24, height: 19, borderColor: palette.doctor, borderWidth: 2, borderRadius: 5,
    justifyContent: 'center', alignItems: 'center', marginTop: 4 },
  handle: { position: 'absolute', top: -7, height: 6, width: 12, borderColor: palette.doctor,
    borderWidth: 2, borderBottomWidth: 0, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  plus: { width: 2, height: 9, backgroundColor: palette.doctor, borderRadius: 1 },
  plusSide: { position: 'absolute', transform: [{ rotate: '90deg' }] },
  arrow: { width: 18, height: 20, justifyContent: 'center' },
  shaft: { height: 2, width: 16, borderRadius: 1, backgroundColor: palette.doctor },
  shaftPatient: { backgroundColor: palette.patient },
  tip: { position: 'absolute', width: 9, height: 9, right: 2, borderColor: palette.doctor,
    borderTopWidth: 2, borderRightWidth: 2, transform: [{ rotate: '45deg' }] },
  tipPatient: { borderColor: palette.patient },
  settings: { marginTop: 5, paddingHorizontal: 2, borderTopWidth: 1, borderColor: palette.line },
  settingsOpen: { backgroundColor: palette.surface, paddingHorizontal: 15, borderRadius: shape.card, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', paddingTop: 10, paddingBottom: 9, gap: 12, minHeight: 58 },
  mode: { fontSize: 15, fontWeight: '600', color: palette.heading, marginTop: 3 },
  panel: { borderTopWidth: 1, borderTopColor: palette.line, paddingTop: 14, paddingBottom: 4, gap: 10 },
  note: { color: palette.muted, fontSize: 14, lineHeight: 20 },
  input: { minHeight: 50, borderRadius: shape.input, paddingHorizontal: 13, borderColor: palette.line,
    borderWidth: 1, backgroundColor: palette.canvas, color: palette.body, fontSize: 16 },
  action: { minHeight: 50, borderRadius: shape.button, backgroundColor: palette.filledDoctor,
    justifyContent: 'center', alignItems: 'center', padding: 10 },
  actionText: { color: palette.onFill, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  local: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  link: { color: palette.doctor, fontSize: 14, fontWeight: '700' },
  patientLink: { color: palette.patient },
  foot: { color: palette.muted, fontSize: 13, lineHeight: 19, marginHorizontal: 2 },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.5 },
  error: { color: palette.error, backgroundColor: palette.errorTint, fontSize: 14, lineHeight: 20,
    padding: 12, borderRadius: shape.input },
  toolbar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 6,
    gap: 10, backgroundColor: palette.surface, borderBottomColor: palette.line, borderBottomWidth: 1 },
  sessionTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sessionStripe: { backgroundColor: palette.doctor, width: 4, height: 27, borderRadius: 2 },
  patientStripe: { backgroundColor: palette.patient },
  identity: { fontSize: 15, color: palette.heading, fontWeight: '700', marginBottom: 2 },
  sub: { color: palette.muted, fontSize: 12, fontWeight: '500' },
  switchRole: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12,
    backgroundColor: palette.doctorTint, borderRadius: shape.button },
  switchPatient: { backgroundColor: palette.patientTint },
  guard: { paddingVertical: 6, paddingHorizontal: 18, backgroundColor: palette.warningTint,
    color: palette.warning, fontSize: 12, lineHeight: 17 },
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
