import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS } from './theme';
import { formatDistance } from './cardinal';

interface TargetReadoutProps {
  distanceM: number | null;
  loading: boolean;
}

/**
 * "Distance to target" readout shown under the reticle. Shows a subtle "sky" hint
 * when the target is null — mirroring BotW refusing a pin above the ridgeline.
 */
export default function TargetReadout({ distanceM, loading }: TargetReadoutProps) {
  const noHit = distanceM === null && !loading;
  return (
    <View style={styles.container} pointerEvents="none">
      <Text style={[styles.distance, noHit && styles.distanceDim]}>
        {loading ? '…' : formatDistance(distanceM)}
      </Text>
      {noHit && <Text style={styles.skyHint}>aiming at the sky</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 14,
    alignItems: 'center',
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
