import React, { type ReactNode } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { palette } from './theme';
import { Text } from './typography';

// One decorative asset, known at build time and available without a network.
const artwork = require('../assets/studio-glass.jpg');
const detail = require('../assets/studio-glass-detail.png');

export function StudioBackdrop({ compact = false }: { compact?: boolean }) {
  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" style={[s.underlay, compact && s.compactUnderlay]}>
      <Image source={compact ? detail : artwork} alt="" accessible={false} fadeDuration={0} resizeMode="cover"
        style={compact ? s.compactImage : s.image} />
    </View>
  );
}

export function StudioHeader({ title, role, children }: {
  title: string; role: 'patient' | 'doctor'; children: ReactNode;
}) {
  const doctor = role === 'doctor';
  return (
    <View style={[s.panel, doctor && s.clinician]}>
      <StudioBackdrop compact />
      <View style={s.copy}>
        <Text style={[s.label, doctor && s.clinicianText]}>
          {doctor ? 'КАБИНЕТ ВРАЧА' : 'КАБИНЕТ ПАЦИЕНТА'}
        </Text>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  underlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#DEEBFB' },
  image: { width: '100%', height: '100%' },
  compactUnderlay: { backgroundColor: 'transparent', opacity: 0.72,
    left: '38%', right: 0 },
  compactImage: { width: '100%', height: '100%', opacity: 0.84 },
  panel: { position: 'relative', overflow: 'hidden', minHeight: 99, paddingHorizontal: 17,
    paddingVertical: 14, backgroundColor: '#F0EEFB', borderRadius: 27,
    borderWidth: 1, borderColor: '#E6DFF2', flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  clinician: { backgroundColor: '#EAF2FD', borderColor: '#D9E5F6' },
  copy: { flex: 1, minWidth: 0 },
  label: { color: palette.patient, fontSize: 10, fontWeight: '700', letterSpacing: 1.05, marginBottom: 4 },
  clinicianText: { color: palette.doctor },
  title: { color: palette.heading, fontSize: 28, lineHeight: 34, letterSpacing: -0.95, fontWeight: '700' },
});
