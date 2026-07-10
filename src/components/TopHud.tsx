import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { COLORS } from './theme';
import { formatHeading, formatPitch } from './cardinal';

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
}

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
