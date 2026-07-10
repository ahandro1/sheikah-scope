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
}

let settings: Settings = { headingDisplayMode: 'true' };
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
      if (parsed && (parsed.headingDisplayMode === 'true' || parsed.headingDisplayMode === 'magnetic')) {
        settings = { ...settings, headingDisplayMode: parsed.headingDisplayMode };
        subscribers.forEach((notify) => notify());
      }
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
