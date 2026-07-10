import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { COLORS } from './theme';
import type { RawSensorDebug } from '../lib/sensors';
import { PITCH_SIGN } from '../lib/sensors';

interface SensorDebugPanelProps {
  raw: RawSensorDebug;
  smoothedHeadingDeg: number | null;
  headingSource: 'true' | 'magnetic' | null;
  smoothedPitchDeg: number | null;
  onClose: () => void;
}

function fmt(n: number | null | undefined, decimals = 3): string {
  if (n === null || n === undefined || Number.isNaN(n)) return 'null';
  return n.toFixed(decimals);
}

/**
 * Hidden on-device calibration checklist tool. Toggled by long-pressing the
 * heading readout. Shows raw vs smoothed heading, raw accuracy, gravity xyz,
 * computed pitch, heading events/sec, and the PITCH_SIGN currently in effect.
 */
export default function SensorDebugPanel({
  raw,
  smoothedHeadingDeg,
  headingSource,
  smoothedPitchDeg,
  onClose,
}: SensorDebugPanelProps) {
  return (
    <View style={styles.overlay}>
      <ScrollView style={styles.panel} contentContainerStyle={styles.content}>
        <Text style={styles.title}>SENSOR DEBUG</Text>

        <Row label="raw magHeading" value={fmt(raw.rawHeading, 2)} />
        <Row label="raw trueHeading" value={fmt(raw.rawTrueHeading, 2)} />
        <Row label="raw accuracy" value={fmt(raw.rawAccuracy, 0)} />
        <Row label="smoothed heading" value={fmt(smoothedHeadingDeg, 2)} />
        <Row label="heading source" value={headingSource ?? 'null'} />
        <Row label="heading events/sec" value={String(raw.headingEventsPerSec)} />

        <View style={styles.divider} />

        <Row label="gravity.x" value={fmt(raw.gravity?.x)} />
        <Row label="gravity.y" value={fmt(raw.gravity?.y)} />
        <Row label="gravity.z" value={fmt(raw.gravity?.z)} />
        <Row label="computed pitch" value={fmt(smoothedPitchDeg, 2)} />
        <Row label="PITCH_SIGN" value={String(PITCH_SIGN)} />

        <Text style={styles.hint}>
          Aim camera up: pitch should go positive if PITCH_SIGN=+1 is correct.
          If it goes negative instead, flip PITCH_SIGN in src/lib/sensors.ts.
        </Text>

        <Text style={styles.closeBtn} onPress={onClose}>
          CLOSE
        </Text>
      </ScrollView>
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  panel: {
    width: '86%',
    maxHeight: '80%',
    backgroundColor: COLORS.panelBg,
    borderColor: COLORS.panelBorder,
    borderWidth: 1,
    borderRadius: 14,
  },
  content: {
    padding: 18,
  },
  title: {
    color: COLORS.cyan,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 2,
    marginBottom: 12,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  rowLabel: {
    color: COLORS.textDim,
    fontSize: 12,
  },
  rowValue: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
    marginVertical: 10,
  },
  hint: {
    marginTop: 14,
    color: COLORS.textDim,
    fontSize: 11,
    lineHeight: 16,
  },
  closeBtn: {
    marginTop: 18,
    color: COLORS.gold,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: 1,
  },
});
