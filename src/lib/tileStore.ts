/**
 * Offline region download + management for the waypoint app.
 *
 * ── Native cache layout (the critical contract) ─────────────────────────────
 * react-native-maps' iOS cached tile overlay reads/writes cached basemap tiles
 * at EXACTLY this on-disk layout (see node_modules/react-native-maps/ios/AirMaps/
 * AIRMapUrlTileCachedOverlay.m):
 *
 *   getTileImage: (lines ~101-102)
 *     tileCacheFileDirectory = "{z}/{x}/"  relative to tileCachePath
 *     tileCacheFilePath      = "{y}"       relative to that directory
 *   readTileImage: (line ~132) hits the cache via [NSFileManager fileExistsAtPath:]
 *
 * So a tile (z, x, y) lives at:  <tileCachePath>/{z}/{x}/{y}   with NO extension.
 * tileCachePath itself is the file:// URI returned by basemaps.tileCacheDir(id).
 * When offlineMode is on, a MISS just returns nil (blank) — so to make the
 * native cache serve a downloaded tile as if it had cached it itself, we write
 * downloaded bytes to that exact extensionless path.
 *
 * IMPORTANT for USGS (template order {z}/{y}/{x}): the native cache addresses
 * files by (z, x, y) regardless of the URL's path order. We therefore fetch
 * from fillTemplate(urlTemplate, z, x, y) (which substitutes tokens by name, so
 * it honors the {z}/{y}/{x} URL order) but write to disk at {z}/{x}/{y}.
 *
 * ── Elevation (Terrarium) layout ────────────────────────────────────────────
 * Terrarium tiles are read by our JS elevation service (src/lib/elevation.ts,
 * TileDisk.read(z, x, y)), NOT the native cache, so they keep their own layout
 * and the .png extension:  Paths.document/terrain/{z}/{x}/{y}.png
 */
import { Directory, File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useState } from 'react';

import type { BasemapProvider } from './basemaps';
import { tileCacheDir } from './basemaps';
import { fillTemplate, latLonToTileFrac } from './tiles';

export interface BBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export interface OfflineRegion {
  id: string;
  name: string;
  bbox: BBox;
  minZ: number;
  maxZ: number;
  providerId: string; // basemap provider the tiles came from
  tileCount: number;
  sizeBytes: number;
  elevationTileCount: number;
  createdAt: number;
  state: 'complete' | 'partial';
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

/** Zoom level Terrarium elevation tiles are downloaded at (matches elevation.ts default). */
export const ELEVATION_ZOOM = 12;

const TERRARIUM_URL_TEMPLATE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

/** Rough per-tile size estimates used for pre-download sizing / disk guards. */
const BYTES_PER_BASEMAP_TILE = 40 * 1024; // ~40 KB
const BYTES_PER_ELEVATION_TILE = 90 * 1024; // ~90 KB

const DOWNLOAD_CONCURRENCY = 5;

const MANIFEST_NAME = 'regions.json';

// ── Slippy-tile enumeration ────────────────────────────────────────────────

/**
 * Every integer tile (x, y) at zoom `z` that intersects the bbox.
 * Clamps to the valid tile index range [0, 2^z - 1].
 */
export function tilesInBBox(bbox: BBox, z: number): TileCoord[] {
  const n = Math.pow(2, z);
  // NW corner (minLon, maxLat) → smallest x, smallest y.
  // SE corner (maxLon, minLat) → largest x, largest y.
  const nw = latLonToTileFrac(bbox.maxLat, bbox.minLon, z);
  const se = latLonToTileFrac(bbox.minLat, bbox.maxLon, z);

  const xMin = clampTile(Math.min(nw.xtile, se.xtile), n);
  const xMax = clampTile(Math.max(nw.xtile, se.xtile), n);
  const yMin = clampTile(Math.min(nw.ytile, se.ytile), n);
  const yMax = clampTile(Math.max(nw.ytile, se.ytile), n);

  const out: TileCoord[] = [];
  for (let x = xMin; x <= xMax; x++) {
    for (let y = yMin; y <= yMax; y++) {
      out.push({ z, x, y });
    }
  }
  return out;
}

function clampTile(v: number, n: number): number {
  if (v < 0) return 0;
  if (v > n - 1) return n - 1;
  return v;
}

/** All basemap tiles across the inclusive zoom range [minZ, maxZ]. */
export function basemapTilesForRegion(
  bbox: BBox,
  minZ: number,
  maxZ: number,
): TileCoord[] {
  const out: TileCoord[] = [];
  for (let z = minZ; z <= maxZ; z++) {
    out.push(...tilesInBBox(bbox, z));
  }
  return out;
}

/**
 * Tile-count + rough byte estimate for a region, including the fixed set of
 * elevation tiles at ELEVATION_ZOOM.
 */
export function estimateRegion(
  bbox: BBox,
  minZ: number,
  maxZ: number,
): { tileCount: number; estBytes: number } {
  let tileCount = 0;
  for (let z = minZ; z <= maxZ; z++) {
    tileCount += tilesInBBox(bbox, z).length;
  }
  const elevationTileCount = tilesInBBox(bbox, ELEVATION_ZOOM).length;
  const estBytes =
    tileCount * BYTES_PER_BASEMAP_TILE +
    elevationTileCount * BYTES_PER_ELEVATION_TILE;
  return { tileCount, estBytes };
}

// ── Path helpers ───────────────────────────────────────────────────────────

/** Directory (file:// URI) holding a provider's native-format basemap cache. */
function basemapCacheDirUri(providerId: string): string {
  // tileCacheDir already returns Paths.document.uri + 'tiles/' + providerId
  return tileCacheDir(providerId);
}

/** The extensionless leaf file for a basemap tile in the native cache layout. */
function basemapTileFile(providerId: string, t: TileCoord): File {
  return new File(basemapCacheDirUri(providerId), String(t.z), String(t.x), String(t.y));
}

/** Terrarium elevation tile file: Paths.document/terrain/{z}/{x}/{y}.png */
function elevationTileFile(t: TileCoord): File {
  return new File(Paths.document, 'terrain', String(t.z), String(t.x), `${t.y}.png`);
}

// ── Download ───────────────────────────────────────────────────────────────

export interface DownloadRegionOptions {
  name: string;
  bbox: BBox;
  minZ: number;
  maxZ: number;
  provider: BasemapProvider;
  onProgress: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Download basemap tiles into the native cache layout under tileCacheDir(provider.id)
 * AND Terrarium elevation tiles into Paths.document/terrain. Concurrency ~5, skips
 * files that already exist, tolerates individual tile failures (region marked
 * 'partial' if any tile failed). Rejects with an AbortError if `signal` aborts.
 */
export async function downloadRegion(
  opts: DownloadRegionOptions,
): Promise<OfflineRegion> {
  const { bbox, minZ, maxZ, provider, onProgress, signal } = opts;

  const basemapTiles = basemapTilesForRegion(bbox, minZ, maxZ);
  const elevationTiles = tilesInBBox(bbox, ELEVATION_ZOOM);

  const total = basemapTiles.length + elevationTiles.length;
  let done = 0;
  let failures = 0;

  // Build a flat work list of independent download units.
  type Job = { url: string; file: File; kind: 'basemap' | 'elevation' };
  const jobs: Job[] = [
    ...basemapTiles.map<Job>((t) => ({
      url: fillTemplate(provider.urlTemplate, t.z, t.x, t.y),
      file: basemapTileFile(provider.id, t),
      kind: 'basemap',
    })),
    ...elevationTiles.map<Job>((t) => ({
      url: fillTemplate(TERRARIUM_URL_TEMPLATE, t.z, t.x, t.y),
      file: elevationTileFile(t),
      kind: 'elevation',
    })),
  ];

  onProgress(0, total);

  // Bounded-concurrency worker pool over a shared cursor.
  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) throw makeAbortError();
      const index = cursor++;
      if (index >= jobs.length) return;
      const job = jobs[index];
      try {
        await downloadOneTile(job.url, job.file, provider.headers, signal);
      } catch (err) {
        if (isAbortError(err)) throw err;
        // Individual tile failure — tolerate, mark region partial.
        failures++;
      } finally {
        done++;
        onProgress(done, total);
      }
    }
  };

  const workerCount = Math.min(DOWNLOAD_CONCURRENCY, jobs.length || 1);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const region: OfflineRegion = {
    id: makeId(),
    name: opts.name,
    bbox,
    minZ,
    maxZ,
    providerId: provider.id,
    tileCount: basemapTiles.length,
    sizeBytes: sumSizesSafe([...basemapTiles.map((t) => basemapTileFile(provider.id, t))]),
    elevationTileCount: elevationTiles.length,
    createdAt: Date.now(),
    state: failures > 0 ? 'partial' : 'complete',
  };
  // Include elevation bytes in the reported size.
  region.sizeBytes += sumSizesSafe(elevationTiles.map((t) => elevationTileFile(t)));

  await addRegionToManifest(region);
  return region;
}

/**
 * Download a single tile to `file`, skipping if it already exists. Ensures the
 * parent directory chain exists. Uses File.downloadFileAsync (idempotent) which
 * writes the raw response bytes to the destination — exactly what the native
 * cache expects for basemap tiles (extensionless leaf) and what our elevation
 * service expects (a .png the decoder reads).
 */
async function downloadOneTile(
  url: string,
  file: File,
  headers: Record<string, string> | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (file.exists) return; // skip already-present tiles
  const parent = file.parentDirectory;
  if (!parent.exists) {
    parent.create({ intermediates: true, idempotent: true });
  }
  // SDK 54's DownloadOptions has no `signal`; cancellation is handled by the
  // worker pool checking the signal between tiles (per-tile granularity, ~40KB).
  if (signal?.aborted) throw new Error('aborted');
  await File.downloadFileAsync(url, file, {
    idempotent: true,
    headers,
  });
}

function sumSizesSafe(files: File[]): number {
  let total = 0;
  for (const f of files) {
    try {
      if (f.exists) total += f.size;
    } catch {
      // ignore unreadable
    }
  }
  return total;
}

// ── Manifest (regions.json) ────────────────────────────────────────────────

function manifestFile(): File {
  return new File(Paths.document, MANIFEST_NAME);
}

async function readManifest(): Promise<OfflineRegion[]> {
  const file = manifestFile();
  if (!file.exists) return [];
  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as OfflineRegion[];
    return [];
  } catch {
    return [];
  }
}

async function writeManifest(regions: OfflineRegion[]): Promise<void> {
  const file = manifestFile();
  // SDK 54's native File.write takes exactly one argument (utf8 is the
  // default for strings); passing options throws InvalidArgsNumberException.
  file.write(JSON.stringify(regions));
}

async function addRegionToManifest(region: OfflineRegion): Promise<void> {
  const regions = await readManifest();
  regions.push(region);
  await writeManifest(regions);
}

export async function listRegions(): Promise<OfflineRegion[]> {
  return readManifest();
}

/**
 * Delete a region: remove its manifest entry, then delete each tile it owns
 * that is NOT referenced by any OTHER surviving region.
 *
 * Deletion strategy — reference counting by tile key. A tile is shared when two
 * regions' bboxes/zooms overlap for the same provider (basemap) or overlap at
 * ELEVATION_ZOOM (elevation, provider-independent). We recompute the exact tile
 * set of every surviving region and only unlink tiles that appear in none of
 * them. This is O(total tiles across regions) but exact and stateless — no
 * refcount file to keep in sync, which is the simplest correct approach given
 * regions are enumerable deterministically from their bbox + zoom range.
 */
export async function deleteRegion(id: string): Promise<void> {
  const regions = await readManifest();
  const target = regions.find((r) => r.id === id);
  if (!target) return;

  const survivors = regions.filter((r) => r.id !== id);

  // Build the set of tile keys still referenced by survivors.
  const keepBasemap = new Set<string>(); // "providerId|z|x|y"
  const keepElevation = new Set<string>(); // "z|x|y"
  for (const r of survivors) {
    for (const t of basemapTilesForRegion(r.bbox, r.minZ, r.maxZ)) {
      keepBasemap.add(`${r.providerId}|${t.z}|${t.x}|${t.y}`);
    }
    for (const t of tilesInBBox(r.bbox, ELEVATION_ZOOM)) {
      keepElevation.add(`${t.z}|${t.x}|${t.y}`);
    }
  }

  // Unlink the target's tiles not kept by any survivor.
  for (const t of basemapTilesForRegion(target.bbox, target.minZ, target.maxZ)) {
    if (keepBasemap.has(`${target.providerId}|${t.z}|${t.x}|${t.y}`)) continue;
    deleteFileSafe(basemapTileFile(target.providerId, t));
  }
  for (const t of tilesInBBox(target.bbox, ELEVATION_ZOOM)) {
    if (keepElevation.has(`${t.z}|${t.x}|${t.y}`)) continue;
    deleteFileSafe(elevationTileFile(t));
  }

  await writeManifest(survivors);
}

function deleteFileSafe(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // ignore — best effort cleanup
  }
}

// ── Disk space ─────────────────────────────────────────────────────────────

/** Available bytes on the internal storage volume (new FS API). */
export function availableDiskSpaceBytes(): number {
  try {
    return Paths.availableDiskSpace;
  } catch {
    return Number.POSITIVE_INFINITY; // if unavailable, don't block the user
  }
}

// ── React hook ─────────────────────────────────────────────────────────────

export function useRegions(): {
  regions: OfflineRegion[];
  refresh: () => Promise<void>;
} {
  const [regions, setRegions] = useState<OfflineRegion[]>([]);

  const refresh = useCallback(async () => {
    const list = await listRegions();
    setRegions(list);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listRegions()
      .then((list) => {
        if (!cancelled) setRegions(list);
      })
      .catch(() => {
        if (!cancelled) setRegions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { regions, refresh };
}

// ── Small utils ────────────────────────────────────────────────────────────

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeAbortError(): Error {
  const err = new Error('Download aborted');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || /abort/i.test(err.message))
  );
}
