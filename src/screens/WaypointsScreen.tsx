import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, FlatList, Image, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePins, type Pin } from '../store/pins';
import { COLORS } from '../components/theme';
import PinDetailScreen from './PinDetailScreen';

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

  const renderItem = useCallback(
    ({ item }: { item: Pin }) => <WaypointRow pin={item} onPress={() => openPin(item.id)} />,
    [openPin]
  );

  const showEmptyState = loaded && pins.length === 0;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Waypoints</Text>
        <Text style={styles.headerCount}>
          {pins.length} {pins.length === 1 ? 'waypoint' : 'waypoints'}
        </Text>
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
      />
    </SafeAreaView>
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
});
