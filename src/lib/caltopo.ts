import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import type { Pin } from '../store/pins';

const CALTOPO_EXPORT_DIR_NAME = 'caltopo-export';

/**
 * Strips a pin label down to a filesystem-safe filename fragment.
 * Falls back to 'waypoint' if nothing alphanumeric remains.
 */
export function sanitizeFilename(label: string): string {
  const cleaned = label
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'waypoint';
}

/**
 * Builds a single-feature GeoJSON FeatureCollection representing this pin as a
 * CalTopo marker. CalTopo's GeoJSON importer preserves 'marker-color' and
 * 'marker-symbol' properties (unlike GPX, where color support is unreliable).
 */
export function pinToCalTopoGeoJSON(pin: Pin): string {
  const coordinates: number[] = [pin.lon, pin.lat];
  if (pin.elevationM != null) {
    coordinates.push(pin.elevationM);
  }

  const descriptionParts: string[] = [];
  descriptionParts.push(`Marked ${new Date(pin.createdAt).toLocaleString()}`);
  if (pin.distanceM != null) {
    descriptionParts.push(`Distance: ${pin.distanceM.toFixed(0)} m`);
  }
  if (pin.headingUsed != null) {
    descriptionParts.push(`Heading: ${pin.headingUsed.toFixed(0)}°`);
  }

  const featureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates,
        },
        properties: {
          title: pin.label,
          description: descriptionParts.join(' · '),
          'marker-color': pin.color,
          'marker-symbol': 'point',
        },
      },
    ],
  };

  return JSON.stringify(featureCollection, null, 2);
}

function ensureCalTopoExportDirectory(): Directory {
  const dir = new Directory(Paths.cache, CALTOPO_EXPORT_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

/**
 * Writes the pin as a GeoJSON file into the cache directory and opens the
 * native share sheet so the user can send it to CalTopo (or save to Files /
 * another app that supports CalTopo's GeoJSON import).
 */
export async function shareToCalTopo(pin: Pin): Promise<void> {
  const isAvailable = await Sharing.isAvailableAsync();
  if (!isAvailable) {
    throw new Error('Sharing is not available on this device.');
  }

  const dir = ensureCalTopoExportDirectory();
  const filename = `${sanitizeFilename(pin.label)}.json`;
  const file = new File(dir, filename);

  if (file.exists) {
    file.delete();
  }
  file.create();
  file.write(pinToCalTopoGeoJSON(pin));

  await Sharing.shareAsync(file.uri, {
    UTI: 'public.json',
    mimeType: 'application/json',
    dialogTitle: 'Send waypoint to CalTopo',
  });
}

/**
 * Copies "lat, lon" (5 decimal places) to the clipboard — CalTopo's search
 * bar accepts this pasted format directly.
 */
export async function copyCoordinates(pin: Pin): Promise<void> {
  const text = `${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)}`;
  await Clipboard.setStringAsync(text);
}

/**
 * A CalTopo map URL centered on the pin. This only centers the map view —
 * CalTopo has no deep link that creates a marker, so the pin itself is not
 * added.
 */
export function calTopoViewUrl(pin: Pin): string {
  return `https://caltopo.com/map.html#ll=${pin.lat},${pin.lon}&z=15`;
}
