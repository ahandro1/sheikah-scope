import { useCallback, useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Landmark compass calibration (fully offline).
 *
 * Flow: the user long-presses a point they can physically SEE on the Map tab →
 * a calibration target is stored here → the Scope tab shows a calibration
 * banner → the user aims the reticle at that real-world point and taps
 * Calibrate → offset = (bearing the compass SHOULD read, from GPS + map
 * geometry) − (what it actually read). The offset is then added to every
 * subsequent heading (display AND raycast), cancelling this phone's compass
 * bias on the spot.
 *
 * The offset is persisted but deliberately surfaced on the HUD (CAL chip) so
 * it can be cleared: compass bias varies with location and surroundings.
 */

export interface CalibrationTarget {
  lat: number;
  lon: number;
}

export interface CalibrationState {
  /** Pending target waiting for the user to aim at it (null = none). */
  target: CalibrationTarget | null;
  /** Active heading correction in degrees, added to raw heading. 0 = none. */
  offsetDeg: number;
  /** When the offset was measured (ms epoch), null if no offset. */
  calibratedAt: number | null;
}

const STORAGE_KEY = 'sheikah-scope:calibration';

/** Calibrating against a target closer than this is too GPS-noise-sensitive. */
export const MIN_CALIBRATION_DISTANCE_M = 250;

let state: CalibrationState = { target: null, offsetDeg: 0, calibratedAt: null };
let loadStarted = false;
const subscribers = new Set<() => void>();

function emit(next: CalibrationState, persist: boolean): void {
  state = next;
  subscribers.forEach((notify) => notify());
  if (persist) {
    AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ offsetDeg: next.offsetDeg, calibratedAt: next.calibratedAt }),
    ).catch(() => {});
  }
}

function startLoad(): void {
  if (loadStarted) return;
  loadStarted = true;
  AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.offsetDeg === 'number' && Number.isFinite(parsed.offsetDeg)) {
        // The pending target is session-only; only the offset persists.
        emit(
          {
            target: state.target,
            offsetDeg: parsed.offsetDeg,
            calibratedAt: typeof parsed.calibratedAt === 'number' ? parsed.calibratedAt : null,
          },
          false,
        );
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

/** Normalize any degree value into (−180, 180] — offsets are small signed angles. */
export function signedDeltaDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Apply the active offset to a raw heading, returning [0, 360). */
export function applyOffset(rawHeadingDeg: number, offsetDeg: number): number {
  let h = (rawHeadingDeg + offsetDeg) % 360;
  if (h < 0) h += 360;
  return h;
}

export function useCalibration(): {
  target: CalibrationTarget | null;
  offsetDeg: number;
  calibratedAt: number | null;
  setTarget: (target: CalibrationTarget | null) => void;
  /** Store a measured offset (already computed as expected − measured). */
  commitOffset: (offsetDeg: number) => void;
  clear: () => void;
} {
  const snapshot = useSyncExternalStore(subscribe, () => state);

  useEffect(() => {
    startLoad();
  }, []);

  const setTarget = useCallback((target: CalibrationTarget | null) => {
    emit({ ...state, target }, false);
  }, []);

  const commitOffset = useCallback((offsetDeg: number) => {
    emit(
      { target: null, offsetDeg: signedDeltaDeg(offsetDeg), calibratedAt: Date.now() },
      true,
    );
  }, []);

  const clear = useCallback(() => {
    emit({ target: null, offsetDeg: 0, calibratedAt: null }, true);
  }, []);

  return {
    target: snapshot.target,
    offsetDeg: snapshot.offsetDeg,
    calibratedAt: snapshot.calibratedAt,
    setTarget,
    commitOffset,
    clear,
  };
}
