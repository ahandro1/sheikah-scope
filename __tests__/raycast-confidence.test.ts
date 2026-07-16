import { ElevationService } from '../src/lib/elevation';
import { haversineDistanceM } from '../src/lib/geo';
import { raycast, raycastWithConfidence } from '../src/lib/raycast';

/** Function-backed fake ElevationService (no network). */
function fakeElevation(fn: (lat: number, lon: number) => number): ElevationService {
  return { elevationAt: async (lat, lon) => fn(lat, lon) };
}

describe('raycastWithConfidence', () => {
  test('flat plane, near-grazing pitch (-0.5deg) -> wide spread, low/medium confidence', async () => {
    const flat = fakeElevation(() => 0);
    const result = await raycastWithConfidence(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -0.5 },
      flat,
    );
    expect(result).not.toBeNull();
    const spreadRatio = (result!.distanceHighM - result!.distanceLowM) / result!.hit.distanceM;
    expect(spreadRatio).toBeGreaterThan(0.5);
    expect(['low', 'medium']).toContain(result!.confidence);
  });

  test('steep vertical wall -> tight spread, high confidence', async () => {
    // Terrain: flat 0m until a sudden 500m wall at 5km (near-vertical face).
    const wall = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 5000 ? 500 : 0;
    });
    const result = await raycastWithConfidence(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: 5.2, maxDistanceM: 30000 },
      wall,
    );
    expect(result).not.toBeNull();
    expect(result!.hit.distanceM).toBeGreaterThanOrEqual(5000);
    // The wall is a hard discontinuity, so every perturbed cast (heading and
    // pitch) still crosses right at the same ~5000m boundary regardless of
    // small aim changes -> the spread should be tiny.
    expect(result!.distanceHighM - result!.distanceLowM).toBeLessThan(50);
    expect(result!.confidence).toBe('high');
    expect(result!.openEnded).toBe(false);
  });

  test('flat plane, shallow downward pitch -> a perturbed upward cast misses entirely (open-ended, low confidence)', async () => {
    const flat = fakeElevation(() => 0);
    // Nominal -0.1deg hits close by (~974m). Perturbing pitch by the default
    // +0.4deg spread gives +0.3deg, which (via curvature) doesn't cross flat
    // ground until ~52km -- well past the 30km default max range -> miss.
    const nominal = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -0.1, maxDistanceM: 30000 },
      flat,
    );
    expect(nominal).not.toBeNull();

    const result = await raycastWithConfidence(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -0.1, maxDistanceM: 30000 },
      flat,
    );
    expect(result).not.toBeNull();
    expect(result!.openEnded).toBe(true);
    expect(result!.confidence).toBe('low');
  });

  test('minDistanceM: default (40m) skips a near-field DEM lump and hits the real target at ~97m', async () => {
    // A lump (radar-contaminated ground reading) occupies d in [3, 33) at 5m
    // elevation; normal 0m ground everywhere else, matching the baseline
    // "hit near 97m" scenario beyond it.
    const lumpy = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 3 && d < 33 ? 5 : 0;
    });
    const hit = await raycast({ lat: 45, lon: 6, headingDeg: 0, pitchDeg: -1 }, lumpy);
    expect(hit).not.toBeNull();
    // Default minDistanceM=40 starts scanning past the lump entirely.
    expect(hit!.distanceM).toBeGreaterThan(90);
    expect(hit!.distanceM).toBeLessThan(120);
    expect(hit!.elevationM).toBeCloseTo(0, 1);
  });

  test('minDistanceM: explicit small value (5m) catches the near-field lump instead', async () => {
    const lumpy = fakeElevation((lat, lon) => {
      const d = haversineDistanceM(45, 6, lat, lon);
      return d >= 3 && d < 33 ? 5 : 0;
    });
    const hit = await raycast(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -1, minDistanceM: 5 },
      lumpy,
    );
    expect(hit).not.toBeNull();
    expect(hit!.distanceM).toBeLessThan(10);
    expect(hit!.elevationM).toBeCloseTo(5, 1);
  });

  test('cheap mode (3 casts) still detects a wide grazing spread', async () => {
    const flat = fakeElevation(() => 0);
    const result = await raycastWithConfidence(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -0.5 },
      flat,
      { cheap: true },
    );
    expect(result).not.toBeNull();
    const spreadRatio = (result!.distanceHighM - result!.distanceLowM) / result!.hit.distanceM;
    expect(spreadRatio).toBeGreaterThan(0.5);
  });

  test('isolates a throwing elevation service as a miss rather than crashing', async () => {
    let calls = 0;
    const flaky: ElevationService = {
      elevationAt: async (lat, lon) => {
        calls++;
        // Fail on perturbed calls after the first few (nominal cast succeeds).
        if (calls > 20) throw new Error('simulated tile fetch failure');
        return 0;
      },
    };
    const result = await raycastWithConfidence(
      { lat: 45, lon: 6, headingDeg: 0, pitchDeg: -1 },
      flaky,
    );
    // Should not throw; nominal hit still present.
    expect(result).not.toBeNull();
  });
});
