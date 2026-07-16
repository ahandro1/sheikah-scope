import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS } from './theme';
import { formatDistance } from './cardinal';

export type TargetConfidence = 'high' | 'medium' | 'low';

interface TargetReadoutProps {
  distanceM: number | null;
  loading: boolean;
  /** Optional low end of a distance range, meters. Renders "X (low–high)" when paired with distanceHighM. */
  distanceLowM?: number | null;
  /** Optional high end of a distance range, meters. */
  distanceHighM?: number | null;
  /** Optional confidence bucket — renders a small colored dot next to the distance. */
  confidence?: TargetConfidence | null;
  /** When true, the range is open-ended (e.g. terrain ray never resolved a far bound) — appends "+" to the high value. */
  openEnded?: boolean;
}

const CONFIDENCE_COLORS: Record<TargetConfidence, string> = {
  high: '#5CE18C', // green — Sheikah-consistent (cyan-family hue, higher saturation for a clear "good" signal)
  medium: COLORS.gold, // amber
  low: COLORS.warn, // red/orange, matches existing warning color
};

/**
 * Format a low/high distance range as "(0.9–1.8)" or, when the two bounds
 * cross the m/km boundary, "(900 m–1.8 km)". Keeps a single trailing unit
 * when both bounds share one (the common case) to match "1.2 km (0.9–1.8)"
 * rather than repeating "km" on both numbers.
 */
function formatRange(lowM: number, highM: number, openEnded: boolean): string {
  const lowStr = formatDistance(lowM);
  const highStr = formatDistance(highM);
  const suffix = openEnded ? '+' : '';
  const lowUnit = lowStr.endsWith('km') ? 'km' : 'm';
  const highUnit = highStr.endsWith('km') ? 'km' : 'm';
  if (lowUnit === highUnit) {
    // Strip the shared unit (and separating space) off the low bound so it
    // reads "0.9–1.8 km" instead of "0.9 km–1.8 km".
    const lowVal = lowStr.slice(0, lowStr.length - lowUnit.length - 1);
    return `(${lowVal}–${highStr}${suffix})`;
  }
  return `(${lowStr}–${highStr}${suffix})`;
}

/**
 * "Distance to target" readout shown under the reticle. Shows a subtle "sky" hint
 * when the target is null — mirroring BotW refusing a pin above the ridgeline.
 *
 * Optionally renders a range ("1.2 km (0.9–1.8)"), an open-ended "+" suffix,
 * and a confidence dot. All new props are optional and null-safe — when
 * absent, behavior/appearance is unchanged from the single-distance readout.
 */
export default function TargetReadout({
  distanceM,
  loading,
  distanceLowM = null,
  distanceHighM = null,
  confidence = null,
  openEnded = false,
}: TargetReadoutProps) {
  const noHit = distanceM === null && !loading;
  const hasRange = distanceLowM !== null && distanceHighM !== null;

  return (
    <View style={styles.container} pointerEvents="none">
      <View style={styles.distanceRow}>
        {confidence !== null && !loading && (
          <View
            style={[styles.confidenceDot, { backgroundColor: CONFIDENCE_COLORS[confidence] }]}
          />
        )}
        <Text style={[styles.distance, noHit && styles.distanceDim]}>
          {loading
            ? '…'
            : hasRange
              ? `${formatDistance(distanceM)} ${formatRange(distanceLowM as number, distanceHighM as number, openEnded)}`
              : formatDistance(distanceM)}
        </Text>
      </View>
      {noHit && <Text style={styles.skyHint}>aiming at the sky</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 14,
    alignItems: 'center',
  },
  distanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  confidenceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  distance: {
    color: COLORS.gold,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  distanceDim: {
    color: COLORS.textDim,
  },
  skyHint: {
    marginTop: 2,
    color: COLORS.textDim,
    fontSize: 12,
    fontStyle: 'italic',
  },
});
