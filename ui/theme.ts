import React, { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';

const light = {
  canvas: '#F4F5FA', surface: '#FFFFFF', line: '#E0E3EF', heading: '#061434',
  body: '#292B33', muted: '#5D6577', patient: '#B80060', patientTint: '#FFF0F6',
  branch: '#FF93A3', doctor: '#1755B5', doctorTint: '#E8F5FF',
  success: '#107553', successTint: '#E2F7EF', warning: '#924600', warningTint: '#FFF3DF',
  error: '#B42339', errorTint: '#FFF0F1', brand: '#FF008C', sky: '#00B0F2',
  filledPatient: '#B80060', filledDoctor: '#1755B5', filledSuccess: '#107553', onFill: '#FFFFFF',
  patientPanel: '#F0EEFB', patientLine: '#E6DFF2', doctorPanel: '#EAF2FD', doctorLine: '#D9E5F6',
  review: '#FCE8F3', inactive: '#EDF0F6', field: '#8C95A7', press: '#EBEEF9',
};
const night: typeof light = {
  canvas: '#151823', surface: '#202637', line: '#424A63', heading: '#F4F5FC',
  body: '#E0E5F1', muted: '#B7C0D7', patient: '#FFA7D6', patientTint: '#44283F',
  branch: '#FFA6B7', doctor: '#A8CEFF', doctorTint: '#283C58',
  success: '#97E7C1', successTint: '#1E3C35', warning: '#FFD38F', warningTint: '#453621',
  error: '#FFAFBC', errorTint: '#472A36', brand: '#FF91CE', sky: '#A9D7FF',
  filledPatient: '#A63174', filledDoctor: '#3163A5', filledSuccess: '#246E52', onFill: '#FFFFFF',
  patientPanel: '#312941', patientLine: '#534262', doctorPanel: '#263A55', doctorLine: '#40577A',
  review: '#402940', inactive: '#333A4D', field: '#8190B0', press: '#343C54',
};
export type Palette = typeof light;
export const shape = { card: 26, button: 18, input: 14 } as const;

type Theme = { dark: boolean; palette: Palette; toggle: () => void; reduceMotion: boolean };
const Context = React.createContext<Theme>({ dark: false, palette: light, toggle: () => {}, reduceMotion: true });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let mounted = true, changed = false;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => { changed = true; setReduceMotion(value); });
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (mounted && !changed) setReduceMotion(value);
    }).catch(() => {});
    return () => { mounted = false; sub.remove(); };
  }, []);
  const value = useMemo(() => ({ dark, palette: dark ? night : light,
    toggle: () => setDark(v => !v), reduceMotion }), [dark, reduceMotion]);
  return React.createElement(Context.Provider, { value }, children);
}

export const useTheme = () => useContext(Context);
