import React, { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { en, kk } from './localeText';
export type Lang = 'kk' | 'ru' | 'en';
export const languages: ReadonlyArray<{ id: Lang; code: string; name: string; flag: string }> = [
  { id: 'kk', code: 'KZ', name: 'Қазақша', flag: '🇰🇿' },
  { id: 'ru', code: 'RU', name: 'Русский', flag: '🇷🇺' },
  { id: 'en', code: 'EN', name: 'English', flag: '🇬🇧' },
];
type Locale = { lang: Lang; setLang: (lang: Lang) => void; t: (key: string) => string;
  dayLabel: (iso: string, fallback?: string, weekday?: boolean) => string; visitTime: (iso: string | undefined, fallback: string) => string;
  noteText: (text: string) => string; errorText: (text: string) => string };
const id = (s: string) => s;
const context = React.createContext<Locale>({ lang: 'ru', setLang: () => {}, t: id,
  dayLabel: (iso, fallback) => fallback ?? iso, visitTime: (_, fallback) => fallback,
  noteText: id, errorText: id });
const weekdays = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const months = {
  kk: ['қаң.', 'ақп.', 'нау.', 'сәу.', 'мам.', 'мау.', 'шіл.', 'там.', 'қыр.', 'қаз.', 'қар.', 'жел.'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>('ru');
  useEffect(() => { if (typeof document !== 'undefined') document.documentElement.lang = lang; }, [lang]);
  const value = useMemo<Locale>(() => {
    const phrases: Record<string,string> | null = lang === 'kk' ? kk : lang === 'en' ? en : null;
    const t = (key: string) => { const label = phrases?.[key]; return typeof label === 'string' ? label : key; };
    const dayLabel = (iso: string, fallback = iso, weekday = false) => {
      if (lang === 'ru') return fallback;
      const day = /^(\d{4}-\d{2}-\d{2})/.exec(iso)?.[1];
      if (!day) return fallback;
      const date = new Date(day + 'T12:00:00Z');
      if (!Number.isFinite(date.valueOf())) return fallback;
      const prefix = weekday ? t(weekdays[date.getUTCDay()]) + ', ' : '';
      return prefix + date.getUTCDate() + ' ' + months[lang][date.getUTCMonth()];
    };
    const visitTime = (iso: string | undefined, fallback: string) => {
      if (!iso || lang === 'ru') return fallback;
      const time = /T(\d{2}:\d{2})/.exec(iso)?.[1];
      return time ? dayLabel(iso, fallback.split(' · ')[0]) + ' · ' + time : fallback;
    };
    const noteText = (text: string) => {
      const split = text.lastIndexOf('\nСледующий шаг: ');
      if (lang === 'ru' || !text.startsWith('Итог: ') || split < 6) return text === 'Учебный документ. Не медицинское заключение.' ? t(text) : text;
      const summary = text.slice(6, split), next = text.slice(split + '\nСледующий шаг: '.length);
      if (!summary.trim() || !next.trim() || /[\r\n]/.test(next)) return text;
      return t('Итог: ') + summary + t('\nСледующий шаг: ') + next;
    };
    const errorText = (text: string) => {
      if (lang === 'ru') return text;
      const receipt = /^Учебная запись № ([^\n]+)\nСохранена (только на этом устройстве|на общем демостенде)\. В МИС MyDoc не отправлена\.$/u.exec(text);
      return receipt ? t('Учебная запись № ') + receipt[1] + t('\nСохранена ') + t(receipt[2]) + t('. В МИС MyDoc не отправлена.') : t(text);
    };
    return { lang, setLang, t, dayLabel, visitTime, noteText, errorText };
  }, [lang]);
  return React.createElement(context.Provider, { value }, children);
}
export const useLocale = () => useContext(context);
