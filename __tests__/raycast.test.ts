import { ElevationService } from '../src/lib/elevation';
import { haversineDistanceM } from '../src/lib/geo';
import { raycast } from '../src/lib/raycast';

/** Function-backed fake ElevationService (no network). */
function fakeElevation(fn: (lat: number, lon: number) => number): ElevationService {
  return { elevationAt: async (lat, lon) => fn(lat, lon) };
}

describe('raycast', () => {
  test('flat plane, eye 1.7m, pitch -1deg -> hit near 97m', async () => {
    const flat = fakeElevation(() => 0);
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -1 },
      flat,
    );
    expect(hit).not.toBeNull();
    // 1.7 / tan(1deg) ~= 97.4m; curvature drop pulls the ground away slightly,
    // extending the hit a little. Allow a tolerance band.
    expect(hit!.distanceM).toBeGreaterThan(90);
    expect(hit!.distanceM).toBeLessThan(120);
    expect(hit!.elevationM).toBeCloseTo(0, 1);
    // Reported point should be that distance north of origin.
    const d = haversineDistanceM(45, 6, hit!.lat, hit!.lon);
    expect(d).toBeCloseTo(hit!.distanceM, 0);
  });

  test('aim at open sky (+45deg over flat plane) -> null', async () => {
    const flat = fakeElevation(() => 0);
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 90, pitchDeg: 45 },
      flat,
    );
    expect(hit).toBeNull();
  });

  test('horizontal aim (0deg) over flat plane hits at the refraction-adjusted horizon', async () => {
    const flat = fakeElevation(() => 0);
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: 0, maxDistanceM: 30000 },
      flat,
    );
    // Eye at 1.7m, ray horizontal. Ground "drops" via curvatureDropM(d) = d^2/(2*R_eff).
    // The ray meets the ground where drop == eye height: d = sqrt(1.7 * 2 * R_eff)
    // with R_eff = (7/6)*6371008.8 -> ~5030m. This is the geometric horizon.
    expect(hit).not.toBeNull();
    const rEff = (7 / 6) * 6371008.8;
    const expected = Math.sqrt(1.7 * 2 * rEff);
    expect(hit!.distanceM).toBeCloseTo(expected, -1); // within ~tens of m
  });

  test('wall scenario: plane rises to 500m beyond 5km, pitch ~5.2deg hits the face', async () => {
    // Terrain: 0m until 5km north, then a 500m wall.
    const wall = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 5000 ? 500 : 0;
    });
    // tan(5.2deg)*5000 ~= 455m ray altitude at 5km, climbing; it will cross the
    // 500m wall face a little beyond 5km.
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: 5.2, maxDistanceM: 30000 },
      wall,
    );
    expect(hit).not.toBeNull();
    expect(hit!.distanceM).toBeGreaterThanOrEqual(5000);
    expect(hit!.distanceM).toBeLessThan(6500);
    expect(hit!.elevationM).toBeCloseTo(500, 1);
  });

  test('wall too high for shallow pitch -> ray passes over? (steep enough hits)', async () => {
    // Same wall, but a very shallow pitch that never reaches 500m within range.
    const wall = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 5000 ? 500 : 0;
    });
    // pitch 0.1deg: at 30km ray altitude ~= 1.7 + 30000*tan(0.1) - drop ~= 50m,
    // below the 500m wall top, but the wall starts at 5km where the ground jumps
    // to 500 while ray is only ~10m -> it DOES hit the near face.
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: 0.1, maxDistanceM: 30000 },
      wall,
    );
    expect(hit).not.toBeNull();
    expect(hit!.distanceM).toBeGreaterThanOrEqual(5000);
    expect(hit!.distanceM).toBeLessThan(5250);
  });

  test('downhill observer on a 1000m platform edge aiming -10deg hits valley floor', async () => {
    // Observer stands at the very edge of a 1000m platform: their own position
    // reads 1000m, but the terrain immediately ahead is the 0m valley floor.
    const terrain = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d < 1 ? 1000 : 0; // origin on platform, everything ahead = valley
    });
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 180, pitchDeg: -10, maxDistanceM: 30000 },
      terrain,
    );
    expect(hit).not.toBeNull();
    // Ray starts at ~1001.7m, descending at tan(10deg) ~= 0.176 m/m over the 0m
    // floor -> meets it near 1001.7 / tan(10deg) ~= 5680m (curvature adds a bit).
    expect(hit!.elevationM).toBeCloseTo(0, 1);
    const expected = 1001.7 / Math.tan((10 * Math.PI) / 180);
    expect(hit!.distanceM).toBeGreaterThan(expected * 0.85);
    expect(hit!.distanceM).toBeLessThan(expected * 1.15);
  });

  test('near rise directly ahead is caught (start-below-terrain bracket)', async () => {
    // Ground jumps to 100m almost immediately (within the first march step).
    const terrain = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 20 ? 100 : 0;
    });
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: 0 },
      terrain,
    );
    expect(hit).not.toBeNull();
    expect(hit!.elevationM).toBeCloseTo(100, 1);
    expect(hit!.distanceM).toBeLessThan(60);
  });
});
