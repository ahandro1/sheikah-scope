import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  Alert,
  Platform,
} from 'react-native';
import MapView, { type Region } from 'react-native-maps';

import { useActiveBasemap, BASEMAPS } from '../lib/basemaps';
import {
  estimateRegion,
  downloadRegion,
  deleteRegion,
  useRegions,
  availableDiskSpaceBytes,
  type BBox,
  type OfflineRegion,
} from '../lib/tileStore';

const GOLD = '#E8C266';
const GOLD_DIM = 'rgba(232, 194, 102, 0.35)';
const BG = '#121212';
const PANEL = '#1a1a1a';
const BORDER = '#3a3226';
const TEXT_DIM = '#999';
const WARN = '#E86B4B';

const USGS_ID = 'usgs-topo';
const MAX_REGION_ZOOM = 15;
const WARN_BYTES = 500 * 1024 * 1024; // 500 MB soft warning

const DEFAULT_REGION: Region = {
  latitude: 39.5,
  longitude: -98.35,
  latitudeDelta: 8,
  longitudeDelta: 8,
};

// Detail stepper: how many extra zoom levels above the current floor to grab.
const DETAIL_LEVELS = [
  { label: 'Low', depth: 2 },
  { label: 'Med', depth: 3 },
  { label: 'High', depth: 4 },
] as const;

function regionToBBox(r: Region): BBox {
  return {
    minLat: r.latitude - r.latitudeDelta / 2,
    maxLat: r.latitude + r.latitudeDelta / 2,
    minLon: r.longitude - r.longitudeDelta / 2,
    maxLon: r.longitude + r.longitudeDelta / 2,
  };
}

/** Approximate slippy zoom floor from the visible longitude span. */
function zoomFloorFromRegion(r: Region): number {
  const z = Math.log2(360 / Math.max(r.longitudeDelta, 1e-6));
  return Math.max(1, Math.min(MAX_REGION_ZOOM, Math.floor(z)));
}

function formatMB(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${(bytes / 1024).toFixed(0)} KB`;
  if (mb < 1000) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString();
  } catch {
    return '';
  }
}

export default function OfflineScreen() {
  const { basemap, setBasemapId } = useActiveBasemap();
  const { regions, refresh } = useRegions();

  const [region, setRegion] = useState<Region>(DEFAULT_REGION);
  const [detailIndex, setDetailIndex] = useState(1); // Med
  const [name, setName] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const abortRef = useRef<AbortController | null>(null);

  const canDownload = basemap.allowsBulkDownload;

  const { bbox, minZ, maxZ } = useMemo(() => {
    const bb = regionToBBox(region);
    const floor = zoomFloorFromRegion(region);
    const depth = DETAIL_LEVELS[detailIndex].depth;
    return {
      bbox: bb,
      minZ: floor,
      maxZ: Math.min(MAX_REGION_ZOOM, floor + depth),
    };
  }, [region, detailIndex]);

  const estimate = useMemo(
    () => estimateRegion(bbox, minZ, maxZ),
    [bbox, minZ, maxZ],
  );

  const defaultName = `Region ${regions.length + 1}`;

  const handleSwitchToUsgs = useCallback(() => {
    setBasemapId(USGS_ID);
  }, [setBasemapId]);

  const handleDownload = useCallback(async () => {
    const free = availableDiskSpaceBytes();
    if (estimate.estBytes > free) {
      Alert.alert(
        'Not enough space',
        `This region needs about ${formatMB(estimate.estBytes)} but only ${formatMB(free)} is free. Zoom out, lower the detail level, or free up space.`,
      );
      return;
    }
    if (estimate.estBytes > WARN_BYTES) {
      const proceed = await confirmAsync(
        'Large download',
        `This region is estimated at ${formatMB(estimate.estBytes)} (${estimate.tileCount.toLocaleString()} tiles). Continue?`,
      );
      if (!proceed) return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setDownloading(true);
    setProgress({ done: 0, total: estimate.tileCount });

    try {
      await downloadRegion({
        name: name.trim() || defaultName,
        bbox,
        minZ,
        maxZ,
        provider: basemap,
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      await refresh();
      setName('');
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        Alert.alert('Download failed', err instanceof Error ? err.message : String(err));
      }
    } finally {
      setDownloading(false);
      abortRef.current = null;
    }
  }, [estimate, name, defaultName, bbox, minZ, maxZ, basemap, refresh]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleDelete = useCallback(
    (item: OfflineRegion) => {
      Alert.alert('Delete region', `Delete "${item.name}"? Tiles not used by other regions are removed.`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteRegion(item.id);
            await refresh();
          },
        },
      ]);
    },
    [refresh],
  );

  const handleRedownload = useCallback(
    async (item: OfflineRegion) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setDownloading(true);
      setProgress({ done: 0, total: item.tileCount + item.elevationTileCount });
      try {
        const provider = BASEMAPS.find((b) => b.id === item.providerId) ?? basemap;
        // Remove the old (partial) manifest entry first so we don't duplicate,
        // then re-download the same footprint. Shared tiles are skipped on disk.
        await deleteRegion(item.id);
        await downloadRegion({
          name: item.name,
          bbox: item.bbox,
          minZ: item.minZ,
          maxZ: item.maxZ,
          provider,
          signal: controller.signal,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        await refresh();
      } catch (err) {
        if (!(err instanceof Error && err.name === 'AbortError')) {
          Alert.alert('Re-download failed', err instanceof Error ? err.message : String(err));
        }
        await refresh();
      } finally {
        setDownloading(false);
        abortRef.current = null;
      }
    },
    [basemap, refresh],
  );

  const pct =
    progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const overWarn = estimate.estBytes > WARN_BYTES;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Offline Regions</Text>

      {!canDownload ? (
        <View style={styles.banner}>
          <Text style={styles.bannerTitle}>Downloads unavailable on {basemap.name}</Text>
          <Text style={styles.bannerBody}>
            Offline region downloads are only available on USGS Topo (US coverage).
            Switch basemaps to download an area.
          </Text>
          <Pressable style={styles.bannerButton} onPress={handleSwitchToUsgs}>
            <Text style={styles.bannerButtonText}>Switch to USGS Topo</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text style={styles.hint}>
            The area you see below is what downloads. Pan and zoom to frame it.
          </Text>

          <View style={styles.mapWrap}>
            <MapView
              style={StyleSheet.absoluteFill}
              initialRegion={DEFAULT_REGION}
              onRegionChangeComplete={setRegion}
              pitchEnabled={false}
              rotateEnabled={false}
            />
            <View pointerEvents="none" style={styles.mapFrame} />
          </View>

          {/* Detail stepper */}
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>Detail</Text>
            <View style={styles.segmented}>
              {DETAIL_LEVELS.map((lvl, i) => (
                <Pressable
                  key={lvl.label}
                  style={[styles.segment, i === detailIndex && styles.segmentActive]}
                  onPress={() => setDetailIndex(i)}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      i === detailIndex && styles.segmentTextActive,
                    ]}
                  >
                    {lvl.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          {/* Live estimate */}
          <View style={styles.estimateBox}>
            <View style={styles.estimateItem}>
              <Text style={styles.estimateValue}>{estimate.tileCount.toLocaleString()}</Text>
              <Text style={styles.estimateCaption}>tiles</Text>
            </View>
            <View style={styles.estimateItem}>
              <Text style={[styles.estimateValue, overWarn && { color: WARN }]}>
                ~{formatMB(estimate.estBytes)}
              </Text>
              <Text style={styles.estimateCaption}>estimated</Text>
            </View>
            <View style={styles.estimateItem}>
              <Text style={styles.estimateValue}>
                z{minZ}–{maxZ}
              </Text>
              <Text style={styles.estimateCaption}>zoom</Text>
            </View>
          </View>

          {overWarn ? (
            <Text style={styles.warnText}>
              Large region (&gt; {formatMB(WARN_BYTES)}). Consider zooming in or
              lowering detail.
            </Text>
          ) : null}

          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder={defaultName}
            placeholderTextColor={TEXT_DIM}
            editable={!downloading}
          />

          {downloading ? (
            <View style={styles.progressWrap}>
              <View style={styles.progressBarTrack}>
                <View style={[styles.progressBarFill, { width: `${pct}%` }]} />
              </View>
              <View style={styles.progressRow}>
                <Text style={styles.progressText}>
                  {progress.done} / {progress.total} ({pct}%)
                </Text>
                <Pressable onPress={handleCancel}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              style={[styles.downloadButton, estimate.tileCount === 0 && styles.buttonDisabled]}
              onPress={handleDownload}
              disabled={estimate.tileCount === 0}
            >
              <Text style={styles.downloadButtonText}>Download this area</Text>
            </Pressable>
          )}
        </>
      )}

      {/* Saved regions */}
      <Text style={styles.h2}>Saved regions</Text>
      {regions.length === 0 ? (
        <Text style={styles.emptyText}>No regions downloaded yet.</Text>
      ) : (
        regions.map((item) => (
          <SavedRegionRow
            key={item.id}
            item={item}
            busy={downloading}
            onDelete={() => handleDelete(item)}
            onRedownload={() => handleRedownload(item)}
          />
        ))
      )}
    </ScrollView>
  );
}

function SavedRegionRow({
  item,
  busy,
  onDelete,
  onRedownload,
}: {
  item: OfflineRegion;
  busy: boolean;
  onDelete: () => void;
  onRedownload: () => void;
}) {
  const providerName =
    BASEMAPS.find((b) => b.id === item.providerId)?.name ?? item.providerId;
  return (
    <View style={styles.regionCard}>
      <View style={styles.regionHeader}>
        <Text style={styles.regionName}>{item.name}</Text>
        {item.state === 'partial' ? (
          <View style={styles.partialBadge}>
            <Text style={styles.partialBadgeText}>partial</Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.regionMeta}>{providerName}</Text>
      <Text style={styles.regionMeta}>
        {formatMB(item.sizeBytes)} · {item.tileCount.toLocaleString()} tiles ·{' '}
        {formatDate(item.createdAt)}
      </Text>
      <View style={styles.regionActions}>
        {item.state === 'partial' ? (
          <Pressable style={styles.smallButton} onPress={onRedownload} disabled={busy}>
            <Text style={styles.smallButtonText}>Re-download</Text>
          </Pressable>
        ) : null}
        <Pressable style={styles.smallButtonDanger} onPress={onDelete} disabled={busy}>
          <Text style={styles.smallButtonDangerText}>Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** Promise-based two-button confirm on top of RN Alert. */
function confirmAsync(title: string, message: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Continue', onPress: () => resolve(true) },
    ]);
  });
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: BG,
  },
  content: {
    padding: 16,
    paddingTop: Platform.select({ ios: 60, default: 24 }),
    paddingBottom: 48,
  },
  h1: {
    color: GOLD,
    fontSize: 24,
    fontWeight: '700',
    marginBottom: 12,
  },
  h2: {
    color: GOLD,
    fontSize: 18,
    fontWeight: '700',
    marginTop: 28,
    marginBottom: 12,
  },
  hint: {
    color: TEXT_DIM,
    fontSize: 13,
    marginBottom: 10,
    lineHeight: 18,
  },
  banner: {
    backgroundColor: PANEL,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 14,
    padding: 16,
  },
  bannerTitle: {
    color: GOLD,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 6,
  },
  bannerBody: {
    color: '#ccc',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 14,
  },
  bannerButton: {
    backgroundColor: GOLD,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  bannerButtonText: {
    color: '#1a1a1a',
    fontSize: 15,
    fontWeight: '700',
  },
  mapWrap: {
    height: 260,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: BORDER,
    marginBottom: 12,
  },
  mapFrame: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderWidth: 2,
    borderColor: GOLD_DIM,
    borderRadius: 12,
    margin: 8,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  detailLabel: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: PANEL,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: 'hidden',
  },
  segment: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  segmentActive: {
    backgroundColor: GOLD,
  },
  segmentText: {
    color: TEXT_DIM,
    fontSize: 13,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: '#1a1a1a',
  },
  estimateBox: {
    flexDirection: 'row',
    backgroundColor: PANEL,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BORDER,
    paddingVertical: 14,
    marginBottom: 8,
  },
  estimateItem: {
    flex: 1,
    alignItems: 'center',
  },
  estimateValue: {
    color: GOLD,
    fontSize: 18,
    fontWeight: '700',
  },
  estimateCaption: {
    color: TEXT_DIM,
    fontSize: 11,
    marginTop: 2,
  },
  warnText: {
    color: WARN,
    fontSize: 12,
    marginBottom: 8,
    lineHeight: 16,
  },
  input: {
    backgroundColor: PANEL,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#fff',
    fontSize: 15,
    marginTop: 8,
    marginBottom: 12,
  },
  downloadButton: {
    backgroundColor: GOLD,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  downloadButtonText: {
    color: '#1a1a1a',
    fontSize: 16,
    fontWeight: '700',
  },
  progressWrap: {
    marginTop: 4,
  },
  progressBarTrack: {
    height: 10,
    backgroundColor: PANEL,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: GOLD,
  },
  progressRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
  },
  progressText: {
    color: '#ccc',
    fontSize: 13,
  },
  cancelText: {
    color: WARN,
    fontSize: 14,
    fontWeight: '700',
  },
  emptyText: {
    color: TEXT_DIM,
    fontSize: 13,
  },
  regionCard: {
    backgroundColor: PANEL,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 14,
    marginBottom: 10,
  },
  regionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  regionName: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  partialBadge: {
    backgroundColor: WARN,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  partialBadgeText: {
    color: '#1a1a1a',
    fontSize: 10,
    fontWeight: '700',
  },
  regionMeta: {
    color: TEXT_DIM,
    fontSize: 12,
    marginTop: 2,
  },
  regionActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  smallButton: {
    borderWidth: 1,
    borderColor: GOLD,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  smallButtonText: {
    color: GOLD,
    fontSize: 13,
    fontWeight: '600',
  },
  smallButtonDanger: {
    borderWidth: 1,
    borderColor: WARN,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  smallButtonDangerText: {
    color: WARN,
    fontSize: 13,
    fontWeight: '600',
  },
});
