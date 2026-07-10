/**
 * Terrarium elevation service.
 *
 * Terrarium PNG tiles (256x256) encode elevation in RGB:
 *   elevation_m = (R * 256 + G + B / 256) - 32768
 *
 * This module is kept pure-Node testable: it never imports Expo. The optional
 * on-disk cache is provided via an injected `TileDisk`, and the network fetch
 * via an injected `fetchImpl` (defaults to global `fetch`). Unit tests run in
 * Node with a fake fetch and no disk.
 */
import { decode as decodePng } from 'fast-png';

import { fillTemplate, latLonToTileFrac } from './tiles';

const TILE_SIZE = 256;
const TERRARIUM_URL_TEMPLATE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

/** Elevations outside this range are treated as decode garbage / invalid. */
const MIN_VALID_ELEVATION_M = -1000;
const MAX_VALID_ELEVATION_M = 9000;

export interface ElevationService {
  elevationAt(lat: number, lon: number): Promise<number>;
}

/** Injected on-disk tile cache. `read` returns null when the tile isn't cached. */
export interface TileDisk {
  read(z: number, x: number, y: number): Promise<Uint8Array | null>;
}

interface DecodedTile {
  /** Elevation in meters per pixel, row-major, length TILE_SIZE*TILE_SIZE. */
  elevations: Float64Array;
  width: number;
  height: number;
}

export interface TerrariumElevationServiceOptions {
  zoom?: number;
  maxTiles?: number;
  disk?: TileDisk | null;
  fetchImpl?: typeof fetch;
  urlTemplate?: string;
}

/**
 * Decode raw Terrarium PNG bytes into a per-pixel elevation grid.
 * Handles both RGB (channels=3) and RGBA (channels=4) defensively.
 * Throws if any decoded elevation is out of the sane range (corrupt tile).
 */
export function decodeTerrariumTile(bytes: Uint8Array): DecodedTile {
  const img = decodePng(bytes);
  const { width, height, data } = img;
  const channels = img.channels ?? Math.round(data.length / (width * height));
  const elevations = new Float64Array(width * height);

  for (let i = 0; i < width * height; i++) {
    const base = i * channels;
    const r = data[base];
    const g = data[base + 1];
    const b = data[base + 2];
    const elev = r * 256 + g + b / 256 - 32768;
    if (elev < MIN_VALID_ELEVATION_M || elev > MAX_VALID_ELEVATION_M) {
      throw new Error(
        `Terrarium tile contains out-of-range elevation ${elev}m at pixel ${i}`,
      );
    }
    elevations[i] = elev;
  }

  return { elevations, width, height };
}

export class TerrariumElevationService implements ElevationService {
  private readonly zoom: number;
  private readonly maxTiles: number;
  private readonly disk: TileDisk | null;
  private readonly fetchImpl: typeof fetch;
  private readonly urlTemplate: string;

  /** Insertion-ordered Map used as an LRU of decoded tiles, keyed "z/x/y". */
  private readonly cache = new Map<string, DecodedTile>();
  /** De-dupe concurrent loads of the same tile. */
  private readonly inflight = new Map<string, Promise<DecodedTile>>();

  constructor(opts: TerrariumElevationServiceOptions = {}) {
    this.zoom = opts.zoom ?? 12;
    this.maxTiles = opts.maxTiles ?? 24;
    this.disk = opts.disk ?? null;
    this.urlTemplate = opts.urlTemplate ?? TERRARIUM_URL_TEMPLATE;
    const impl = opts.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) {
      throw new Error(
        'TerrariumElevationService: no fetch available; pass opts.fetchImpl',
      );
    }
    this.fetchImpl = impl;
  }

  /**
   * Bilinearly-interpolated ground elevation at a lat/lon. Samples the four
   * pixels surrounding the fractional pixel position.
   *
   * Cross-tile edges: when the +1 neighbor falls into the adjacent tile
   * (fractional pixel lands in the last row/column), we fetch that neighbor
   * tile and read the true value rather than clamping. This costs at most 3
   * extra tile loads near a shared corner but avoids a visible seam along
   * tile boundaries, which matters for a raycast marching across many tiles.
   */
  async elevationAt(lat: number, lon: number): Promise<number> {
    const { x, y } = latLonToTileFrac(lat, lon, this.zoom);

    // Global pixel coordinates across the whole zoom level.
    const globalPxX = x * TILE_SIZE;
    const globalPxY = y * TILE_SIZE;

    // Sample point sits between pixel centers; pixel center is at +0.5.
    const fx = globalPxX - 0.5;
    const fy = globalPxY - 0.5;

    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = x0 + 1;
    const y1 = y0 + 1;
    const dx = fx - x0;
    const dy = fy - y0;

    const [v00, v10, v01, v11] = await Promise.all([
      this.elevationAtGlobalPixel(x0, y0),
      this.elevationAtGlobalPixel(x1, y0),
      this.elevationAtGlobalPixel(x0, y1),
      this.elevationAtGlobalPixel(x1, y1),
    ]);

    const top = v00 * (1 - dx) + v10 * dx;
    const bottom = v01 * (1 - dx) + v11 * dx;
    return top * (1 - dy) + bottom * dy;
  }

  /** Elevation at an absolute pixel coordinate for the configured zoom. */
  private async elevationAtGlobalPixel(gx: number, gy: number): Promise<number> {
    const n = Math.pow(2, this.zoom);
    const maxPx = n * TILE_SIZE;
    // Clamp to the valid pixel range at this zoom (poles / antimeridian edge).
    const cgx = Math.min(Math.max(gx, 0), maxPx - 1);
    const cgy = Math.min(Math.max(gy, 0), maxPx - 1);

    const tileX = Math.floor(cgx / TILE_SIZE);
    const tileY = Math.floor(cgy / TILE_SIZE);
    const px = cgx - tileX * TILE_SIZE;
    const py = cgy - tileY * TILE_SIZE;

    const tile = await this.loadTile(tileX, tileY);
    return tile.elevations[py * tile.width + px];
  }

  /** Load (disk → network), decode, and LRU-cache a tile. */
  private async loadTile(tileX: number, tileY: number): Promise<DecodedTile> {
    const key = `${this.zoom}/${tileX}/${tileY}`;

    const cached = this.cache.get(key);
    if (cached) {
      // Mark as most-recently-used (re-insert at end).
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    const existing = this.inflight.get(key);
    if (existing) return existing;

    const load = (async (): Promise<DecodedTile> => {
      const bytes = await this.fetchTileBytes(tileX, tileY);
      const decoded = decodeTerrariumTile(bytes);
      this.putCache(key, decoded);
      return decoded;
    })();

    this.inflight.set(key, load);
    try {
      return await load;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** Lookup order: disk (if provided) → network via fetchImpl. */
  private async fetchTileBytes(tileX: number, tileY: number): Promise<Uint8Array> {
    if (this.disk) {
      const fromDisk = await this.disk.read(this.zoom, tileX, tileY);
      if (fromDisk) return fromDisk;
    }

    const url = fillTemplate(this.urlTemplate, this.zoom, tileX, tileY);
    const res = await this.fetchImpl(url);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch tile ${this.zoom}/${tileX}/${tileY}: HTTP ${res.status}`,
      );
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  private putCache(key: string, tile: DecodedTile): void {
    this.cache.set(key, tile);
    // Evict oldest entries (front of insertion order) beyond capacity.
    while (this.cache.size > this.maxTiles) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
