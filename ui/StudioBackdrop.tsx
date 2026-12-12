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
  underlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#DCE8FA' },
  image: { width: '100%', height: '100%' },
  compactUnderlay: { backgroundColor: 'transparent', opacity: 0.62,
    left: '35%', right: 0 },
  compactImage: { width: '100%', height: '100%', opacity: 0.84 },
  panel: { position: 'relative', overflow: 'hidden', minHeight: 78, paddingHorizontal: 13,
    paddingVertical: 9, backgroundColor: '#EDF2FC', borderRadius: 22,
    borderWidth: 1, borderColor: '#E0E7F5', flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  clinician: { backgroundColor: '#EBF3FC', borderColor: '#DCE8F9' },
  copy: { flex: 1, minWidth: 0 },
  label: { color: palette.patient, fontSize: 10, fontWeight: '700', letterSpacing: 0.75, marginBottom: 3 },
  clinicianText: { color: palette.doctor },
  title: { color: palette.heading, fontSize: 24, lineHeight: 29, letterSpacing: -0.75, fontWeight: '700' },
});
