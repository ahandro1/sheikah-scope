// Small formatting helpers for the Scope HUD. Local to src/components (owned by this pass).

const CARDINALS = [
  'N', 'NNE', 'NE', 'ENE',
  'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW',
  'W', 'WNW', 'NW', 'NNW',
];

/** Convert a heading in degrees [0, 360) to a 16-point cardinal abbreviation. */
export function headingToCardinal(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const index = Math.round(normalized / 22.5) % 16;
  return CARDINALS[index];
}

/** Format a heading for the HUD, e.g. "247° WSW". */
export function formatHeading(deg: number | null): string {
  if (deg === null) return '—';
  const rounded = Math.round(deg);
  return `${rounded}° ${headingToCardinal(deg)}`;
}

/** Format pitch for the HUD, e.g. "+12°" or "-4°". */
export function formatPitch(deg: number | null): string {
  if (deg === null) return '—';
  const rounded = Math.round(deg);
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded}°`;
}

/** Format a distance in meters for the HUD readout. */
export function formatDistance(m: number | null | undefined): string {
  if (m === null || m === undefined) return '—';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}
