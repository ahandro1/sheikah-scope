/**
 * Web Mercator (EPSG:3857) slippy-map tile math for 256px tiles.
 * Pure Node-compatible (no Expo imports).
 */

/**
 * Convert lat/lon to fractional tile coordinates at a zoom level.
 * `x`/`y` are the continuous tile coordinates (e.g. 2126.51); `xtile`/`ytile`
 * are the floored integer tile indices that address a specific PNG tile.
 */
export function latLonToTileFrac(
  lat: number,
  lon: number,
  zoom: number,
): { x: number; y: number; xtile: number; ytile: number } {
  const n = Math.pow(2, zoom);
  const latRad = (lat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return {
    x,
    y,
    xtile: Math.floor(x),
    ytile: Math.floor(y),
  };
}

/**
 * Convert integer tile indices to the lat/lon of the tile's NORTH-WEST corner.
 * Inverse of `latLonToTileFrac` at the tile origin.
 */
export function tileXYToLatLon(
  xtile: number,
  ytile: number,
  zoom: number,
): { lat: number; lon: number } {
  const n = Math.pow(2, zoom);
  const lon = (xtile / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ytile) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

/**
 * Fill a URL template, replacing {z}, {x}, {y} tokens with tile coordinates.
 */
export function fillTemplate(
  template: string,
  z: number,
  x: number,
  y: number,
): string {
  return template
    .replace(/\{z\}/g, String(z))
    .replace(/\{x\}/g, String(x))
    .replace(/\{y\}/g, String(y));
}
