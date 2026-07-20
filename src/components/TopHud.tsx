import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { COLORS } from './theme';
import { formatHeading, formatPitch } from './cardinal';

type Steadiness = 'steady' | 'ok' | 'unstable';

interface TopHudProps {
  headingDeg: number | null;
  headingSource: 'true' | 'magnetic' | null;
  displayMode: 'true' | 'magnetic';
  onToggleDisplayMode: () => void;
  pitchDeg: number | null;
  accuracyBad: boolean;
  /** Active landmark-calibration offset (degrees), null when uncalibrated. */
  calOffsetDeg?: number | null;
  onClearCalibration?: () => void;
  onHeadingLongPress: () => void;
  /** Rolling-window steadiness (see lib/sensors computeShotSolution). Omit to hide the dot. */
  steadiness?: Steadiness | null;
  /** Active horizon pitch-trim (degrees), 0/null when uncalibrated. */
  pitchTrimDeg?: number | null;
  onClearPitchTrim?: () => void;
}

const STEADINESS_COLORS: Record<Steadiness, string> = {
  steady: '#5CE18C',
  ok: COLORS.gold,
  unstable: COLORS.warn,
};

const STEADINESS_LABELS: Record<Steadiness, string> = {
  steady: 'STEADY',
  ok: 'OK',
  unstable: 'UNSTABLE',
};

/**
 * Top bar: heading in degrees + cardinal, pitch degrees, and a compass-accuracy
 * warning chip. Long-pressing the heading readout toggles the sensor-debug panel.
 * Tapping the TRUE/MAG tag switches which north the readout displays (display
 * only — pin placement always uses true north).
 */
export default function TopHud({
  headingDeg,
  headingSource,
  displayMode,
  onToggleDisplayMode,
  pitchDeg,
  accuracyBad,
  calOffsetDeg = null,
  onClearCalibration,
  onHeadingLongPress,
  steadiness = null,
  pitchTrimDeg = null,
  onClearPitchTrim,
}: TopHudProps) {
  return (
    <View style={styles.container} pointerEvents="box-none">
      <Pressable
        onLongPress={onHeadingLongPress}
        delayLongPress={800}
        style={styles.headingChip}
      >
        <Text style={styles.headingText}>{formatHeading(headingDeg)}</Text>
        <Pressable onPress={onToggleDisplayMode} hitSlop={8}>
          <Text style={styles.sourceTag}>
            {displayMode === 'magnetic' ? 'MAG' : 'TRUE'}
            {headingSource === 'magnetic' && displayMode === 'true' ? '?' : ''}
          </Text>
        </Pressable>
        {steadiness !== null && (
          <View style={styles.steadinessChip}>
            <View
              style={[styles.steadinessDot, { backgroundColor: STEADINESS_COLORS[steadiness] }]}
            />
            <Text style={[styles.steadinessLabel, { color: STEADINESS_COLORS[steadiness] }]}>
              {STEADINESS_LABELS[steadiness]}
            </Text>
          </View>
        )}
      </Pressable>

      <View style={styles.pitchChip}>
        <Text style={styles.pitchLabel}>PITCH</Text>
        <Text style={styles.pitchText}>{formatPitch(pitchDeg)}</Text>
        {calOffsetDeg !== null && (
          <Pressable onPress={onClearCalibration} hitSlop={8} style={styles.calChip}>
            <Text style={styles.calChipText}>
              CAL {calOffsetDeg >= 0 ? '+' : ''}
              {calOffsetDeg.toFixed(1)}°
            </Text>
          </Pressable>
        )}
        {pitchTrimDeg !== null && pitchTrimDeg !== 0 && (
          <Pressable onPress={onClearPitchTrim} hitSlop={8} style={styles.calChip}>
            <Text style={styles.calChipText}>
              TRIM {pitchTrimDeg >= 0 ? '+' : ''}
              {pitchTrimDeg.toFixed(1)}°
            </Text>
          </Pressable>
        )}
      </View>

      {accuracyBad && (
        <View style={styles.warnChip}>
          <Text style={styles.warnText}>COMPASS UNCALIBRATED</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingTop: 56,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  headingChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.panelBg,
    borderWidth: 1,
    borderColor: COLORS.panelBorder,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 18,
  },
  headingText: {
    color: COLORS.cyan,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 1,
  },
  sourceTag: {
    marginLeft: 8,
    color: COLORS.gold,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  steadinessChip: {
    marginLeft: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  steadinessDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  steadinessLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  pitchChip: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pitchLabel: {
    color: COLORS.textDim,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.5,
  },
  pitchText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  calChip: {
    marginLeft: 8,
    backgroundColor: 'rgba(232,194,102,0.15)',
    borderWidth: 1,
    borderColor: COLORS.gold,
    borderRadius: 6,
    paddingVertical: 2,
    paddingHorizontal: 6,
  },
  calChipText: {
    color: COLORS.gold,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  warnChip: {
    marginTop: 10,
    backgroundColor: COLORS.warnBg,
    borderWidth: 1,
    borderColor: COLORS.warn,
    borderRadius: 8,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  warnText: {
    color: COLORS.warn,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
});
