import { useLocale } from './locale';
import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, Image, Platform, StyleSheet, View } from 'react-native';
import { useTheme, type Palette } from './theme';
import { Text } from './typography';

const artwork = require('../assets/studio-glass.jpg');

export function StudioBackdrop() {
  const s = useStyles();
  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" style={s.underlay}>
      <Image source={artwork} alt="" accessible={false} fadeDuration={0} resizeMode="cover" style={s.image} />
    </View>
  );
}

type Scene = 'home' | 'schedule' | 'review' | 'visits' | 'profile' | 'doctor';
const frames: Record<Scene | 'entry', [number, number, number, number]> = {
  entry: [78, 8, 1.56, 0], home: [53, 1.5, 0.96, 0],
  schedule: [21, -12, 0.81, 1], review: [27, -4, 0.76, 0.72],
  visits: [40, -4, 0.74, 0], profile: [64, 8, 0.72, 0],
  doctor: [14, -8, 0.93, 0],
};

function GlassCross({ tint = 'rose' }: { tint?: 'rose' | 'blue' }) {
  const s = useStyles();
  const cool = tint === 'blue';
  return <View style={s.cross}>
    <View style={[s.crossVertical, cool && s.coolVertical]} />
    <View style={[s.crossHorizontal, cool && s.coolHorizontal]} />
    <View style={s.glint} />
  </View>;
}

function SceneArt({ scene }: { scene: Scene }) {
  const s = useStyles();
  const [preference, setPreference] = useState<'loading' | 'reduce' | 'allow'>('loading');
  const first = useRef(true);
  const original = useRef(scene).current;
  const frame = frames[scene];
  const x = useRef(new Animated.Value(frame[0])).current;
  const tilt = useRef(new Animated.Value(frame[1])).current;
  const zoom = useRef(new Animated.Value(frame[2])).current;
  const satellites = useRef(new Animated.Value(frame[3])).current;

  useEffect(() => {
    let active = true;
    let changed = false;
    const set = (value: boolean) => setPreference(value ? 'reduce' : 'allow');
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => { changed = true; set(value); });
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active && !changed) set(value); }).catch(() => {
      if (active && !changed) setPreference('reduce');
    });
    return () => { active = false; sub.remove(); };
  }, []);

  useEffect(() => {
    const [nextX, nextTilt, nextZoom, nextSatellites] = frames[scene];
    if (preference !== 'allow') {
      x.setValue(nextX); tilt.setValue(nextTilt); zoom.setValue(nextZoom); satellites.setValue(nextSatellites);
      if (preference === 'reduce') first.current = false;
      return;
    }
    if (first.current && scene === original && (scene === 'home' || scene === 'doctor')) {
      const [entryX, entryTilt, entryZoom] = scene === 'doctor' ? [34, -19, 0.70] : frames.entry;
      x.setValue(entryX); tilt.setValue(entryTilt); zoom.setValue(entryZoom);
    }
    first.current = false;
    const transition = (value: Animated.Value, toValue: number, duration: number) =>
      Animated.timing(value, { toValue, duration, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' });
    const motion = Animated.parallel([
      transition(x, nextX, 370), transition(tilt, nextTilt, 370), transition(zoom, nextZoom, 370),
      transition(satellites, nextSatellites, 315),
    ]);
    motion.start();
    return () => motion.stop();
  }, [scene, preference, original, x, tilt, zoom, satellites]);

  const rotation = tilt.interpolate({ inputRange: [-20, 20], outputRange: ['-20deg', '20deg'], extrapolate: 'clamp' });
  const scatter = satellites.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const drift = satellites.interpolate({ inputRange: [0, 1], outputRange: [-13, 0] });
  const doctor = scene === 'doctor';

  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" testID={'studio-art-' + scene} style={s.stage}>
      <View style={[s.orbit, doctor && s.doctorOrbit]} />
      <View style={[s.orbitSpark, doctor && s.blueSpark]} />
      <Animated.View accessible={false} testID="studio-art-main"
        style={[s.main, { transform: [{ translateX: x }, { rotate: rotation }, { scale: zoom }] }]}>
        {doctor ? (
          <View style={s.journal}>
            <View style={s.journalTab} />
            <View style={s.journalLine} />
            <View style={[s.journalLine, s.journalShort]} />
            <View style={s.stamp}><View style={s.stampTick} /></View>
          </View>
        ) : <GlassCross />}
      </Animated.View>
      {!doctor && <Animated.View accessible={false} testID="studio-art-satellites"
        style={[s.satellites, { opacity: satellites, transform: [{ translateX: drift }, { scale: scatter }] }]}>
        <View style={s.miniCross}><GlassCross tint="blue" /></View>
        <View style={[s.miniCross, s.tinyCross]}><GlassCross /></View>
      </Animated.View>}
    </View>
  );
}

export function StudioHeader({ title, role, scene = 'home', children }: {
  title: string; role: 'patient' | 'doctor'; scene?: Exclude<Scene, 'doctor'>; children: ReactNode;
}) {
  const { t } = useLocale();
  const s = useStyles();
  const doctor = role === 'doctor';
  return (
    <View style={[s.panel, doctor && s.clinician]}>
      <SceneArt scene={doctor ? 'doctor' : scene} />
      <View style={s.copy}>
        <Text style={[s.label, doctor && s.clinicianText]}>
          {doctor ? t("КАБИНЕТ ВРАЧА") : t("КАБИНЕТ ПАЦИЕНТА")}
        </Text>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

const makeStyles = (palette: Palette, dark: boolean) => StyleSheet.create({
  underlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: dark ? '#212640' : '#DEEBFB' },
  image: { width: '100%', height: '100%', opacity: dark ? 0.32 : 1 },
  stage: { position: 'absolute', opacity: dark ? 0.60 : 1, right: 1, top: 0, bottom: 0, width: '50%', maxWidth: 166, justifyContent: 'center' },
  orbit: { position: 'absolute', left: 4, right: 9, top: 18, bottom: 17, borderRadius: 80, borderWidth: 1,
    borderColor: dark ? 'rgba(210,174,243,0.37)' : 'rgba(156,116,185,0.20)', transform: [{ rotate: '-17deg' }] },
  doctorOrbit: { borderColor: dark ? 'rgba(170,213,255,0.37)' : 'rgba(79,144,206,0.24)', transform: [{ rotate: '12deg' }] },
  orbitSpark: { position: 'absolute', width: 6, height: 6, borderRadius: 4, right: 23, top: 17, backgroundColor: '#D6B7EC' },
  blueSpark: { backgroundColor: '#A8D0F5' },
  main: { width: 72, height: 72, alignItems: 'center', justifyContent: 'center' },
  cross: { width: 72, height: 72, alignItems: 'center', justifyContent: 'center' },
  crossVertical: { position: 'absolute', width: 33, height: 72, borderRadius: 13, backgroundColor: dark ? '#9578BF' : '#D9C6F1',
    borderWidth: 1, borderColor: '#FDFBFF', boxShadow: '2px 3px 13px rgba(166,126,207,0.30)' },
  crossHorizontal: { position: 'absolute', width: 72, height: 32, borderRadius: 13, backgroundColor: dark ? '#A781C3' : '#E7D0F5',
    borderWidth: 1, borderColor: '#FFF8FF', boxShadow: '0px 2px 10px rgba(174,115,192,0.22)' },
  glint: { position: 'absolute', width: 30, height: 4, top: 23, left: 9, borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.72)' },
  coolVertical: { backgroundColor: '#B8D9F9', borderColor: '#FAFDFF' },
  coolHorizontal: { backgroundColor: '#C1E1FC', borderColor: '#F3FBFF' },
  satellites: { position: 'absolute', left: 66, width: 61, height: 85, justifyContent: 'center' },
  miniCross: { position: 'absolute', top: -10, left: -8, transform: [{ scale: 0.46 }, { rotate: '14deg' }] },
  tinyCross: { top: 24, left: -14, transform: [{ scale: 0.30 }, { rotate: '-10deg' }] },
  journal: { width: 53, height: 68, paddingLeft: 10, paddingTop: 19, gap: 8, borderRadius: 12, borderWidth: 1,
    borderColor: '#FFFFFF', backgroundColor: dark ? '#648BB6' : '#BFDDFC', boxShadow: '3px 5px 14px rgba(39,91,160,0.25)' },
  journalTab: { position: 'absolute', width: 24, height: 8, top: -4, left: 14, borderRadius: 5, backgroundColor: '#F0FAFF' },
  journalLine: { width: 28, height: 3, borderRadius: 3, backgroundColor: '#82AEDC' },
  journalShort: { width: 19 },
  stamp: { position: 'absolute', right: -8, bottom: -1, width: 28, height: 28, borderRadius: 15, borderWidth: 1,
    borderColor: '#FFFFFF', backgroundColor: '#D3EFFF', alignItems: 'center', justifyContent: 'center' },
  stampTick: { width: 12, height: 7, borderLeftWidth: 2, borderBottomWidth: 2, borderColor: '#3B73AC',
    transform: [{ rotate: '-45deg' }], marginTop: -3 },
  panel: { position: 'relative', overflow: 'hidden', minHeight: 99, paddingHorizontal: 17,
    paddingVertical: 14, backgroundColor: palette.patientPanel, borderRadius: 27,
    borderWidth: 1, borderColor: palette.patientLine, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  clinician: { backgroundColor: palette.doctorPanel, borderColor: palette.doctorLine },
  copy: { flex: 1, minWidth: 0 },
  label: { color: palette.patient, fontSize: 10, fontWeight: '700', letterSpacing: 1.05, marginBottom: 4 },
  clinicianText: { color: palette.doctor },
  title: { color: palette.heading, fontSize: 28, lineHeight: 34, letterSpacing: -0.95, fontWeight: '700' },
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
