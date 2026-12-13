import { useLocale } from './locale';
import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useTheme, type Palette } from './theme';
import { Text } from './typography';

const tabs = [
  ['home', 'Главная'], ['schedule', 'Запись'], ['visits', 'Приёмы'], ['profile', 'Профиль'],
] as const;

export type PatientTab = typeof tabs[number][0];
type Props = { active: PatientTab; onSelect: (tab: PatientTab) => void; disabled?: boolean };

function Glyph({ tab, selected }: { tab: PatientTab; selected: boolean }) {
  const s = useStyles();
  const { palette } = useTheme();
  const color = selected ? palette.patient : palette.muted;
  const border = { borderColor: color };
  const stroke = { backgroundColor: color };
  return (
    <View style={s.glyph} accessible={false}>
      {tab === 'home' && <>
        <View style={[s.roof, border]} /><View style={[s.house, border]} />
        <View style={[s.door, stroke]} />
      </>}
      {tab === 'schedule' && <>
        <View style={[s.calendar, border]} /><View style={[s.calendarLine, stroke]} />
        <View style={[s.ring, s.ringLeft, stroke]} /><View style={[s.ring, s.ringRight, stroke]} />
        <View style={[s.calendarPlus, stroke]} /><View style={[s.calendarPlus, s.calendarPlusCross, stroke]} />
      </>}
      {tab === 'visits' && <>
        <View style={[s.sheet, border]} /><View style={[s.clip, border]} />
        <View style={[s.inkLine, s.line1, stroke]} /><View style={[s.inkLine, s.line2, stroke]} />
      </>}
      {tab === 'profile' && <>
        <View style={[s.avatarHead, border]} /><View style={[s.avatarBody, border]} />
      </>}
    </View>
  );
}

export function PatientNav({ active, onSelect, disabled = false }: Props) {
  const s = useStyles();
  const { t } = useLocale();
  const index = Math.max(0, tabs.findIndex(([id]) => id === active));
  const indicator = useRef(new Animated.Value(index)).current;
  const [width, setWidth] = useState(0);
  const [reduced, setReduced] = useState(true);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    let mounted = true;
    let eventReceived = false;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      eventReceived = true;
      setReduced(value);
      setInitialized(true);
    });
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (mounted && !eventReceived) {
        setReduced(value);
        setInitialized(true);
      }
    }).catch(() => { /* Remain static if preferences cannot be read. */ });
    return () => { mounted = false; sub.remove(); };
  }, []);

  useEffect(() => {
    if (reduced || !initialized) {
      indicator.setValue(index);
      return;
    }
    const animation = Animated.timing(indicator, {
      toValue: index, duration: 245, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [index, indicator, initialized, reduced]);

  const cell = width / 4;
  const pillWidth = Math.max(0, Math.min(cell - 6, 94));
  const pillOffset = (cell - pillWidth) / 2;
  const translateX = indicator.interpolate({ inputRange: [0, 3], outputRange: [pillOffset, 3 * cell + pillOffset], extrapolate: 'clamp' });

  return (
    <View style={s.outer}>
      <View accessibilityRole="tablist" style={s.bar} onLayout={e => {
        const next = e.nativeEvent.layout.width;
        setWidth(previous => Math.abs(previous - next) < 0.5 ? previous : next);
      }}>
        {width > 0 && <Animated.View
          accessible={false} pointerEvents="none" testID="patient-tab-indicator"
          style={[s.pill, { width: pillWidth, transform: [{ translateX }] }]}
        />}
        {tabs.map(([id, label]) => {
          const chosen = active === id;
          return <Pressable
            key={id} testID={'patient-tab-' + id} accessibilityRole="tab" accessibilityLabel={t(label)}
            aria-selected={chosen} accessibilityState={{ selected: chosen, disabled }} disabled={disabled}
            onPress={() => { if (!chosen) onSelect(id); }}
            style={({ pressed }) => [s.tab, pressed && !disabled && s.pressed]}
          >
            <Glyph tab={id} selected={chosen} />
            <Text style={[s.label, chosen && s.labelActive]}>{t(label)}</Text>
          </Pressable>;
        })}
      </View>
    </View>
  );
}

const makeStyles = (palette: Palette, dark: boolean) => StyleSheet.create({
  outer: { paddingTop: 3, paddingBottom: 7, paddingHorizontal: 12, backgroundColor: palette.canvas },
  bar: { width: '100%', maxWidth: 560, alignSelf: 'center', flexDirection: 'row', position: 'relative', borderRadius: 27,
    borderWidth: 1, borderColor: palette.line, backgroundColor: palette.surface, boxShadow: '0px 3px 15px rgba(27,28,64,0.09)' },
  tab: { flex: 1, minHeight: 56, minWidth: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 2, paddingVertical: 4 },
  pill: { position: 'absolute', top: 3, bottom: 3, left: 0,
    borderRadius: 22, backgroundColor: palette.patientTint },
  label: { color: palette.muted, fontWeight: '500', fontSize: 11, lineHeight: 15, textAlign: 'center', marginTop: 2 },
  labelActive: { color: palette.patient, fontWeight: '700' },
  pressed: { opacity: 0.64 },
  glyph: { width: 24, height: 24 },
  roof: { position: 'absolute', width: 13, height: 13, top: 5, left: 5.5,
    borderTopWidth: 1.7, borderLeftWidth: 1.7, transform: [{ rotate: '45deg' }], borderTopLeftRadius: 2 },
  house: { position: 'absolute', top: 11, left: 5, width: 14, height: 10,
    borderWidth: 1.7, borderTopWidth: 0, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
  door: { position: 'absolute', left: 11, top: 15, width: 2, height: 6, borderRadius: 1 },
  calendar: { position: 'absolute', left: 3, top: 6, width: 18, height: 16, borderWidth: 1.7, borderRadius: 4 },
  calendarLine: { position: 'absolute', left: 4, top: 10, width: 16, height: 1.5 },
  ring: { position: 'absolute', top: 4, height: 5, width: 1.8, borderRadius: 1 },
  ringLeft: { left: 7 }, ringRight: { right: 7 },
  calendarPlus: { position: 'absolute', width: 7, height: 1.6, left: 8.5, top: 15.5, borderRadius: 1 },
  calendarPlusCross: { transform: [{ rotate: '90deg' }] },
  sheet: { position: 'absolute', left: 4, top: 5, width: 16, height: 17, borderWidth: 1.7, borderRadius: 3 },
  clip: { position: 'absolute', left: 8, top: 3, width: 8, height: 5, borderWidth: 1.7,
    borderRadius: 2, backgroundColor: palette.surface },
  inkLine: { position: 'absolute', left: 8, height: 1.6, borderRadius: 1 },
  line1: { width: 8, top: 12 }, line2: { width: 6, top: 16 },
  avatarHead: { position: 'absolute', left: 8, top: 3, width: 8, height: 8, borderRadius: 4, borderWidth: 1.7 },
  avatarBody: { position: 'absolute', left: 4, top: 13, width: 16, height: 9, borderWidth: 1.7,
    borderTopLeftRadius: 8, borderTopRightRadius: 8, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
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
