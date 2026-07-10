/**
 * Spherical-Earth geodesy helpers. Pure Node-compatible (no Expo imports).
 *
 * We use a spherical model (not WGS84 ellipsoid). For a scope aimed at terrain
 * over tens of km the spherical error (<0.3%) is far below the elevation-tile
 * and heading-sensor error budget, and it keeps the raycast march cheap.
 */

/** Mean Earth radius (meters), IUGG value. Matches the raycast contract. */
export const EARTH_RADIUS_M = 6371008.8;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Given a start point, an initial bearing (degrees, clockwise from true north)
 * and a distance (meters), return the destination point on a sphere.
 * Great-circle "direct" formula.
 */
export function destinationPoint(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceM: number,
): { lat: number; lon: number } {
  const angular = distanceM / EARTH_RADIUS_M; // angular distance in radians
  const bearing = bearingDeg * DEG2RAD;
  const lat1 = lat * DEG2RAD;
  const lon1 = lon * DEG2RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(angular);
  const cosAng = Math.cos(angular);

  const sinLat2 = sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(bearing);
  const lat2 = Math.asin(sinLat2);
  const y = Math.sin(bearing) * sinAng * cosLat1;
  const x = cosAng - sinLat1 * sinLat2;
  const lon2 = lon1 + Math.atan2(y, x);

  return {
    lat: lat2 * RAD2DEG,
    // Normalize longitude to [-180, 180].
    lon: (((lon2 * RAD2DEG + 540) % 360) - 180),
  };
}

/**
 * Initial great-circle bearing from point 1 toward point 2, in degrees
 * clockwise from true north, normalized to [0, 360). Used by compass
 * calibration: the bearing a perfect compass SHOULD read when aiming from the
 * user's position at a known landmark.
 */
export function initialBearingDeg(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const phi1 = lat1 * DEG2RAD;
  const phi2 = lat2 * DEG2RAD;
  const dLambda = (lon2 - lon1) * DEG2RAD;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const bearing = Math.atan2(y, x) * RAD2DEG;
  return ((bearing % 360) + 360) % 360;
}

/**
 * Great-circle distance between two points (meters) via the haversine formula.
 */
export function haversineDistanceM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const phi1 = lat1 * DEG2RAD;
  const phi2 = lat2 * DEG2RAD;
  const dPhi = (lat2 - lat1) * DEG2RAD;
  const dLambda = (lon2 - lon1) * DEG2RAD;

  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * How far the curved Earth surface drops below a straight horizontal line of
 * sight over a given ground distance (meters), including the standard
 * atmospheric-refraction correction.
 *
 * The refraction correction inflates the effective radius by 7/6, which bends
 * the ray of light down toward the surface and reduces the apparent drop.
 *   drop = d^2 / (2 * R_eff),  R_eff = (7/6) * EARTH_RADIUS_M
 */
export function curvatureDropM(distanceM: number): number {
  const rEff = (7 / 6) * EARTH_RADIUS_M;
  return (distanceM * distanceM) / (2 * rEff);
}
