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
}

export interface RaycastHit {
  lat: number;
  lon: number;
  elevationM: number;
  distanceM: number;
}

const DEG2RAD = Math.PI / 180;
const START_DISTANCE_M = 30;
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
  const tanPitch = Math.tan(input.pitchDeg * DEG2RAD);

  const originGround = await elevation.elevationAt(input.lat, input.lon);
  const h0 = originGround + eyeHeightM;

  // Terrain altitude at a given ground distance along the heading.
  const terrainAt = async (d: number): Promise<{ terrain: number; lat: number; lon: number }> => {
    const p = destinationPoint(input.lat, input.lon, input.headingDeg, d);
    const terrain = await elevation.elevationAt(p.lat, p.lon);
    return { terrain, lat: p.lat, lon: p.lon };
  };

  let prevD = START_DISTANCE_M;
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
