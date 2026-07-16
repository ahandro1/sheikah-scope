import { useCallback, useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';

export interface Pin {
  id: string;
  lat: number;
  lon: number;
  elevationM: number | null;
  distanceM: number | null; // as computed at marking time
  headingUsed: number | null;
  pitchUsed: number | null;
  photoUri: string | null; // persistent copy under documentDirectory/photos/
  createdAt: number;
  label: string;
  color: string; // hex; default a BotW-ish gold '#E8C266'

  // Additive field-diagnostics fields — optional so old stored pins (missing
  // these keys entirely) continue to load unchanged.
  originLat?: number | null; // shot origin (observer position) latitude
  originLon?: number | null; // shot origin (observer position) longitude
  confidence?: 'high' | 'medium' | 'low' | null;
  distanceLowM?: number | null;
  distanceHighM?: number | null;
}

export const DEFAULT_PIN_COLOR = '#E8C266';

const PINS_STORAGE_KEY = 'sheikah-scope:pins';
const PHOTOS_DIR_NAME = 'photos';

function photosDirectory(): Directory {
  return new Directory(Paths.document, PHOTOS_DIR_NAME);
}

function ensurePhotosDirectory(): Directory {
  const dir = photosDirectory();
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function generateId(): string {
  return `pin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function loadPinsFromStorage(): Promise<Pin[]> {
  try {
    const raw = await AsyncStorage.getItem(PINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as Pin[];
  } catch {
    return [];
  }
}

async function savePinsToStorage(pins: Pin[]): Promise<void> {
  await AsyncStorage.setItem(PINS_STORAGE_KEY, JSON.stringify(pins));
}

/**
 * Copies a photo (from a camera/picker temp uri) into documentDirectory/photos/
 * and returns the permanent file:// uri. Returns null if sourceUri is null/empty.
 */
async function persistPhoto(sourceUri: string | null): Promise<string | null> {
  if (!sourceUri) return null;

  const dir = ensurePhotosDirectory();

  let extension = '.jpg';
  const match = /\.[a-zA-Z0-9]+$/.exec(sourceUri.split('?')[0]);
  if (match) extension = match[0];

  const filename = `${generateId()}${extension}`;
  const destination = new File(dir, filename);

  const source = new File(sourceUri);
  await source.copy(destination);

  return destination.uri;
}

function deletePhotoFile(photoUri: string | null): void {
  if (!photoUri) return;
  try {
    const file = new File(photoUri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // best-effort cleanup; ignore failures (e.g. file already gone)
  }
}

// ---------------------------------------------------------------------------
// Module-level shared store: every usePins() instance (Scope tab, Map tab, …)
// sees the same list and re-renders on any mutation. Tab screens stay mounted
// in the bottom-tab navigator, so per-instance state would go stale — a pin
// marked from the Scope tab must appear on the already-mounted Map tab.
// ---------------------------------------------------------------------------
let storePins: Pin[] = [];
let storeLoaded = false;
let loadStarted = false;
const subscribers = new Set<() => void>();

function setStorePins(next: Pin[]): void {
  storePins = next;
  subscribers.forEach((notify) => notify());
}

function startLoad(): void {
  if (loadStarted) return;
  loadStarted = true;
  loadPinsFromStorage().then((stored) => {
    // Keep any pins added while the initial load was in flight.
    const merged = [...stored, ...storePins.filter((p) => !stored.some((s) => s.id === p.id))];
    storeLoaded = true;
    setStorePins(merged);
  });
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

export function usePins(): {
  pins: Pin[];
  loaded: boolean;
  addPin(p: Omit<Pin, 'id' | 'createdAt'>): Promise<Pin>;
  updatePin(id: string, patch: Partial<Omit<Pin, 'id' | 'createdAt'>>): Promise<void>;
  deletePin(id: string): Promise<void>;
} {
  const pins = useSyncExternalStore(subscribe, () => storePins);
  const loaded = useSyncExternalStore(subscribe, () => storeLoaded);

  useEffect(() => {
    startLoad();
  }, []);

  const addPin = useCallback(async (p: Omit<Pin, 'id' | 'createdAt'>): Promise<Pin> => {
    const permanentPhotoUri = await persistPhoto(p.photoUri);

    const newPin: Pin = {
      ...p,
      photoUri: permanentPhotoUri,
      id: generateId(),
      createdAt: Date.now(),
    };

    const next = [...storePins, newPin];
    setStorePins(next);
    await savePinsToStorage(next);
    return newPin;
  }, []);

  const updatePin = useCallback(
    async (id: string, patch: Partial<Omit<Pin, 'id' | 'createdAt'>>): Promise<void> => {
      const existing = storePins.find((pin) => pin.id === id);
      if (!existing) return;

      let nextPatch = patch;

      // If the photo is being replaced, persist the new one and clean up the old file.
      if (Object.prototype.hasOwnProperty.call(patch, 'photoUri') && patch.photoUri !== existing.photoUri) {
        const newPhotoUri = await persistPhoto(patch.photoUri ?? null);
        deletePhotoFile(existing.photoUri);
        nextPatch = { ...patch, photoUri: newPhotoUri };
      }

      const next = storePins.map((pin) => (pin.id === id ? { ...pin, ...nextPatch } : pin));
      setStorePins(next);
      await savePinsToStorage(next);
    },
    []
  );

  const deletePin = useCallback(async (id: string): Promise<void> => {
    const existing = storePins.find((pin) => pin.id === id);
    if (!existing) return;

    const next = storePins.filter((pin) => pin.id !== id);
    setStorePins(next);
    await savePinsToStorage(next);

    deletePhotoFile(existing.photoUri);
  }, []);

  return { pins, loaded, addPin, updatePin, deletePin };
}
