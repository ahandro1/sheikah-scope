/**
 * Ray-cast a line of sight from an observer against real terrain.
 *
 * The observer stands at (lat, lon), looks along `headingDeg` (true north,
 * clockwise) with `pitchDeg` (0 = horizontal, + = up). We march a ray outward
 * along the ground great-circle track, computing the ray's altitude vs. the
 * terrain altitude at each step, and return the first terrain intersection.
 *
 * Design note: the observer's altitude is the *terrain* elevation at their
 * position plus `eyeHeightM`. Device GPS altitude is deliberately NOT used --
 * consumer GPS vertical error is ±10-30m, which would dominate the hit result.
 *
 * Pure Node-compatible (no Expo imports); terrain comes from an injected
 * ElevationService.
 */
import { ElevationService } from './elevation';
import { curvatureDropM, destinationPoint } from './geo';

export interface RaycastInput {
  lat: number;
  lon: number;
  headingDeg: number;
  pitchDeg: number;
  eyeHeightM?: number;
  maxDistanceM?: number;
  /**
   * Distance (meters) from the observer at which the march begins. Terrain
   * elevation data near houses/structures is often contaminated by radar
   * reflections off rooftops/canopy (±several meters); starting the scan
   * past that zone avoids the ray "catching" a false near-field DEM lump.
   * Default 40m. Pass a smaller value (e.g. testing) to scan closer in.
   */
  minDistanceM?: number;
}

export interface RaycastHit {
  lat: number;
  lon: number;
  elevationM: number;
  distanceM: number;
}

const DEG2RAD = Math.PI / 180;
const DEFAULT_MIN_DISTANCE_M = 40;
const NEAR_STEP_M = 30;
const FAR_STEP_M = 200;
/** Distance over which the step size ramps from NEAR to FAR. */
const STEP_RAMP_M = 10000;
/** Binary-search until the bracket is smaller than this. */
const REFINE_TOLERANCE_M = 5;
const MAX_REFINE_ITERS = 40;

/** Adaptive step size: ~30m near the observer, growing to ~200m by ~10km+. */
function stepAt(distanceM: number): number {
  const t = Math.min(distanceM / STEP_RAMP_M, 1);
  return NEAR_STEP_M + (FAR_STEP_M - NEAR_STEP_M) * t;
}

/**
 * Ray altitude (meters, absolute) at ground distance d, accounting for pitch
 * and the curvature/refraction drop of the terrain relative to the tangent.
 */
function rayAltitudeAt(h0: number, tanPitch: number, d: number): number {
  return h0 + d * tanPitch - curvatureDropM(d);
}

export async function raycast(
  input: RaycastInput,
  elevation: ElevationService,
): Promise<RaycastHit | null> {
  const eyeHeightM = input.eyeHeightM ?? 1.7;
  const maxDistanceM = input.maxDistanceM ?? 30000;
  const minDistanceM = input.minDistanceM ?? DEFAULT_MIN_DISTANCE_M;
  const tanPitch = Math.tan(input.pitchDeg * DEG2RAD);

  const originGround = await elevation.elevationAt(input.lat, input.lon);
  const h0 = originGround + eyeHeightM;

  // Terrain altitude at a given ground distance along the heading.
  const terrainAt = async (d: number): Promise<{ terrain: number; lat: number; lon: number }> => {
    const p = destinationPoint(input.lat, input.lon, input.headingDeg, d);
    const terrain = await elevation.elevationAt(p.lat, p.lon);
    return { terrain, lat: p.lat, lon: p.lon };
  };

  let prevD = minDistanceM;
  let prev = await terrainAt(prevD);
  let prevDiff = rayAltitudeAt(h0, tanPitch, prevD) - prev.terrain; // >0 = above ground

  // If we already start below terrain (aiming into a very near rise), treat
  // the first sample as the bracket start against distance 0.
  if (prevDiff < 0) {
    return refine(
      elevation,
      input,
      h0,
      tanPitch,
      0,
      h0 - originGround, // diff at d≈0 is just eye height above ground (>0)
      prevD,
      prevDiff,
    );
  }

  let d = prevD;
  while (d < maxDistanceM) {
    d = Math.min(d + stepAt(d), maxDistanceM);
    const cur = await terrainAt(d);
    const rayAlt = rayAltitudeAt(h0, tanPitch, d);
    const diff = rayAlt - cur.terrain;

    if (diff < 0) {
      // Crossed from above to below terrain between prevD and d -> refine.
      return refine(elevation, input, h0, tanPitch, prevD, prevDiff, d, diff);
    }

    prevD = d;
    prev = cur;
    prevDiff = diff;
  }

  return null; // No hit within maxDistanceM (e.g. aimed at open sky).
}

/**
 * Binary-search the intersection between a "ray above ground" sample at
 * (dLo, diffLo>0) and a "ray below ground" sample at (dHi, diffHi<0),
 * narrowing to < REFINE_TOLERANCE_M.
 */
async function refine(
  elevation: ElevationService,
  input: RaycastInput,
  h0: number,
  tanPitch: number,
  dLoStart: number,
  diffLoStart: number,
  dHiStart: number,
  diffHiStart: number,
): Promise<RaycastHit> {
  let dLo = dLoStart;
  let dHi = dHiStart;

  let mid = dHi;
  let midPoint = destinationPoint(input.lat, input.lon, input.headingDeg, mid);
  let midTerrain = await elevation.elevationAt(midPoint.lat, midPoint.lon);

  for (let i = 0; i < MAX_REFINE_ITERS && dHi - dLo > REFINE_TOLERANCE_M; i++) {
    mid = (dLo + dHi) / 2;
    midPoint = destinationPoint(input.lat, input.lon, input.headingDeg, mid);
    midTerrain = await elevation.elevationAt(midPoint.lat, midPoint.lon);
    const diff = rayAltitudeAt(h0, tanPitch, mid) - midTerrain;
    if (diff < 0) {
      dHi = mid;
    } else {
      dLo = mid;
    }
  }

  // Report the terrain surface point at the refined hit distance.
  const hitPoint = destinationPoint(input.lat, input.lon, input.headingDeg, dHi);
  const hitTerrain = await elevation.elevationAt(hitPoint.lat, hitPoint.lon);
  return {
    lat: hitPoint.lat,
    lon: hitPoint.lon,
    elevationM: hitTerrain,
    distanceM: dHi,
  };
}

// -----------------------------------------------------------------------------
// Confidence-scored raycast
//
// A single ray-cast reports one distance, but sensor noise means the TRUE aim
// direction is really a small cone around the reported heading/pitch. On flat
// terrain, a fraction of a degree of pitch error swings the hit distance from
// hundreds of meters to kilometers (the ray grazes the ground nearly
// parallel). This casts several rays around the nominal aim and reports how
// much the answer actually depends on that noise, so the UI can show an
// honest range instead of a single falsely-precise number.
// -----------------------------------------------------------------------------

export interface ConfidenceOptions {
  /** Half-width of the heading perturbation cone, degrees. Default 3. */
  headingSpreadDeg?: number;
  /** Half-width of the pitch perturbation cone, degrees. Default 0.4. */
  pitchSpreadDeg?: number;
  /**
   * true => 3 casts (nominal + pitch±) for a cheap live-preview estimate.
   * false (default) => 9 casts (nominal + heading±, pitch±, and the 4
   * diagonal corners) for the most informative answer, e.g. at shutter time.
   */
  cheap?: boolean;
}

export type RayConfidence = 'high' | 'medium' | 'low';

export interface ConfidentHit {
  /** The nominal (unperturbed) cast's hit — this is what gets recorded. */
  hit: RaycastHit;
  distanceLowM: number;
  distanceHighM: number;
  /** true when at least one perturbed cast found no terrain within maxDistanceM. */
  openEnded: boolean;
  confidence: RayConfidence;
}

const DEFAULT_HEADING_SPREAD_DEG = 3;
const DEFAULT_PITCH_SPREAD_DEG = 0.4;
/** spreadRatio = (high-low)/nominal thresholds. */
const HIGH_CONFIDENCE_SPREAD_RATIO = 0.25;
const MEDIUM_CONFIDENCE_SPREAD_RATIO = 1.0;

/**
 * Casts the nominal ray plus several perturbed rays around it, returning the
 * nominal hit alongside the distance range those perturbations produce.
 * Returns null only when the NOMINAL cast misses (aiming at open sky) — a
 * perturbed cast missing instead sets `openEnded` and forces low confidence.
 */
export async function raycastWithConfidence(
  input: RaycastInput,
  elevation: ElevationService,
  opts?: ConfidenceOptions,
): Promise<ConfidentHit | null> {
  const nominal = await raycast(input, elevation);
  if (nominal === null) return null;

  const headingSpreadDeg = Math.max(opts?.headingSpreadDeg ?? DEFAULT_HEADING_SPREAD_DEG, 0);
  const pitchSpreadDeg = Math.max(opts?.pitchSpreadDeg ?? DEFAULT_PITCH_SPREAD_DEG, 0);
  const cheap = opts?.cheap ?? false;

  const offsets: Array<{ dHeading: number; dPitch: number }> = cheap
    ? [
        { dHeading: 0, dPitch: -pitchSpreadDeg },
        { dHeading: 0, dPitch: pitchSpreadDeg },
      ]
    : [
        { dHeading: -headingSpreadDeg, dPitch: 0 },
        { dHeading: headingSpreadDeg, dPitch: 0 },
        { dHeading: 0, dPitch: -pitchSpreadDeg },
        { dHeading: 0, dPitch: pitchSpreadDeg },
        { dHeading: -headingSpreadDeg, dPitch: -pitchSpreadDeg },
        { dHeading: -headingSpreadDeg, dPitch: pitchSpreadDeg },
        { dHeading: headingSpreadDeg, dPitch: -pitchSpreadDeg },
        { dHeading: headingSpreadDeg, dPitch: pitchSpreadDeg },
      ];

  const results = await Promise.all(
    offsets.map(async (o) => {
      try {
        return await raycast(
          {
            ...input,
            headingDeg: input.headingDeg + o.dHeading,
            pitchDeg: input.pitchDeg + o.dPitch,
          },
          elevation,
        );
      } catch {
        return null; // isolate a failed perturbed cast as a miss, not a crash
      }
    }),
  );

  const maxDistanceM = input.maxDistanceM ?? 30000;
  let openEnded = false;
  let low = nominal.distanceM;
  let high = nominal.distanceM;

  for (const r of results) {
    if (r === null) {
      openEnded = true;
      high = Math.max(high, maxDistanceM);
      continue;
    }
    low = Math.min(low, r.distanceM);
    high = Math.max(high, r.distanceM);
  }

  const spreadRatio = nominal.distanceM > 0 ? (high - low) / nominal.distanceM : 0;
  let confidence: RayConfidence;
  if (openEnded) {
    confidence = 'low';
  } else if (spreadRatio < HIGH_CONFIDENCE_SPREAD_RATIO) {
    confidence = 'high';
  } else if (spreadRatio < MEDIUM_CONFIDENCE_SPREAD_RATIO) {
    confidence = 'medium';
  } else {
    confidence = 'low';
  }

  return { hit: nominal, distanceLowM: low, distanceHighM: high, openEnded, confidence };
}
