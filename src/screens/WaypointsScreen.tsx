import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, FlatList, Image, Alert, Modal } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePins, type Pin } from '../store/pins';
import { COLORS } from '../components/theme';
import PinDetailScreen from './PinDetailScreen';
import {
  listDiagnostics,
  shareDiagnostic,
  deleteDiagnostic,
  shareAllDiagnostics,
  type DiagnosticListEntry,
} from '../lib/diagnostics';

const THUMB_SIZE = 64;

function formatDate(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleDateString();
}

function formatMeta(pin: Pin): string {
  const parts: string[] = [formatDate(pin.createdAt)];
  if (pin.distanceM != null) parts.push(`${pin.distanceM.toFixed(0)} m`);
  if (pin.elevationM != null) parts.push(`${pin.elevationM.toFixed(0)} m elev`);
  return parts.join(' · ');
}

export default function WaypointsScreen() {
  const { pins, loaded, updatePin, deletePin } = usePins();

  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);

  // No map on this screen, so "adjusting" never actually engages here — see
  // handleStartAdjust below, which redirects the user to the Map tab instead.
  const [adjusting, setAdjusting] = useState(false);

  const sortedPins = useMemo(() => [...pins].sort((a, b) => b.createdAt - a.createdAt), [pins]);

  const selectedPin: Pin | null = pins.find((p) => p.id === selectedPinId) ?? null;

  const openPin = useCallback((pinId: string) => {
    setSelectedPinId(pinId);
    setDetailVisible(true);
    setAdjusting(false);
  }, []);

  const closeDetail = useCallback(() => {
    setDetailVisible(false);
    setAdjusting(false);
    setSelectedPinId(null);
  }, []);

  const handleRename = useCallback(
    (label: string) => {
      if (selectedPinId) updatePin(selectedPinId, { label });
    },
    [selectedPinId, updatePin]
  );

  const handleColorChange = useCallback(
    (color: string) => {
      if (selectedPinId) updatePin(selectedPinId, { color });
    },
    [selectedPinId, updatePin]
  );

  const handleDelete = useCallback(() => {
    if (selectedPinId) deletePin(selectedPinId);
    closeDetail();
  }, [selectedPinId, deletePin, closeDetail]);

  // This screen has no map to drag a marker on, so "adjust position" can't
  // happen here. Close the sheet and point the user at the Map tab instead.
  const handleStartAdjust = useCallback(() => {
    closeDetail();
    Alert.alert(
      'Adjust on the Map tab',
      'To reposition a waypoint, open it from the Map tab and drag the pin there.'
    );
  }, [closeDetail]);

  const handleStopAdjust = useCallback(() => {
    setAdjusting(false);
    setDetailVisible(true);
  }, []);

  const handleMovePin = useCallback(
    (lat: number, lon: number, distanceM: number) => {
      if (selectedPinId) updatePin(selectedPinId, { lat, lon, distanceM });
    },
    [selectedPinId, updatePin]
  );

  const [diagnosticsVisible, setDiagnosticsVisible] = useState(false);

  const renderItem = useCallback(
    ({ item }: { item: Pin }) => <WaypointRow pin={item} onPress={() => openPin(item.id)} />,
    [openPin]
  );

  const showEmptyState = loaded && pins.length === 0;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Waypoints</Text>
        <View style={styles.headerRight}>
          <Text style={styles.headerCount}>
            {pins.length} {pins.length === 1 ? 'waypoint' : 'waypoints'}
          </Text>
          <Pressable style={styles.diagnosticsButton} onPress={() => setDiagnosticsVisible(true)}>
            <Text style={styles.diagnosticsButtonText}>Diagnostics</Text>
          </Pressable>
        </View>
      </View>

      {showEmptyState ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateTitle}>No waypoints yet</Text>
          <Text style={styles.emptyStateBody}>
            Head to the Scope tab and mark a distant point to drop your first waypoint here.
          </Text>
        </View>
      ) : (
        <FlatList
          data={sortedPins}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          removeClippedSubviews
        />
      )}

      <PinDetailScreen
        pin={selectedPin}
        visible={detailVisible || adjusting}
        adjusting={adjusting}
        onClose={closeDetail}
        onRename={handleRename}
        onColorChange={handleColorChange}
        onDelete={handleDelete}
        onStartAdjust={handleStartAdjust}
        onStopAdjust={handleStopAdjust}
        onMovePin={handleMovePin}
      />

      <DiagnosticsModal visible={diagnosticsVisible} onClose={() => setDiagnosticsVisible(false)} />
    </SafeAreaView>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatFileDate(ms: number | null): string {
  if (ms == null) return '—';
  return new Date(ms).toLocaleString();
}

function DiagnosticsModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [entries, setEntries] = useState<DiagnosticListEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [sharingAll, setSharingAll] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listDiagnostics();
      setEntries(list);
    } catch {
      Alert.alert('Could not load diagnostics', 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) refresh();
  }, [visible, refresh]);

  const handleShare = useCallback(async (uri: string) => {
    try {
      await shareDiagnostic(uri);
    } catch {
      Alert.alert('Could not share file', 'Please try again.');
    }
  }, []);

  const handleDelete = useCallback(
    (entry: DiagnosticListEntry) => {
      Alert.alert('Delete diagnostic?', `"${entry.name}" will be permanently removed.`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteDiagnostic(entry.uri);
            refresh();
          },
        },
      ]);
    },
    [refresh]
  );

  const handleShareAll = useCallback(async () => {
    if (entries.length === 0) return;
    setSharingAll(true);
    try {
      await shareAllDiagnostics();
    } catch {
      Alert.alert('Could not share diagnostics', 'Please try again.');
    } finally {
      setSharingAll(false);
    }
  }, [entries.length]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.diagOverlay}>
        <Pressable style={styles.diagBackdrop} onPress={onClose} />
        <View style={styles.diagSheet}>
          <Text style={styles.diagTitle}>Diagnostics</Text>
          <Text style={styles.diagCaption}>
            Files contain GPS coordinates; they leave the device only when you share them.
          </Text>

          {loading ? (
            <Text style={styles.diagEmptyText}>Loading…</Text>
          ) : entries.length === 0 ? (
            <Text style={styles.diagEmptyText}>No diagnostic files yet.</Text>
          ) : (
            <FlatList
              data={entries}
              keyExtractor={(item) => item.uri}
              style={styles.diagList}
              renderItem={({ item }) => (
                <View style={styles.diagRow}>
                  <View style={styles.diagRowText}>
                    <Text style={styles.diagRowName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.diagRowMeta}>
                      {formatFileDate(item.modifiedAt)} · {formatFileSize(item.sizeBytes)}
                    </Text>
                  </View>
                  <Pressable style={styles.diagIconButton} onPress={() => handleShare(item.uri)}>
                    <Text style={styles.diagIconButtonText}>Share</Text>
                  </Pressable>
                  <Pressable style={styles.diagIconButtonDanger} onPress={() => handleDelete(item)}>
                    <Text style={styles.diagIconButtonDangerText}>Delete</Text>
                  </Pressable>
                </View>
              )}
            />
          )}

          <Pressable
            style={styles.diagShareAllButton}
            onPress={handleShareAll}
            disabled={sharingAll || entries.length === 0}
          >
            <Text style={styles.diagShareAllButtonText}>
              {sharingAll ? 'Preparing…' : 'Share all'}
            </Text>
          </Pressable>

          <Pressable style={styles.closeButton} onPress={onClose}>
            <Text style={styles.closeButtonText}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function WaypointRow({ pin, onPress }: { pin: Pin; onPress: () => void }) {
  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={[styles.accentBar, { backgroundColor: pin.color }]} />

      {pin.photoUri ? (
        <Image source={{ uri: pin.photoUri }} style={styles.thumb} resizeMode="cover" />
      ) : (
        <View style={styles.thumbPlaceholder}>
          <View style={[styles.thumbPlaceholderDot, { backgroundColor: pin.color }]} />
        </View>
      )}

      <View style={styles.rowText}>
        <Text style={styles.label} numberOfLines={1}>
          {pin.label || 'Waypoint'}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {formatMeta(pin)}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#121212',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#3a3226',
  },
  headerTitle: {
    color: COLORS.gold,
    fontSize: 22,
    fontWeight: '700',
  },
  headerCount: {
    color: '#999',
    fontSize: 13,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  diagnosticsButton: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#3a3226',
  },
  diagnosticsButtonText: {
    color: COLORS.gold,
    fontSize: 12,
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a1a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#3a3226',
    marginBottom: 10,
    overflow: 'hidden',
  },
  accentBar: {
    width: 4,
    alignSelf: 'stretch',
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: 10,
    margin: 10,
    backgroundColor: '#000',
  },
  thumbPlaceholder: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: 10,
    margin: 10,
    backgroundColor: '#232323',
    borderWidth: 1,
    borderColor: '#3a3226',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbPlaceholderDot: {
    width: 16,
    height: 16,
    borderRadius: 3,
    transform: [{ rotate: '45deg' }],
  },
  rowText: {
    flex: 1,
    paddingRight: 14,
    paddingVertical: 12,
  },
  label: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 4,
  },
  meta: {
    color: '#999',
    fontSize: 12,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  emptyStateTitle: {
    color: COLORS.gold,
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 6,
  },
  emptyStateBody: {
    color: '#ccc',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  closeButton: {
    marginTop: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  closeButtonText: {
    color: '#999',
    fontSize: 14,
  },
  diagOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  diagBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  diagSheet: {
    backgroundColor: '#1a1a1a',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: '#3a3226',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    maxHeight: '85%',
  },
  diagTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.gold,
    marginBottom: 6,
  },
  diagCaption: {
    color: '#999',
    fontSize: 12,
    lineHeight: 16,
    marginBottom: 16,
  },
  diagEmptyText: {
    color: '#999',
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 24,
  },
  diagList: {
    maxHeight: 360,
  },
  diagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1f1f1f',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#3a3226',
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 8,
    gap: 8,
  },
  diagRowText: {
    flex: 1,
  },
  diagRowName: {
    color: '#eee',
    fontSize: 13,
    fontWeight: '600',
  },
  diagRowMeta: {
    color: '#999',
    fontSize: 11,
    marginTop: 2,
  },
  diagIconButton: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E8C266',
  },
  diagIconButtonText: {
    color: '#E8C266',
    fontSize: 12,
    fontWeight: '600',
  },
  diagIconButtonDanger: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#3a1f1f',
  },
  diagIconButtonDangerText: {
    color: '#e06c6c',
    fontSize: 12,
    fontWeight: '600',
  },
  diagShareAllButton: {
    marginTop: 12,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E8C266',
    alignItems: 'center',
  },
  diagShareAllButtonText: {
    color: '#E8C266',
    fontWeight: '600',
    fontSize: 15,
  },
});
