import {
  EARTH_RADIUS_M,
  curvatureDropM,
  destinationPoint,
  haversineDistanceM,
  initialBearingDeg,
} from '../src/lib/geo';

describe('geo', () => {
  test('destinationPoint round-trips with haversineDistanceM', () => {
    const lat = 45.8326;
    const lon = 6.8652;
    const bearing = 73.2;
    const dist = 12345;
    const dest = destinationPoint(lat, lon, bearing, dist);
    const back = haversineDistanceM(lat, lon, dest.lat, dest.lon);
    expect(back).toBeCloseTo(dist, 1); // within ~0.05m
  });

  test('destinationPoint due north moves latitude by expected amount', () => {
    // 1 degree of latitude ~= EARTH_RADIUS_M * (pi/180)
    const oneDegM = EARTH_RADIUS_M * (Math.PI / 180);
    const dest = destinationPoint(0, 0, 0, oneDegM);
    expect(dest.lat).toBeCloseTo(1, 5);
    expect(dest.lon).toBeCloseTo(0, 6);
  });

  test('destinationPoint due east from equator', () => {
    const dest = destinationPoint(0, 0, 90, 111195); // ~1 deg at equator
    expect(dest.lat).toBeCloseTo(0, 6);
    expect(dest.lon).toBeGreaterThan(0.99);
    expect(dest.lon).toBeLessThan(1.01);
  });

  test('initialBearingDeg cardinal directions and round-trip with destinationPoint', () => {
    expect(initialBearingDeg(0, 0, 1, 0)).toBeCloseTo(0, 5); // due north
    expect(initialBearingDeg(0, 0, 0, 1)).toBeCloseTo(90, 5); // due east
    expect(initialBearingDeg(0, 0, -1, 0)).toBeCloseTo(180, 5); // due south
    expect(initialBearingDeg(0, 0, 0, -1)).toBeCloseTo(270, 5); // due west
    // Round-trip: walking along a bearing, the bearing back to the destination
    // from the start must match the bearing walked.
    const dest = destinationPoint(45.8326, 6.8652, 123.4, 8000);
    expect(initialBearingDeg(45.8326, 6.8652, dest.lat, dest.lon)).toBeCloseTo(123.4, 3);
  });

  test('haversine known fixture: London to Paris ~343 km', () => {
    const d = haversineDistanceM(51.5074, -0.1278, 48.8566, 2.3522);
    expect(d).toBeGreaterThan(340000);
    expect(d).toBeLessThan(345000);
  });

  test('curvatureDropM(5000) ~= 1.68m with refraction', () => {
    const drop = curvatureDropM(5000);
    expect(drop).toBeCloseTo(1.68, 2);
  });

  test('curvatureDropM scales with d^2', () => {
    expect(curvatureDropM(10000) / curvatureDropM(5000)).toBeCloseTo(4, 5);
  });

  test('curvatureDropM(0) is 0', () => {
    expect(curvatureDropM(0)).toBe(0);
  });
});
