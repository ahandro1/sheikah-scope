import React from 'react';
import { View, StyleSheet } from 'react-native';
import { COLORS } from './theme';

const SIZE = 220;
const RING_THICKNESS = 1.5;
const TICK_COUNT = 12;
const TICK_LENGTH = 10;

interface ReticleProps {
  /** Pulses/highlights briefly after a successful mark. */
  marked?: boolean;
}

/**
 * Central circular reticle: thin ring + tick marks + tiny center dot.
 * Sheikah-slate flavored (cyan ring, warm-gold center dot).
 */
export default function Reticle({ marked = false }: ReticleProps) {
  const ticks = Array.from({ length: TICK_COUNT }, (_, i) => {
    const angle = (i * 360) / TICK_COUNT;
    const isMajor = i % 3 === 0;
    return (
      <View
        key={i}
        style={[
          styles.tickWrapper,
          {
            transform: [
              { rotate: `${angle}deg` },
            ],
          },
        ]}
      >
        <View
          style={[
            styles.tick,
            isMajor && styles.tickMajor,
          ]}
        />
      </View>
    );
  });

  return (
    <View pointerEvents="none" style={styles.container}>
      <View style={[styles.ring, marked && styles.ringMarked]}>{ticks}</View>
      <View style={[styles.centerDot, marked && styles.centerDotMarked]} />
      {/* Crosshair */}
      <View style={styles.crosshairH} />
      <View style={styles.crosshairV} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: SIZE,
    height: SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: RING_THICKNESS,
    borderColor: COLORS.cyan,
    opacity: 0.85,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringMarked: {
    borderColor: COLORS.gold,
  },
  tickWrapper: {
    position: 'absolute',
    width: SIZE,
    height: SIZE,
    alignItems: 'center',
  },
  tick: {
    width: 1,
    height: TICK_LENGTH,
    backgroundColor: COLORS.cyan,
    opacity: 0.6,
  },
  tickMajor: {
    width: 1.5,
    height: TICK_LENGTH * 1.6,
    opacity: 0.9,
  },
  centerDot: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.gold,
  },
  centerDotMarked: {
    backgroundColor: COLORS.cyan,
  },
  crosshairH: {
    position: 'absolute',
    width: 18,
    height: 1,
    backgroundColor: COLORS.cyan,
    opacity: 0.5,
  },
  crosshairV: {
    position: 'absolute',
    width: 1,
    height: 18,
    backgroundColor: COLORS.cyan,
    opacity: 0.5,
  },
});
