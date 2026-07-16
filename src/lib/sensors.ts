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
// Shot-solution ring buffer
// -----------------------------------------------------------------------------
// The shutter used to snapshot ONE instantaneous reading. Hand wobble plus the
// gravity EMA's lag (see GRAVITY_SMOOTHING_ALPHA) made that reading
// unrepresentative of where the phone was actually pointed. Instead, every
// heading/pitch sample observed while useScopeSensors is active is appended to
// a short rolling buffer here; at shot time computeShotSolution() derives a
// robust (median-based, wrap-safe) estimate from the last ~700ms.

export interface SensorSample {
  t: number;
  headingRawDeg: number | null;
  headingSource: 'true' | 'magnetic' | null;
  headingAccuracy: number | null;
  gravity: { x: number; y: number; z: number } | null;
  pitchRawDeg: number | null;
}

/** How long samples are retained in the ring buffer. */
const SENSOR_WINDOW_MS = 1500;

let sensorRingBuffer: SensorSample[] = [];

/** Drop samples older than SENSOR_WINDOW_MS relative to now. */
function pruneRingBuffer(now: number): void {
  const cutoff = now - SENSOR_WINDOW_MS;
  let start = 0;
  while (start < sensorRingBuffer.length && sensorRingBuffer[start].t < cutoff) {
    start++;
  }
  if (start > 0) {
    sensorRingBuffer = sensorRingBuffer.slice(start);
  }
}

/**
 * Push a sample into the shared ring buffer. Heading and pitch streams are
 * merged into one timeline with per-field nulls (heading events are sparse;
 * DeviceMotion/pitch samples arrive at ~30Hz) rather than kept separate, so
 * computeShotSolution can do a single time-windowed scan.
 */
function pushSensorSample(sample: Omit<SensorSample, 't'> & { t?: number }): void {
  const t = sample.t ?? Date.now();
  sensorRingBuffer.push({
    t,
    headingRawDeg: sample.headingRawDeg,
    headingSource: sample.headingSource,
    headingAccuracy: sample.headingAccuracy,
    gravity: sample.gravity,
    pitchRawDeg: sample.pitchRawDeg,
  });
  pruneRingBuffer(t);
}

/** Clear the ring buffer, e.g. when the scope screen deactivates. */
function clearSensorRingBuffer(): void {
  sensorRingBuffer = [];
}

/**
 * Return buffered samples, optionally only those at/after `sinceMs` (epoch
 * ms). Samples older than the ~1.5s retention window are never returned.
 */
export function getSensorWindow(sinceMs?: number): SensorSample[] {
  pruneRingBuffer(Date.now());
  if (sinceMs === undefined) return sensorRingBuffer.slice();
  return sensorRingBuffer.filter((s) => s.t >= sinceMs);
}

// -----------------------------------------------------------------------------
// Circular statistics helpers (wrap-safe across 0/360)
// -----------------------------------------------------------------------------

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Normalize a degree delta into (-180, 180]. Local copy — sensors.ts stays
 * independent of lib/calibration.ts (same math as calibration's signedDeltaDeg). */
function signedDeltaDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Circular median of a set of headings (degrees). Rotates every sample into
 * the [-180, 180) frame relative to the circular mean (a stable reference
 * point near the cluster), takes the ordinary median of the rotated values,
 * then rotates back — this sidesteps the 0/360 wrap without needing a
 * "correct" branch cut chosen in advance.
 */
function circularMedianDeg(headings: number[]): number | null {
  if (headings.length === 0) return null;
  if (headings.length === 1) return normalizeDeg(headings[0]);

  // Reference point: circular mean via unit-vector averaging.
  let sumX = 0;
  let sumY = 0;
  for (const h of headings) {
    const r = degToRad(h);
    sumX += Math.cos(r);
    sumY += Math.sin(r);
  }
  // Degenerate case (samples symmetrically opposed, mean vector ~0): fall
  // back to the first sample as the reference — any reference still gives a
  // well-defined rotate/median/rotate-back result.
  const refRad = sumX === 0 && sumY === 0 ? degToRad(headings[0]) : Math.atan2(sumY, sumX);
  const refDeg = radToDeg(refRad);

  const rotated = headings
    .map((h) => signedDeltaDeg(h - refDeg))
    .sort((a, b) => a - b);

  const mid = Math.floor(rotated.length / 2);
  const medianRotated =
    rotated.length % 2 === 1 ? rotated[mid] : (rotated[mid - 1] + rotated[mid]) / 2;

  return normalizeDeg(refDeg + medianRotated);
}

/**
 * Circular spread of a set of headings (degrees), expressed as an angular
 * deviation in degrees: sqrt(2 * (1 - R)) in radians (Mardia's circular
 * standard deviation), where R is the mean resultant length (1 = perfectly
 * concentrated, 0 = uniformly spread). Behaves like an ordinary standard
 * deviation for small spreads and stays well-defined for large ones.
 */
function circularSpreadDeg(headings: number[]): number {
  if (headings.length <= 1) return 0;
  let sumX = 0;
  let sumY = 0;
  for (const h of headings) {
    const r = degToRad(h);
    sumX += Math.cos(r);
    sumY += Math.sin(r);
  }
  const n = headings.length;
  const R = Math.hypot(sumX, sumY) / n;
  const clampedR = Math.min(1, Math.max(0, R));
  return radToDeg(Math.sqrt(2 * (1 - clampedR)));
}

/** Ordinary (linear) median for pitch — no wraparound needed (±90°). */
function linearMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median absolute deviation (scaled ~like a std-dev) for pitch spread. */
function linearSpread(values: number[], median: number): number {
  if (values.length <= 1) return 0;
  const deviations = values.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mid = Math.floor(deviations.length / 2);
  const mad =
    deviations.length % 2 === 1 ? deviations[mid] : (deviations[mid - 1] + deviations[mid]) / 2;
  // 1.4826 scales MAD to be comparable to a standard deviation under
  // normality — keeps the spread thresholds in computeShotSolution intuitive.
  return mad * 1.4826;
}

/** Recompute a sample's raw pitch from its raw (unsmoothed) gravity vector. */
function pitchFromGravity(gravity: { x: number; y: number; z: number }): number {
  const pitchRad = Math.atan2(gravity.z, Math.hypot(gravity.x, gravity.y));
  return PITCH_SIGN * radToDeg(pitchRad);
}

// -----------------------------------------------------------------------------
// computeShotSolution
// -----------------------------------------------------------------------------

export interface ShotSolution {
  /** Circular median of RAW (uncalibrated) headings in the window, degrees. */
  headingDeg: number | null;
  /** Median of RAW per-sample pitch (unsmoothed gravity, PITCH_SIGN applied). */
  pitchDeg: number | null;
  /** Circular spread (angular deviation, degrees) of the heading samples. */
  headingSpreadDeg: number;
  /** Spread (scaled MAD, degrees) of the pitch samples. */
  pitchSpreadDeg: number;
  /** Total number of samples (heading + pitch) contributing to this solution. */
  sampleCount: number;
  steadiness: 'steady' | 'ok' | 'unstable';
}

const DEFAULT_SOLUTION_WINDOW_MS = 700;

/** steady: <1.5° heading & <0.5° pitch spread. unstable: >5° or >2°. else ok. */
function classifySteadiness(headingSpreadDeg: number, pitchSpreadDeg: number): ShotSolution['steadiness'] {
  if (headingSpreadDeg > 5 || pitchSpreadDeg > 2) return 'unstable';
  if (headingSpreadDeg < 1.5 && pitchSpreadDeg < 0.5) return 'steady';
  return 'ok';
}

/**
 * Derive a robust heading/pitch estimate from the last `windowMs` of buffered
 * sensor samples (default 700ms). Uses circular median for heading (wrap-safe)
 * and linear median for pitch, both computed from RAW per-sample data — NOT
 * the display-smoothed pitch EMA — so a shot taken mid-tilt isn't biased by
 * the smoother's ~0.6s lag. Callers apply the calibration offset themselves.
 */
export function computeShotSolution(windowMs: number = DEFAULT_SOLUTION_WINDOW_MS): ShotSolution {
  const now = Date.now();
  const since = now - windowMs;
  const samples = getSensorWindow(since);

  const headings = samples
    .map((s) => s.headingRawDeg)
    .filter((h): h is number => h !== null);
  const pitches = samples
    .map((s) => (s.gravity !== null ? pitchFromGravity(s.gravity) : s.pitchRawDeg))
    .filter((p): p is number => p !== null);

  const headingDeg = circularMedianDeg(headings);
  const pitchMedian = linearMedian(pitches);
  const headingSpreadDeg = circularSpreadDeg(headings);
  const pitchSpreadDeg = pitchMedian === null ? 0 : linearSpread(pitches, pitchMedian);

  return {
    headingDeg,
    pitchDeg: pitchMedian,
    headingSpreadDeg,
    pitchSpreadDeg,
    sampleCount: samples.length,
    steadiness: classifySteadiness(headingSpreadDeg, pitchSpreadDeg),
  };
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
      clearSensorRingBuffer();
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
        const normalizedHeading = normalizeDeg(rawHeadingValue);
        setState((s) => ({
          ...s,
          // Raw, unsmoothed — see header comment. iOS has already fused/filtered it.
          headingDeg: normalizedHeading,
          magHeadingDeg: normalizeDeg(h.magHeading),
          headingSource,
          // RAW value passed through unmodified — do not interpret (0-3 quantization
          // semantics on Expo are unverified; -1 = invalid per Apple docs).
          headingAccuracy: h.accuracy,
        }));
        pushSensorSample({
          headingRawDeg: normalizedHeading,
          headingSource,
          headingAccuracy: h.accuracy,
          gravity: null,
          pitchRawDeg: null,
        });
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
        // Ring buffer gets the RAW (unsmoothed) per-sample gravity vector, not
        // the display EMA — computeShotSolution derives its own raw pitch from
        // this so a shot isn't biased by the smoother's ~0.6s lag.
        pushSensorSample({
          headingRawDeg: null,
          headingSource: null,
          headingAccuracy: null,
          gravity: unit,
          pitchRawDeg: null,
        });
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
