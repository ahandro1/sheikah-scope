import { encode as encodePng } from 'fast-png';

import {
  TerrariumElevationService,
  TileDisk,
  decodeTerrariumTile,
} from '../src/lib/elevation';
import { tileXYToLatLon } from '../src/lib/tiles';

const TILE = 256;

/** Encode one elevation value into Terrarium RGB bytes. */
function terrariumRGB(elev: number): [number, number, number] {
  const v = elev + 32768;
  const r = Math.floor(v / 256) & 0xff;
  const g = Math.floor(v) % 256;
  const b = Math.round((v - Math.floor(v)) * 256) % 256;
  return [r, g, b];
}

/** Build a Terrarium PNG (RGB) from a per-pixel elevation function. */
function makeTile(
  elevFn: (px: number, py: number) => number,
  channels: 3 | 4 = 3,
): Uint8Array {
  const data = new Uint8Array(TILE * TILE * channels);
  for (let py = 0; py < TILE; py++) {
    for (let px = 0; px < TILE; px++) {
      const [r, g, b] = terrariumRGB(elevFn(px, py));
      const base = (py * TILE + px) * channels;
      data[base] = r;
      data[base + 1] = g;
      data[base + 2] = b;
      if (channels === 4) data[base + 3] = 255;
    }
  }
  return encodePng({ width: TILE, height: TILE, data, channels, depth: 8 });
}

describe('decodeTerrariumTile', () => {
  test('decodes known constant elevation', () => {
    const bytes = makeTile(() => 1234);
    const tile = decodeTerrariumTile(bytes);
    expect(tile.width).toBe(TILE);
    expect(tile.elevations[0]).toBeCloseTo(1234, 2);
    expect(tile.elevations[TILE * TILE - 1]).toBeCloseTo(1234, 2);
  });

  test('decodes sea level (0m) and fractional elevations', () => {
    expect(decodeTerrariumTile(makeTile(() => 0)).elevations[0]).toBeCloseTo(0, 2);
    expect(decodeTerrariumTile(makeTile(() => 100.5)).elevations[0]).toBeCloseTo(
      100.5,
      1,
    );
  });

  test('handles RGBA tiles defensively', () => {
    const tile = decodeTerrariumTile(makeTile(() => 500, 4));
    expect(tile.elevations[0]).toBeCloseTo(500, 2);
  });

  test('rejects out-of-range garbage (throws)', () => {
    // 9999m is above the 9000m sanity clamp.
    expect(() => decodeTerrariumTile(makeTile(() => 9999))).toThrow(/out-of-range/);
    // -5000m is below -1000m.
    expect(() => decodeTerrariumTile(makeTile(() => -5000))).toThrow(/out-of-range/);
  });
});

describe('TerrariumElevationService bilinear sampling', () => {
  const zoom = 12;
  const tileX = 2126;
  const tileY = 1459;

  // A fetch that serves one synthetic tile (with a gradient) for the target
  // tile and a constant tile for any neighbor requested at edges.
  function makeFetch(
    elevFn: (px: number, py: number) => number,
    counter?: { n: number },
  ): typeof fetch {
    return (async (url: string) => {
      if (counter) counter.n++;
      const m = /terrarium\/(\d+)\/(\d+)\/(\d+)\.png/.exec(String(url));
      const tx = m ? Number(m[2]) : tileX;
      const ty = m ? Number(m[3]) : tileY;
      const bytes =
        tx === tileX && ty === tileY
          ? makeTile(elevFn)
          : makeTile(() => 0); // neighbor tiles: flat 0
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => bytes.buffer.slice(0),
      } as Response;
    }) as unknown as typeof fetch;
  }

  test('samples an interior pixel exactly (constant tile)', async () => {
    const svc = new TerrariumElevationService({
      zoom,
      fetchImpl: makeFetch(() => 777),
    });
    // A lat/lon comfortably inside the target tile.
    const nw = tileXYToLatLon(tileX, tileY, zoom);
    const seNext = tileXYToLatLon(tileX + 1, tileY + 1, zoom);
    const lat = (nw.lat + seNext.lat) / 2;
    const lon = (nw.lon + seNext.lon) / 2;
    const e = await svc.elevationAt(lat, lon);
    expect(e).toBeCloseTo(777, 1);
  });

  test('bilinear interpolates midpoint between two pixel values', async () => {
    // West half elevation 0, east half elevation 1000 -> a hard step at px=128.
    // Sampling at a fractional x near the boundary should interpolate.
    const svc = new TerrariumElevationService({
      zoom,
      fetchImpl: makeFetch((px) => (px < 128 ? 0 : 1000)),
    });
    // Constant-gradient check: use a smooth ramp instead for a clean midpoint.
    const rampSvc = new TerrariumElevationService({
      zoom,
      fetchImpl: makeFetch((px) => px * 10), // 10m per pixel in x
    });
    const nw = tileXYToLatLon(tileX, tileY, zoom);
    const next = tileXYToLatLon(tileX + 1, tileY + 1, zoom);
    // Pick a lat near the vertical middle of the tile.
    const lat = (nw.lat + next.lat) / 2;
    const lonSpan = next.lon - nw.lon;
    // A tile-fraction of `frac` along x corresponds to global pixel `frac*256`,
    // whose sample maps to pixel-center index `frac*256 - 0.5`.
    const lonAtFracPx = (px: number) => nw.lon + (lonSpan * px) / TILE;

    // Sample exactly halfway between pixel-center 64 (global px 64.5) and
    // pixel-center 65 (global px 65.5): global px 65.0 -> tile frac 65/256.
    const eMid = await rampSvc.elevationAt(lat, lonAtFracPx(65));
    // Linear ramp value at pixel 64 is 640, at 65 is 650 -> midpoint 645.
    expect(eMid).toBeCloseTo(645, 0);

    // And sampling right at a pixel center returns that pixel's exact value.
    const eCenter = await rampSvc.elevationAt(lat, lonAtFracPx(64.5));
    expect(eCenter).toBeCloseTo(640, 0);
    expect(svc).toBeDefined();
  });

  test('cross-tile edge fetches neighbor rather than clamping', async () => {
    const counter = { n: 0 };
    const svc = new TerrariumElevationService({
      zoom,
      fetchImpl: makeFetch(() => 500, counter),
    });
    // Sample extremely close to the eastern edge of the tile so the +1 pixel
    // lands in the neighbor tile.
    const nw = tileXYToLatLon(tileX, tileY, zoom);
    const next = tileXYToLatLon(tileX + 1, tileY + 1, zoom);
    const lat = (nw.lat + next.lat) / 2;
    const lonNearEastEdge = nw.lon + (next.lon - nw.lon) * (255.9 / TILE);
    await svc.elevationAt(lat, lonNearEastEdge);
    // Should have loaded the target tile plus at least the eastern neighbor.
    expect(counter.n).toBeGreaterThanOrEqual(2);
  });
});

describe('TerrariumElevationService disk/network/LRU', () => {
  const zoom = 12;
  const tileX = 2126;
  const tileY = 1459;

  function centerLatLon() {
    const nw = tileXYToLatLon(tileX, tileY, zoom);
    const next = tileXYToLatLon(tileX + 1, tileY + 1, zoom);
    return { lat: (nw.lat + next.lat) / 2, lon: (nw.lon + next.lon) / 2 };
  }

  test('reads disk before network', async () => {
    let netCalls = 0;
    const diskBytes = makeTile(() => 4242);
    const disk: TileDisk = {
      read: async () => diskBytes,
    };
    const fetchImpl = (async () => {
      netCalls++;
      return { ok: true, status: 200, arrayBuffer: async () => makeTile(() => 0).buffer } as Response;
    }) as unknown as typeof fetch;

    const svc = new TerrariumElevationService({ zoom, disk, fetchImpl });
    const { lat, lon } = centerLatLon();
    const e = await svc.elevationAt(lat, lon);
    expect(e).toBeCloseTo(4242, 1);
    expect(netCalls).toBe(0); // never hit network
  });

  test('falls through to network when disk returns null', async () => {
    let netCalls = 0;
    const disk: TileDisk = { read: async () => null };
    const fetchImpl = (async () => {
      netCalls++;
      const bytes = makeTile(() => 300);
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(0) } as Response;
    }) as unknown as typeof fetch;

    const svc = new TerrariumElevationService({ zoom, disk, fetchImpl });
    const { lat, lon } = centerLatLon();
    const e = await svc.elevationAt(lat, lon);
    expect(e).toBeCloseTo(300, 1);
    expect(netCalls).toBeGreaterThan(0);
  });

  test('LRU caches decoded tiles (no re-fetch on second sample)', async () => {
    let netCalls = 0;
    const fetchImpl = (async () => {
      netCalls++;
      const bytes = makeTile(() => 100);
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(0) } as Response;
    }) as unknown as typeof fetch;

    const svc = new TerrariumElevationService({ zoom, fetchImpl });
    const { lat, lon } = centerLatLon();
    await svc.elevationAt(lat, lon);
    const firstCalls = netCalls;
    await svc.elevationAt(lat, lon);
    expect(netCalls).toBe(firstCalls); // served from cache
  });

  test('LRU evicts beyond maxTiles', async () => {
    const fetched = new Set<string>();
    let netCalls = 0;
    const fetchImpl = (async (url: string) => {
      netCalls++;
      const m = /terrarium\/\d+\/(\d+)\/(\d+)\.png/.exec(String(url))!;
      fetched.add(`${m[1]}/${m[2]}`);
      const bytes = makeTile(() => 100);
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(0) } as Response;
    }) as unknown as typeof fetch;

    const svc = new TerrariumElevationService({ zoom, maxTiles: 2, fetchImpl });

    // Sample the centers of 3 distinct tiles, then revisit the first.
    const sampleTile = async (tx: number, ty: number) => {
      const nw = tileXYToLatLon(tx, ty, zoom);
      const next = tileXYToLatLon(tx + 1, ty + 1, zoom);
      await svc.elevationAt((nw.lat + next.lat) / 2, (nw.lon + next.lon) / 2);
    };
    await sampleTile(2126, 1459);
    await sampleTile(2200, 1500);
    await sampleTile(2300, 1600);
    const callsAfter3 = netCalls;
    // First tile (2126) should have been evicted -> re-fetches on revisit.
    await sampleTile(2126, 1459);
    expect(netCalls).toBeGreaterThan(callsAfter3);
  });
});
