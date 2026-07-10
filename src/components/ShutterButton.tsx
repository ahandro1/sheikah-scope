import React from 'react';
import { Pressable, View, StyleSheet } from 'react-native';
import { COLORS } from './theme';

interface ShutterButtonProps {
  onPress: () => void;
  disabled?: boolean;
}

/** Big circular shutter button, Sheikah-slate flavored. */
export default function ShutterButton({ onPress, disabled }: ShutterButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.outer,
        pressed && styles.outerPressed,
        disabled && styles.outerDisabled,
      ]}
    >
      <View style={styles.inner} />
    </Pressable>
  );
}

const SIZE = 78;

const styles = StyleSheet.create({
  outer: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 3,
    borderColor: COLORS.cyan,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(92, 225, 230, 0.08)',
  },
  outerPressed: {
    borderColor: COLORS.gold,
    backgroundColor: 'rgba(232, 184, 75, 0.15)',
  },
  outerDisabled: {
    opacity: 0.4,
  },
  inner: {
    width: SIZE - 22,
    height: SIZE - 22,
    borderRadius: (SIZE - 22) / 2,
    backgroundColor: COLORS.textPrimary,
  },
});
