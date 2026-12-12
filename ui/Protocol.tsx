import React from 'react';
import { StyleSheet, View } from 'react-native';
import { visitReference, type Appointment } from '../api';
import { publishedNote } from '../visit-status';
import { palette as p } from './theme';
import { Text } from './typography';

// Keep the original wire format for existing drafts. Publication is not proof
// that a visit has happened, so the UI uses neutral language in both roles.
const summaryLabel = 'Итог: ';
const nextLabel = '\nСледующий шаг: ';
export type Protocol = { summary: string; next: string };

export function readProtocol(note = ''): Protocol {
  const split = note.lastIndexOf(nextLabel);
  if (note.startsWith(summaryLabel) && split > summaryLabel.length) {
    const summary = note.slice(summaryLabel.length, split);
    const next = note.slice(split + nextLabel.length);
    if (summary.trim() && next.trim() && !/[\r\n]/.test(next) &&
        formatProtocol({ summary, next }) === note) return { summary, next };
  }
  return { summary: note, next: '' };
}

export function formatProtocol({ summary, next }: Protocol): string {
  return next.trim() ? summaryLabel + summary.trim() + nextLabel + next.trim() : summary.trim();
}

// A booking becoming due is not evidence that a visit took place, or that a
// note is the built-in example. Only the preloaded synthetic row is a sample.
export const isSample = (item: Appointment) => item.id === 'history-north';

export function providerLine(item: Appointment) {
  const branch = item.clinicName.replace(/ · демо$/, '');
  const doctor = item.doctorName === 'Врач · демо' ? 'Демо-врач' : item.doctorName;
  return 'Филиал «' + branch + '» · ' + doctor;
}

export function ProtocolFields({ note, hideLabel = false }: { note: string; hideLabel?: boolean }) {
  const { summary, next } = readProtocol(note);
  return (
    <View style={s.fields}>
      <View style={s.field}>
        {!hideLabel && <Text style={s.label}>Заметка врача</Text>}
        <Text selectable style={s.text}>{summary}</Text>
      </View>
      {!!next && <View style={s.field}>
        <Text style={s.label}>Следующий шаг</Text>
        <Text selectable style={s.text}>{next}</Text>
      </View>}
    </View>
  );
}

// Never infer visibility from the presence of text in an appointment.
export function PublishedDocument({ item, testID }: { item: Appointment; testID: string }) {
  const note = publishedNote(item);
  if (!note) return null;
  const sample = isSample(item);
  return (
    <View style={s.entry} testID={testID}>
      <View style={s.header}>
        <Text style={[s.kicker, sample && s.sample]}>{sample ? 'Образец из истории' : 'Опубликовано'}</Text>
        <Text style={s.reference} selectable>№ {visitReference(item.id)}</Text>
      </View>
      <View style={s.field}>
        <Text style={s.title}>{item.serviceName}</Text>
        <Text style={s.text}>{item.slotLabel} · UTC+5</Text>
        <Text style={s.provider}>{providerLine(item)}</Text>
      </View>
      <View style={s.line} />
      <ProtocolFields note={note} hideLabel={sample} />
    </View>
  );
}

const s = StyleSheet.create({
  entry: { gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: 5 },
  kicker: { color: p.success, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  sample: { color: p.muted },
  reference: { fontSize: 13, lineHeight: 19, color: p.heading, fontWeight: '600', fontVariant: ['tabular-nums'] },
  title: { fontSize: 18, lineHeight: 24, fontWeight: '700', color: p.heading, letterSpacing: -0.3 },
  provider: { color: p.muted, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  line: { height: 1, backgroundColor: p.line },
  fields: { gap: 12 },
  field: { gap: 3 },
  label: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: p.heading },
  text: { color: p.body, fontSize: 15, lineHeight: 22, fontWeight: '400' },
});
