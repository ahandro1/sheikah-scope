import { fillTemplate, latLonToTileFrac, tileXYToLatLon } from '../src/lib/tiles';

describe('tiles', () => {
  test('Mont Blanc fixture: 45.8326, 6.8652 z12 -> 2126/1459', () => {
    const t = latLonToTileFrac(45.8326, 6.8652, 12);
    expect(t.xtile).toBe(2126);
    expect(t.ytile).toBe(1459);
  });

  test('fractional coords floor to integer tile', () => {
    const t = latLonToTileFrac(45.8326, 6.8652, 12);
    expect(Math.floor(t.x)).toBe(t.xtile);
    expect(Math.floor(t.y)).toBe(t.ytile);
    expect(t.x).toBeGreaterThan(2126);
    expect(t.x).toBeLessThan(2127);
  });

  test('tileXYToLatLon returns NW corner and inverts latLonToTileFrac', () => {
    const nw = tileXYToLatLon(2126, 1459, 12);
    // NW corner should map back to exactly this tile's origin (frac ~= integer)
    const t = latLonToTileFrac(nw.lat, nw.lon, 12);
    expect(t.x).toBeCloseTo(2126, 6);
    expect(t.y).toBeCloseTo(1459, 6);
  });

  test('zoom 0 whole world', () => {
    const nw = tileXYToLatLon(0, 0, 0);
    expect(nw.lon).toBeCloseTo(-180, 6);
    expect(nw.lat).toBeCloseTo(85.0511, 3); // web mercator top
  });

  test('fillTemplate replaces all tokens', () => {
    const url = fillTemplate(
      'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
      12,
      2126,
      1459,
    );
    expect(url).toBe(
      'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/2126/1459.png',
    );
  });

  test('fillTemplate handles repeated tokens', () => {
    expect(fillTemplate('{z}-{z}/{x}/{y}', 1, 2, 3)).toBe('1-1/2/3');
  });
});
