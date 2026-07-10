/**
 * Integration spot-check against REAL Terrarium tiles (hits the network).
 * NOT part of the jest suite.
 *
 * Run with:  npx tsx scripts/dem-spotcheck.ts
 *        or  npx ts-node scripts/dem-spotcheck.ts
 *
 * Prints the sampled elevation for a few known points and a rough single-tile
 * decode benchmark. Exits nonzero if any value is wildly off expectation.
 */
import { performance } from 'node:perf_hooks';

import { decodeTerrariumTile, TerrariumElevationService } from '../src/lib/elevation';
import { fillTemplate, latLonToTileFrac } from '../src/lib/tiles';

interface Check {
  name: string;
  lat: number;
  lon: number;
  minM: number;
  maxM: number;
}

const CHECKS: Check[] = [
  // Mt. Whitney summit. USGS ~4421m; Terrarium at z12 samples slightly below the
  // exact summit pixel, so allow a generous band.
  { name: 'Mt. Whitney', lat: 36.5785, lon: -118.2923, minM: 4350, maxM: 4450 },
  // Everglades, South Florida: flat land essentially at sea level (~0-3m).
  // (A deep-ocean point would hit real bathymetry below the -1000m sanity
  //  clamp; the "sea-level" check here is a near-0m land point on purpose.)
  { name: 'Everglades (~sea level)', lat: 25.86, lon: -80.9, minM: -5, maxM: 15 },
];

async function benchmarkDecode(): Promise<void> {
  const template =
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  const { xtile, ytile } = latLonToTileFrac(36.5785, -118.2923, 12);
  const url = fillTemplate(template, 12, xtile, ytile);
  const res = await fetch(url);
  const bytes = new Uint8Array(await res.arrayBuffer());
  console.log(`Fetched ${url} (${bytes.length} bytes)`);

  // Warm up, then time decode of the raw bytes.
  decodeTerrariumTile(bytes);
  const iters = 20;
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) decodeTerrariumTile(bytes);
  const t1 = performance.now();
  console.log(
    `Decode benchmark: ${((t1 - t0) / iters).toFixed(2)} ms/tile (avg of ${iters})`,
  );
}

async function main(): Promise<void> {
  const svc = new TerrariumElevationService({ zoom: 12 });
  let failed = false;

  for (const c of CHECKS) {
    const elev = await svc.elevationAt(c.lat, c.lon);
    const ok = elev >= c.minM && elev <= c.maxM;
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(20)} = ${elev.toFixed(1)} m ` +
        `(expected ${c.minM}..${c.maxM})`,
    );
    if (!ok) failed = true;
  }

  await benchmarkDecode();

  if (failed) {
    console.error('\nSpot-check FAILED: an elevation was outside its expected band.');
    process.exit(1);
  }
  console.log('\nSpot-check passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
