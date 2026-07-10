import { useEffect, useRef, useState } from 'react';
import * as Location from 'expo-location';
import { DeviceMotion } from 'expo-sensors';

/**
 * SENSOR PIPELINE — see AGENTS.md task spec for the verified research pass this
 * implementation is based on. Do not "improve" the approach without re-verifying
 * against Apple/Expo docs; the choices below (trueHeading over DeviceMotion yaw,
 * gravity-vector pitch, circular-mean smoothing) are deliberate.
 */

// -----------------------------------------------------------------------------
// PITCH_SIGN calibration constant
// -----------------------------------------------------------------------------
// Pitch of the camera axis (back camera = device -Z, held in portrait) is derived
// from the gravity vector: pitchRad = atan2(g.z, hypot(g.x, g.y)).
// The SIGN of g.z in expo-sensors' DeviceMotion output is NOT verified on-device.
// Default is +1 (aiming the phone/camera up is assumed to increase pitch).
// ON-DEVICE CALIBRATION CHECKLIST:
//   1. Open the hidden sensor-debug panel (long-press the heading readout on ScopeScreen).
//   2. Hold the phone upright in portrait and tilt the top edge (camera pointing) UP toward the sky.
//   3. Watch "computed pitch" in the debug panel.
//      - If pitch increases (goes positive) while aiming up: PITCH_SIGN = +1 is correct, leave as-is.
//      - If pitch decreases (goes negative) while aiming up: flip PITCH_SIGN to -1 below.
export const PITCH_SIGN: 1 | -1 = 1;

// -----------------------------------------------------------------------------
// Smoothing constants
// -----------------------------------------------------------------------------
const GRAVITY_SMOOTHING_ALPHA = 0.15;
// HEADING IS NOT SMOOTHED. iOS heading events only fire WHILE the heading
// changes; when the user stops turning, events stop and any app-side smoothed
// value freezes wherever it got to — lagging the real aim by up to the
// smoothing window (observed as pins landing 10-90° off-bearing). CLHeading is
// already sensor-fused and filtered by iOS, so the raw value is used directly.
const DEVICE_MOTION_INTERVAL_MS = 33;

// -----------------------------------------------------------------------------
// Contract types
// -----------------------------------------------------------------------------
export interface ScopeSensorState {
  headingDeg: number | null; // camera azimuth, true north preferred (RAYCAST USES THIS)
  magHeadingDeg: number | null; // raw magnetic heading, for display-mode toggle only
  headingSource: 'true' | 'magnetic' | null;
  headingAccuracy: number | null; // raw value, uninterpreted
  pitchDeg: number | null; // camera axis above horizon, + = up (pending sign verification)
  location: { lat: number; lon: number; accuracyM: number | null } | null;
  permissionGranted: boolean | null; // null = not asked yet
}

export interface RawSensorDebug {
  rawHeading: number | null;
  rawTrueHeading: number | null;
  rawAccuracy: number | null;
  gravity: { x: number; y: number; z: number } | null;
  headingEventsPerSec: number;
}

// -----------------------------------------------------------------------------
// Internal shared smoothing helpers
// -----------------------------------------------------------------------------

/** Exponential smoothing for a scalar. */
function expSmooth(prev: number | null, next: number, alpha: number): number {
  if (prev === null || Number.isNaN(prev)) return next;
  return prev + alpha * (next - prev);
}

function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d < 0) d += 360;
  return d;
}

// -----------------------------------------------------------------------------
// useScopeSensors
// -----------------------------------------------------------------------------

export function useScopeSensors(active: boolean): ScopeSensorState {
  const [state, setState] = useState<ScopeSensorState>({
    headingDeg: null,
    magHeadingDeg: null,
    headingSource: null,
    headingAccuracy: null,
    pitchDeg: null,
    location: null,
    permissionGranted: null,
  });

  // Smoothed gravity persisted across updates without forcing re-renders per-frame.
  const smoothedGravityRef = useRef<{ x: number; y: number; z: number } | null>(null);

  useEffect(() => {
    if (!active) {
      // Reset transient (non-permission) state when deactivated; unsubscribe below.
      setState((s) => ({
        ...s,
        headingDeg: null,
        magHeadingDeg: null,
        headingSource: null,
        headingAccuracy: null,
        pitchDeg: null,
        location: null,
      }));
      smoothedGravityRef.current = null;
      return;
    }

    let cancelled = false;
    let locationSub: Location.LocationSubscription | null = null;
    let headingSub: Location.LocationSubscription | null = null;
    let motionSub: { remove: () => void } | null = null;

    async function start() {
      // Request foreground location permission before starting.
      const { status } = await Location.requestForegroundPermissionsAsync();
      const granted = status === 'granted';
      if (cancelled) return;
      setState((s) => ({ ...s, permissionGranted: granted }));
      if (!granted) return;

      // Active location subscription — trueHeading needs this alive alongside
      // the heading watcher (per Apple/Expo: tilt-compensated true heading
      // requires an active location fix).
      locationSub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: 500,
          distanceInterval: 1,
        },
        (loc) => {
          if (cancelled) return;
          setState((s) => ({
            ...s,
            location: {
              lat: loc.coords.latitude,
              lon: loc.coords.longitude,
              accuracyM: loc.coords.accuracy,
            },
          }));
        }
      );
      if (cancelled) {
        locationSub?.remove();
        return;
      }

      // Heading watcher — trueHeading IS the back-camera compass azimuth when
      // the phone is held upright in portrait (iOS tilt-compensates).
      headingSub = await Location.watchHeadingAsync((h) => {
        if (cancelled) return;
        let headingSource: 'true' | 'magnetic';
        let rawHeadingValue: number;
        if (h.trueHeading >= 0) {
          headingSource = 'true';
          rawHeadingValue = h.trueHeading;
        } else {
          // trueHeading < 0 => invalid; fall back to magnetic and flag it.
          headingSource = 'magnetic';
          rawHeadingValue = h.magHeading;
        }
        setState((s) => ({
          ...s,
          // Raw, unsmoothed — see header comment. iOS has already fused/filtered it.
          headingDeg: normalizeDeg(rawHeadingValue),
          magHeadingDeg: normalizeDeg(h.magHeading),
          headingSource,
          // RAW value passed through unmodified — do not interpret (0-3 quantization
          // semantics on Expo are unverified; -1 = invalid per Apple docs).
          headingAccuracy: h.accuracy,
        }));
      });
      if (cancelled) {
        headingSub?.remove();
        return;
      }

      // DeviceMotion — used ONLY for pitch (gravity vector), NEVER for azimuth.
      // Expo's rotation/yaw reference frame is arbitrary-per-session, not north.
      DeviceMotion.setUpdateInterval(DEVICE_MOTION_INTERVAL_MS);
      motionSub = DeviceMotion.addListener((measurement) => {
        if (cancelled) return;
        // expo-sensors DeviceMotion does not expose a top-level `gravity` field;
        // accelerationIncludingGravity's direction (normalized) serves the same
        // purpose for a slow-moving/handheld device — the linear-acceleration
        // component averages out under exponential smoothing.
        const aig = measurement.accelerationIncludingGravity;
        if (!aig) return;
        const mag = Math.hypot(aig.x, aig.y, aig.z);
        if (mag === 0) return;
        const unit = { x: aig.x / mag, y: aig.y / mag, z: aig.z / mag };

        const prevG = smoothedGravityRef.current;
        const smoothedG = {
          x: expSmooth(prevG?.x ?? null, unit.x, GRAVITY_SMOOTHING_ALPHA),
          y: expSmooth(prevG?.y ?? null, unit.y, GRAVITY_SMOOTHING_ALPHA),
          z: expSmooth(prevG?.z ?? null, unit.z, GRAVITY_SMOOTHING_ALPHA),
        };
        smoothedGravityRef.current = smoothedG;

        const pitchRad = Math.atan2(smoothedG.z, Math.hypot(smoothedG.x, smoothedG.y));
        const pitchDeg = PITCH_SIGN * ((pitchRad * 180) / Math.PI);

        setState((s) => ({ ...s, pitchDeg }));
      });
    }

    start();

    return () => {
      cancelled = true;
      locationSub?.remove();
      headingSub?.remove();
      motionSub?.remove();
    };
  }, [active]);

  return state;
}

// -----------------------------------------------------------------------------
// useRawSensorDebug — hidden debug panel data source
// -----------------------------------------------------------------------------

export function useRawSensorDebug(active: boolean): RawSensorDebug {
  const [debugState, setDebugState] = useState<RawSensorDebug>({
    rawHeading: null,
    rawTrueHeading: null,
    rawAccuracy: null,
    gravity: null,
    headingEventsPerSec: 0,
  });

  const eventTimestampsRef = useRef<number[]>([]);

  useEffect(() => {
    if (!active) {
      setDebugState({
        rawHeading: null,
        rawTrueHeading: null,
        rawAccuracy: null,
        gravity: null,
        headingEventsPerSec: 0,
      });
      eventTimestampsRef.current = [];
      return;
    }

    let cancelled = false;
    let headingSub: Location.LocationSubscription | null = null;
    let motionSub: { remove: () => void } | null = null;

    async function start() {
      headingSub = await Location.watchHeadingAsync((h) => {
        if (cancelled) return;
        const now = Date.now();
        const timestamps = eventTimestampsRef.current;
        timestamps.push(now);
        // Keep only events from the last 1000ms to compute a rolling rate.
        const cutoff = now - 1000;
        while (timestamps.length > 0 && timestamps[0] < cutoff) {
          timestamps.shift();
        }
        setDebugState((s) => ({
          ...s,
          rawHeading: h.magHeading,
          rawTrueHeading: h.trueHeading,
          rawAccuracy: h.accuracy,
          headingEventsPerSec: timestamps.length,
        }));
      });
      if (cancelled) {
        headingSub?.remove();
        return;
      }

      DeviceMotion.setUpdateInterval(DEVICE_MOTION_INTERVAL_MS);
      motionSub = DeviceMotion.addListener((measurement) => {
        if (cancelled) return;
        const aig = measurement.accelerationIncludingGravity;
        if (!aig) return;
        setDebugState((s) => ({
          ...s,
          gravity: { x: aig.x, y: aig.y, z: aig.z },
        }));
      });
    }

    start();

    return () => {
      cancelled = true;
      headingSub?.remove();
      motionSub?.remove();
    };
  }, [active]);

  return debugState;
}
