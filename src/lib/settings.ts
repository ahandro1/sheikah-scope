import { useCallback, useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Small persisted app settings, shared across screens via a module-level store
 * (same pattern as the pin store — tab screens stay mounted, so per-instance
 * state would go stale).
 *
 * headingDisplayMode is DISPLAY-ONLY: the HUD shows true or magnetic heading
 * so the user can cross-check against other compass apps. Pin placement always
 * uses true north — map coordinates are true-north referenced, and placing
 * with magnetic heading would bake the local declination (up to ~15°) into
 * every pin as error.
 */
export type HeadingDisplayMode = 'true' | 'magnetic';

const STORAGE_KEY = 'sheikah-scope:settings';

interface Settings {
  headingDisplayMode: HeadingDisplayMode;
  /**
   * Constant correction (degrees) ADDED to the raw sensor pitch before it is
   * used for ray-casting and shown on the HUD. Set by "level to horizon"
   * calibration: aim at the true horizon, and the trim is chosen so the
   * corrected pitch reads 0 there. Cancels a systematic accelerometer/hold
   * bias that otherwise makes level aims land the pin far too close.
   */
  pitchTrimDeg: number;
}

let settings: Settings = { headingDisplayMode: 'true', pitchTrimDeg: 0 };
let loadStarted = false;
const subscribers = new Set<() => void>();

function setSettings(next: Settings): void {
  settings = next;
  subscribers.forEach((notify) => notify());
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
}

function startLoad(): void {
  if (loadStarted) return;
  loadStarted = true;
  AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const next = { ...settings };
      if (parsed && (parsed.headingDisplayMode === 'true' || parsed.headingDisplayMode === 'magnetic')) {
        next.headingDisplayMode = parsed.headingDisplayMode;
      }
      if (parsed && typeof parsed.pitchTrimDeg === 'number' && Number.isFinite(parsed.pitchTrimDeg)) {
        next.pitchTrimDeg = parsed.pitchTrimDeg;
      }
      settings = next;
      subscribers.forEach((notify) => notify());
    })
    .catch(() => {});
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

export function useHeadingDisplayMode(): {
  mode: HeadingDisplayMode;
  toggleMode: () => void;
} {
  const mode = useSyncExternalStore(subscribe, () => settings.headingDisplayMode);

  useEffect(() => {
    startLoad();
  }, []);

  const toggleMode = useCallback(() => {
    setSettings({
      ...settings,
      headingDisplayMode: settings.headingDisplayMode === 'true' ? 'magnetic' : 'true',
    });
  }, []);

  return { mode, toggleMode };
}

export function usePitchTrim(): {
  pitchTrimDeg: number;
  setPitchTrim: (deg: number) => void;
  clearPitchTrim: () => void;
} {
  const pitchTrimDeg = useSyncExternalStore(subscribe, () => settings.pitchTrimDeg);

  useEffect(() => {
    startLoad();
  }, []);

  const setPitchTrim = useCallback((deg: number) => {
    setSettings({ ...settings, pitchTrimDeg: deg });
  }, []);

  const clearPitchTrim = useCallback(() => {
    setSettings({ ...settings, pitchTrimDeg: 0 });
  }, []);

  return { pitchTrimDeg, setPitchTrim, clearPitchTrim };
}
