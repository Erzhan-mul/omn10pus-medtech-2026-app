import React, { useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { languages, useLocale } from './locale';
import { useTheme } from './theme';
import { Text } from './typography';

const flags = {
  ru: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAATUlEQVR42u3WMREAIBADQUAHUijQgEwEYedxQP/MnoKdVKkRUbLVSsKgoaGhoaGh06JrX9vS0NDQ0NDQ0NDfvbwzpqWhoaGhoaGhoR9d7pMFtZX6EOsAAAAASUVORK5CYII=',
  kk: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAABNUlEQVR42u1Z2w2DMAwMkQcom7ARszFBt+g3m7BCPyIhlFDXsQ8DbfIZkvh8OT8iusfzFe42YrjhaKCLsQyTK+hlmGpNCtfbPUEy3c9jBqicWYapn8em6WPIxtIcQiA4DSusEn2JWOcGQfJDZng31LKVuxudQCerWwR8ckjUGnVCh0qCwd2yh0v9M9aXWzJNKGoVMlVvJ0j8OW//+0CUM3eVlFeVEIzZg1BwE3llwyQpot5Mp/K2tc3jWL+mXTrKI1zHpRuMM+c0TFX+2FslJdOSJs4Sc5L1UcGf4s3LPG2yp7TkHkhteLUtj0ImDKokHu16ZYhP88y1fHLeKRC/av0SZRzyrtadFt0sAc+JzvYgJxCKJ4Vq1Q4TXJTChunkLk9OPCoGjuo9sLklG13759JA/xjoN3NsvLWqpG4qAAAAAElFTkSuQmCC',
  en: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAABVElEQVR42u2Z0RGCMAxAQ66z6BcjyJcMoLPoFO7CAv4xgn45DX70rD0oNE1qkLvmBwQb373LGVKqx+EEn6j7DrzYt1cgx+t+syfP5hz8gktOTOsSTtPi3I3pMs1YIAYAU/edf8meOyt2cZLyn+JaNpxWxYrKKcQAYPwPKyon4gZqei3lScQAYPbt1V+jrDwV1/402sMIQkd5KrHjNP4lNeU8weGa1lHOFuyi2h0v0bxEGcSOyBYcNi1RnhoMwRHTEuVR02zBEdOayumCv6aHYcjbKeg1zQ6EDcYmoSt/CCimC3SBLtAF+v/+p0sbL+UxH2bhOZAxyeUdApJN/5RYOH0GJhfeqEzfNZUrx+yjcjTkA7/JtReRyi3ZY0E1wfLp00GOmwtbMPtNAGPgR2XBWZQbhQrOXuW4lmCJchwR130neceVBX2Z59mcDa+RKnCPqsWX+waECVPFKbosXwAAAABJRU5ErkJggg==',
};


export function LanguagePicker({ children, banner = false }: { children?: React.ReactNode; banner?: boolean }) {
  const { lang, t, setLang } = useLocale();
  const { palette: p, reduceMotion, dark } = useTheme();
  const [open, setOpen] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const active = languages.find(x => x.id === lang)!;
  useEffect(() => {
    if (!open) { progress.setValue(0); return; }
    if (reduceMotion) { progress.setValue(1); return; }
    const slide = Animated.timing(progress, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web' });
    slide.start();
    return () => slide.stop();
  }, [open, progress, reduceMotion]);
  useEffect(() => {
    if (!open) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setOpen(false); return true; });
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    if (typeof document !== 'undefined') document.addEventListener('keydown', escape);
    return () => { back.remove(); if (typeof document !== 'undefined') document.removeEventListener('keydown', escape); };
  }, [open]);

  return <View style={s.wrapper}>
    <View style={[s.bar, banner && { backgroundColor: p.warningTint }]}>
      <View style={s.content}>{children}</View>
      <Pressable testID="language-trigger" accessibilityRole="button" accessibilityLabel={t('Язык приложения') + ': ' + active.name}
        aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        style={({ pressed }) => [s.trigger, { backgroundColor: open || pressed ? p.patientTint : p.surface,
          borderColor: open ? p.patient : p.line }]}>
        <Image style={s.flag} source={{ uri: flags[active.id] }} accessible={false} />
        <Text style={[s.code, { color: p.heading }]}>{active.code}</Text>
        <Text style={{ color: p.muted, fontSize: 11 }} accessible={false}>{open ? '▴' : '▾'}</Text>
      </Pressable>
    </View>
    {open && <Animated.View testID="language-options" accessibilityLabel={t('Язык приложения')}
      style={[s.choices, { borderColor: p.line, backgroundColor: p.surface, opacity: progress,
        boxShadow: dark ? '0px 8px 24px rgba(0,0,0,0.35)' : '0px 8px 23px rgba(28,33,65,0.15)',
        transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }] }]}>
      {languages.map(x => <Pressable key={x.id} testID={'language-' + x.id} accessibilityRole="radio"
        accessibilityLabel={x.name} aria-checked={x.id === lang} accessibilityState={{ checked: x.id === lang }}
        onPress={() => { setLang(x.id); setOpen(false); }}
        style={({ pressed }) => [s.choice, { backgroundColor: x.id === lang || pressed ? p.patientTint : p.canvas,
          borderColor: x.id === lang ? p.patient : p.line }]}>
        <Image style={s.flag} source={{ uri: flags[x.id] }} accessible={false} />
        <Text style={[s.code, { color: x.id === lang ? p.patient : p.heading }]}>{x.code}</Text>
        <Text style={{ color: p.muted, fontSize: 11, fontWeight: '600', textAlign: 'center' }}>{x.name}</Text>
      </Pressable>)}
    </Animated.View>}
  </View>;
}
const s = StyleSheet.create({
  wrapper: { position: 'relative', zIndex: 12, minWidth: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  content: { flex: 1, minWidth: 0 },
  trigger: { minHeight: 44, paddingHorizontal: 8, minWidth: 72, borderRadius: 14, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginRight: 12 },
  flag: { width: 22, height: 15, borderRadius: 3 },
  code: { fontSize: 13, fontWeight: '700' },
  choices: { position: 'absolute', top: '100%', left: 10, right: 10, marginTop: 5, elevation: 8,
    zIndex: 15, borderRadius: 21, borderWidth: 1, padding: 6, gap: 5, flexDirection: 'row' },
  choice: { flex: 1, minWidth: 0, minHeight: 68, borderWidth: 1, borderRadius: 15,
    alignItems: 'center', justifyContent: 'center', paddingVertical: 5, paddingHorizontal: 2, gap: 1 },
});
