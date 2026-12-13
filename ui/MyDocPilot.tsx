import { useLocale } from './locale';
import { useTheme, type Palette } from './theme';
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

declare const process: { env: { EXPO_PUBLIC_MYDOC_PILOT_ORIGIN?: string } };

// Build configuration only. Neither the demo URL editor nor an invitation link can
// change the destination of the operator code. Never send it directly to the MIS.
function trustedOrigin(value?: string) {
  if (!value || value.length > 270) return null;
  const parts = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/.exec(value.toLowerCase());
  if (!parts) return null;
  const [, scheme, host, port] = parts;
  if (host.length > 253 || Number(port) > 65535 || /(^|\.)(my-doc|mydoc)\.kz$/.test(host)) return null;
  if (scheme === 'http' && host !== 'localhost' && host !== '127.0.0.1') return null;
  if (host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  try {
    const url = new URL(value.toLowerCase());
    return url.hostname === host ? url.origin : null;
  } catch {
    return null;
  }
}
const origin = trustedOrigin(process.env.EXPO_PUBLIC_MYDOC_PILOT_ORIGIN);
export const pilotEnabled = !!origin;

type Slot = { branch: string; service: string; date: string; start: string; end: string };
type Pilot = { mode: 'fixture' | 'mydoc-test'; status: 'ready' | 'confirmed' | 'blocked' | 'uncertain'; slot: Slot };
const fields = ['branch', 'service', 'date', 'start', 'end'] as const;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const operatorCode = /^[A-Za-z0-9_-]{24,128}$/;

// Only the non-sensitive, one-attempt latch outlives the screen. The server
// independently enforces the same limit across devices and restarts.
let writeLocked = false;

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}
function label(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length <= 100 &&
    /\p{L}/u.test(value) && !/[\p{C}<>@\u2028\u2029]|\d{5}/u.test(value);
}
function parsePilot(value: unknown): Pilot | null {
  if (!exact(value, ['mode', 'status', 'slot'])) return null;
  const { mode, status, slot } = value;
  if ((mode !== 'fixture' && mode !== 'mydoc-test') ||
      (status !== 'ready' && status !== 'confirmed' && status !== 'blocked' && status !== 'uncertain') ||
      !exact(slot, fields)) return null;
  const { branch, service, date, start, end } = slot;
  if (!label(branch) || !label(service) ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
      typeof start !== 'string' || !clock.test(start) ||
      typeof end !== 'string' || (!clock.test(end) && end !== '24:00') || end <= start) return null;
  return { mode, status, slot: { branch, service, date, start, end } };
}

async function exchange(code: string, signal: AbortSignal, offered: Pilot | null) {
  if (!origin) return null;
  const url = origin + (offered ? '/v1/pilot/confirm' : '/v1/pilot');
  // No request body: the server alone fixes the slot and synthetic identity.
  const response = await fetch(url, {
    method: offered ? 'POST' : 'GET', signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + code },
  });
  if (response.redirected || (response.url && response.url !== url) ||
      ![200, 409, 503].includes(response.status) ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      Number(response.headers.get('content-length')) > 8192) return null;
  const body = await response.text();
  const result = body.length <= 8192 ? parsePilot(JSON.parse(body)) : null;
  if (!result || result.slot.branch.includes(code) || result.slot.service.includes(code) ||
      (response.status !== 200 && (result.status === 'ready' || result.status === 'confirmed'))) return null;
  if (offered && (result.status === 'ready' || result.mode !== offered.mode ||
      fields.some(key => result.slot[key] !== offered.slot[key]))) return null;
  return result;
}

function describe(pilot: Pilot) {
  switch (pilot.status) {
    case 'ready': return 'Сверьте филиал, услугу и время. Отправить запрос можно только один раз.';
    case 'blocked': return 'Запись недоступна. Уточните статус у оператора стенда.';
    case 'uncertain': return 'Результат неизвестен. Не повторяйте отправку. Попросите оператора проверить журнал.';
    case 'confirmed': return pilot.mode === 'fixture'
      ? 'Симуляция завершена. Записи в MyDoc нет.'
      : 'Тестовая запись подтверждена в журнале MyDoc.';
  }
}

export default function MyDocPilot({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const s = useStyles();
  const code = useRef('');
  const current = useRef<AbortController | null>(null);
  const [valid, setValid] = useState(false);
  const [pilot, setPilot] = useState<Pilot | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const writing = busy && !!pilot;

  useEffect(() => () => {
    code.current = '';
    current.current?.abort();
    current.current = null;
  }, []);
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!writing) onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose, writing]);

  async function run(offered: Pilot | null) {
    if (current.current || !operatorCode.test(code.current)) return;
    if (offered) {
      if (writeLocked || offered.status !== 'ready') return;
      writeLocked = true; // Lock before the first await, including a double tap.
    }
    Keyboard.dismiss();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setFailed(false);
    // Confirmation includes paced upstream checks and a scoped journal read.
    const timer = setTimeout(() => controller.abort(), offered ? 65_000 : 15_000);
    const result = await exchange(code.current, controller.signal, offered).catch(() => null);
    clearTimeout(timer);
    if (current.current !== controller) return;
    current.current = null;
    setBusy(false);
    setValid(false);
    if (!result || controller.signal.aborted) {
      code.current = '';
      if (offered) setPilot({ ...offered, status: 'uncertain' });
      else setFailed(true);
      return;
    }
    if (result.status === 'confirmed' || result.status === 'uncertain') writeLocked = true;
    if (result.status !== 'ready' || writeLocked) code.current = '';
    setPilot(writeLocked && result.status === 'ready' ? { ...result, status: 'uncertain' } : result);
  }

  const fixture = pilot?.mode === 'fixture';
  const slot = pilot?.slot;
  const warning = failed || pilot?.status === 'blocked' || pilot?.status === 'uncertain';
  const status = busy ? (writing ? 'Ждём результат. Не закрывайте экран.' : 'Проверяем окно…')
    : failed ? 'Не удалось проверить окно. Проверьте подключение и введите код заново.'
    : pilot ? describe(pilot) : 'Проверка окна не создаёт запись.';
  return (
    <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <View style={s.content}>
        <Pressable testID="pilot-back" accessibilityRole="button" disabled={writing}
          onPress={onClose} style={({ pressed }) => [s.back, (pressed || writing) && s.dim]}>
          <Text style={s.link}>{t("‹  К выбору роли")}</Text>
        </Pressable>
        <View style={s.hero}>
          <Text style={s.kicker}>{t("OMN10PUS  /  ЗАКРЫТЫЙ ПИЛОТ")}</Text>
          <Text accessibilityRole="header" style={s.title}>{t("Тестовая запись")}</Text>
          <Text style={s.badge}>{!pilot ? t("Доступ для оператора") :
            fixture ? t("Симуляция · без обращения в MyDoc") : t("MyDoc · тестовый контур")}</Text>
        </View>
        <View style={s.card}>
          {slot ? (
            <>
              <Text style={s.caption}>{t("Время клиники · UTC+5")}</Text>
              <Text style={s.time}>{slot.start} – {slot.end}</Text>
              <Text style={s.value}>{slot.date.split('-').reverse().join('.')}</Text>
              <View style={s.rule} />
              <Text style={s.caption}>{t("Филиал")}</Text>
              <Text style={s.value}>{slot.branch}</Text>
              <Text style={[s.caption, s.service]}>{t("Услуга")}</Text>
              <Text style={s.value}>{slot.service}</Text>
            </>
          ) : !busy && (
            <>
              <Text style={s.value}>{t("Код оператора")}</Text>
              <Text style={s.caption}>{t("Введите 24–128 символов. Не используйте пароль или ключ MyDoc.")}</Text>
              <TextInput testID="pilot-code" accessibilityLabel={t("Код оператора")} style={s.input}
                secureTextEntry autoComplete="off" importantForAutofill="no" textContentType="none"
                autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={129} returnKeyType="go"
                onChangeText={text => { code.current = text; setValid(operatorCode.test(text)); setFailed(false); }}
                onSubmitEditing={() => void run(null)} />
            </>
          )}
          <Text testID="pilot-status" accessibilityRole={warning ? 'alert' : 'text'} accessibilityLiveRegion="polite"
            style={[s.status, warning && s.warning]}>{t(status)}</Text>
          {!busy && (!pilot || pilot.status === 'ready') && (
            <Pressable testID={pilot ? 'pilot-book' : 'pilot-load'} accessibilityRole="button"
              disabled={!pilot && !valid} onPress={() => void run(pilot)}
              style={({ pressed }) => [s.button, !pilot && !valid && s.inactive, pressed && s.dim]}>
              <Text style={s.buttonText}>{!pilot ? t("Проверить окно") :
                fixture ? t("Подтвердить симуляцию") : t("Подтвердить тестовую запись")}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const makeStyles = (p: Palette, dark: boolean) => StyleSheet.create({
  scroll: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 30 },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center', gap: 12 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  link: { color: dark ? p.success : '#07665F', fontWeight: '700', fontSize: 16 },
  hero: { backgroundColor: '#0D353B', padding: 20, gap: 10, borderRadius: 22 },
  kicker: { fontSize: 12, lineHeight: 17, letterSpacing: 0.8, fontWeight: '600', color: '#B0DCD6' },
  title: { fontSize: 27, color: '#FFFFFF', fontWeight: '700', letterSpacing: -0.6 },
  badge: { alignSelf: 'flex-start', borderRadius: 10, overflow: 'hidden', fontSize: 14, lineHeight: 20,
    fontWeight: '600', color: '#FFE3AC', backgroundColor: '#314849', paddingVertical: 6, paddingHorizontal: 10 },
  card: { backgroundColor: p.surface, padding: 18, borderRadius: 20, borderWidth: 1, borderColor: p.line, gap: 5 },
  caption: { fontSize: 14, lineHeight: 20, color: p.muted },
  value: { fontSize: 17, lineHeight: 24, fontWeight: '600', color: p.heading },
  time: { fontSize: 26, color: dark ? p.success : '#075E56', fontWeight: '700', fontVariant: ['tabular-nums'] },
  rule: { backgroundColor: p.line, height: 1, marginVertical: 10 },
  service: { marginTop: 8 },
  input: { minHeight: 50, marginTop: 9, backgroundColor: p.canvas, color: p.heading, borderRadius: 12,
    borderWidth: 1, borderColor: '#708D91', paddingHorizontal: 12, fontSize: 17 },
  status: { color: p.success, backgroundColor: p.successTint, padding: 12, marginTop: 12, borderRadius: 12,
    overflow: 'hidden', fontSize: 15, lineHeight: 22 },
  warning: { color: p.warning, backgroundColor: p.warningTint },
  button: { marginTop: 9, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 13,
    backgroundColor: '#087D73', paddingHorizontal: 12, paddingVertical: 10 },
  inactive: { backgroundColor: '#526E72' },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  dim: { opacity: 0.65 },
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
