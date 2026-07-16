import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { haversineDistanceM, initialBearingDeg } from './geo';

// -----------------------------------------------------------------------------
// Field diagnostics: every mark writes a MarkDiagnostic; "Report inaccurate
// pin" writes a PinReport. Both are local-only JSON files under
// documentDirectory/diagnostics/ (gitignored, never leave the device except via
// explicit share). See AGENTS.md task spec for the full contract.
// -----------------------------------------------------------------------------

export interface MarkDiagnostic {
  kind: 'mark';
  id: string;
  createdAt: number;
  appVersion: string | null;
  updateId: string | null;
  device: { model: string | null; os: string | null };
  location: { lat: number; lon: number; accuracyM: number | null };
  calibrationOffsetDeg: number;
  headingDisplayMode: string;
  shot: unknown;
  sensorWindow: unknown[];
  raycast: unknown;
  pin: {
    id: string;
    lat: number;
    lon: number;
    distanceM: number | null;
    headingUsed: number | null;
    pitchUsed: number | null;
  } | null;
  basemapId: string | null;
  offline: boolean;
}

export interface PinReport {
  kind: 'report';
  id: string;
  createdAt: number;
  pinId: string;
  computed: { lat: number; lon: number };
  corrected: { lat: number; lon: number };
  origin: { lat: number; lon: number } | null;
  /** initialBearing(origin→corrected) − initialBearing(origin→computed), signed (−180,180]; null without origin */
  bearingErrorDeg: number | null;
  /** haversine(origin→corrected) − haversine(origin→computed); null without origin */
  distanceErrorM: number | null;
  /** haversine(computed→corrected) */
  displacementM: number;
  note: string;
}

// Minimal shape buildPinReport needs from a Pin — avoids a hard dependency on
// the full store/pins.ts Pin type so this stays easy to unit test.
export interface PinReportSource {
  id: string;
  originLat?: number | null;
  originLon?: number | null;
}

const DIAGNOSTICS_DIR_NAME = 'diagnostics';
const DIAGNOSTICS_BUNDLE_DIR_NAME = 'diagnostics-bundle';
const MAX_DIAGNOSTIC_FILES = 50;

function diagnosticsDirectory(): Directory {
  return new Directory(Paths.document, DIAGNOSTICS_DIR_NAME);
}

function ensureDiagnosticsDirectory(): Directory {
  const dir = diagnosticsDirectory();
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

/** Normalize a degree delta into (−180, 180]. Local copy, matches sensors.ts's signedDeltaDeg. */
function signedDeltaDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Pure: builds a PinReport from a pin-like object plus the corrected position
 * the user dragged to. `computed` is the pin's position AT MARK TIME (captured
 * by the caller before any adjust-drag overwrote it).
 */
export function buildPinReport(
  pin: PinReportSource,
  computedLat: number,
  computedLon: number,
  correctedLat: number,
  correctedLon: number,
  note: string
): PinReport {
  const hasOrigin = pin.originLat != null && pin.originLon != null;
  const origin = hasOrigin ? { lat: pin.originLat as number, lon: pin.originLon as number } : null;

  let bearingErrorDeg: number | null = null;
  let distanceErrorM: number | null = null;
  if (origin) {
    const bearingToComputed = initialBearingDeg(origin.lat, origin.lon, computedLat, computedLon);
    const bearingToCorrected = initialBearingDeg(origin.lat, origin.lon, correctedLat, correctedLon);
    bearingErrorDeg = signedDeltaDeg(bearingToCorrected - bearingToComputed);

    const distanceToComputed = haversineDistanceM(origin.lat, origin.lon, computedLat, computedLon);
    const distanceToCorrected = haversineDistanceM(origin.lat, origin.lon, correctedLat, correctedLon);
    distanceErrorM = distanceToCorrected - distanceToComputed;
  }

  const displacementM = haversineDistanceM(computedLat, computedLon, correctedLat, correctedLon);

  return {
    kind: 'report',
    id: generateDiagnosticId(),
    createdAt: Date.now(),
    pinId: pin.id,
    computed: { lat: computedLat, lon: computedLon },
    corrected: { lat: correctedLat, lon: correctedLon },
    origin,
    bearingErrorDeg,
    distanceErrorM,
    displacementM,
    note,
  };
}

function generateDiagnosticId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Writes a diagnostic record as documentDirectory/diagnostics/<kind>-<id>.json.
 * FIFO cap: if more than MAX_DIAGNOSTIC_FILES files exist afterward, the
 * oldest (by modificationTime, falling back to filename sort) are deleted.
 */
export async function writeDiagnostic(d: MarkDiagnostic | PinReport): Promise<void> {
  const dir = ensureDiagnosticsDirectory();
  const filename = `${d.kind}-${d.id}.json`;
  const file = new File(dir, filename);

  if (file.exists) {
    file.delete();
  }
  file.create();
  file.write(JSON.stringify(d, null, 2));

  await enforceFifoCap(dir);
}

async function enforceFifoCap(dir: Directory): Promise<void> {
  const entries = dir.list().filter((e): e is File => e instanceof File);
  if (entries.length <= MAX_DIAGNOSTIC_FILES) return;

  const withTimes = entries.map((f) => ({ file: f, mtime: f.modificationTime ?? 0 }));
  withTimes.sort((a, b) => a.mtime - b.mtime || a.file.uri.localeCompare(b.file.uri));

  const excess = withTimes.length - MAX_DIAGNOSTIC_FILES;
  for (let i = 0; i < excess; i++) {
    try {
      withTimes[i].file.delete();
    } catch {
      // best-effort cleanup
    }
  }
}

export interface DiagnosticListEntry {
  name: string;
  uri: string;
  sizeBytes: number;
  modifiedAt: number | null;
}

/** Lists diagnostic files, newest first. */
export async function listDiagnostics(): Promise<DiagnosticListEntry[]> {
  const dir = diagnosticsDirectory();
  if (!dir.exists) return [];

  const entries = dir.list().filter((e): e is File => e instanceof File);
  const listed: DiagnosticListEntry[] = entries.map((f) => ({
    name: filenameFromUri(f.uri),
    uri: f.uri,
    sizeBytes: f.size,
    modifiedAt: f.modificationTime,
  }));

  listed.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));
  return listed;
}

function filenameFromUri(uri: string): string {
  const decoded = decodeURIComponent(uri);
  const parts = decoded.split('/');
  return parts[parts.length - 1] || decoded;
}

/** Shares a single diagnostic file via the native share sheet. */
export async function shareDiagnostic(uri: string): Promise<void> {
  const isAvailable = await Sharing.isAvailableAsync();
  if (!isAvailable) {
    throw new Error('Sharing is not available on this device.');
  }
  await Sharing.shareAsync(uri, {
    UTI: 'public.json',
    mimeType: 'application/json',
    dialogTitle: 'Share diagnostic',
  });
}

/** Deletes a single diagnostic file. */
export async function deleteDiagnostic(uri: string): Promise<void> {
  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // best-effort; ignore failures (e.g. file already gone)
  }
}

/**
 * Concatenates every diagnostic file into a single JSON array bundle written
 * to the cache directory, then opens the share sheet for it.
 */
export async function shareAllDiagnostics(): Promise<void> {
  const dir = diagnosticsDirectory();
  const entries = dir.exists ? dir.list().filter((e): e is File => e instanceof File) : [];

  const records: unknown[] = [];
  for (const f of entries) {
    try {
      const text = await f.text();
      records.push(JSON.parse(text));
    } catch {
      // skip unreadable/corrupt file
    }
  }

  const isAvailable = await Sharing.isAvailableAsync();
  if (!isAvailable) {
    throw new Error('Sharing is not available on this device.');
  }

  const bundleDir = new Directory(Paths.cache, DIAGNOSTICS_BUNDLE_DIR_NAME);
  if (!bundleDir.exists) {
    bundleDir.create({ intermediates: true, idempotent: true });
  }

  const bundleFilename = `diagnostics-bundle-${Date.now()}.json`;
  const bundleFile = new File(bundleDir, bundleFilename);
  if (bundleFile.exists) {
    bundleFile.delete();
  }
  bundleFile.create();
  bundleFile.write(JSON.stringify(records, null, 2));

  await Sharing.shareAsync(bundleFile.uri, {
    UTI: 'public.json',
    mimeType: 'application/json',
    dialogTitle: 'Share all diagnostics',
  });
}
