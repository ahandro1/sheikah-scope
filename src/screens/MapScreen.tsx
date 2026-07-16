import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Modal,
  FlatList,
  Platform,
  Alert,
} from 'react-native';
import MapView, {
  Marker,
  UrlTile,
  type Region,
  type LatLng,
  type UserLocationChangeEvent,
} from 'react-native-maps';
import * as Location from 'expo-location';
import { usePins, type Pin } from '../store/pins';
import { BASEMAPS, useActiveBasemap, tileCacheDir, type BasemapProvider } from '../lib/basemaps';
import { useIsOffline } from '../lib/network';
import { useCalibration } from '../lib/calibration';
import PinDetailScreen from './PinDetailScreen';

const GOLD = '#E8C266';

const DEFAULT_REGION: Region = {
  // Fallback region (roughly continental US center) until user location resolves.
  latitude: 39.5,
  longitude: -98.35,
  latitudeDelta: 20,
  longitudeDelta: 20,
};

const TILE_CACHE_MAX_AGE_SECONDS = 90 * 24 * 3600;

export default function MapScreen() {
  const { pins, loaded, updatePin, deletePin } = usePins();
  const { basemap, setBasemapId } = useActiveBasemap();
  const isOffline = useIsOffline();

  const mapRef = useRef<MapView>(null);
  const lastKnownLocation = useRef<LatLng | null>(null);

  const [layersVisible, setLayersVisible] = useState(false);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [adjustingPinId, setAdjustingPinId] = useState<string | null>(null);
  // GPS-app style follow lock: camera stays glued to the user until they pan.
  const [following, setFollowing] = useState(false);

  const selectedPin: Pin | null = pins.find((p) => p.id === selectedPinId) ?? null;

  const handleRecenter = useCallback(async () => {
    // Toggle follow mode. Turning it on jumps close to the user immediately;
    // followsUserLocation then keeps the camera locked until the user pans.
    if (following) {
      setFollowing(false);
      return;
    }
    setFollowing(true);
    try {
      let coords = lastKnownLocation.current;

      if (!coords) {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return;
        const position = await Location.getCurrentPositionAsync({});
        coords = { latitude: position.coords.latitude, longitude: position.coords.longitude };
      }

      mapRef.current?.animateToRegion(
        {
          latitude: coords.latitude,
          longitude: coords.longitude,
          latitudeDelta: 0.005,
          longitudeDelta: 0.005,
        },
        400
      );
    } catch {
      // Location unavailable; silently ignore (e.g. simulator without location set).
    }
  }, [following]);

  const handleUserLocationChange = useCallback((event: UserLocationChangeEvent) => {
    const coordinate = event.nativeEvent.coordinate;
    if (coordinate) {
      lastKnownLocation.current = { latitude: coordinate.latitude, longitude: coordinate.longitude };
    }
  }, []);

  const openPin = useCallback((pinId: string) => {
    setSelectedPinId(pinId);
    setDetailVisible(true);
    setAdjustingPinId(null);
  }, []);

  const closeDetail = useCallback(() => {
    setDetailVisible(false);
    setAdjustingPinId(null);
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

  const handleStartAdjust = useCallback(() => {
    setAdjustingPinId(selectedPinId);
  }, [selectedPinId]);

  const handleStopAdjust = useCallback(() => {
    setAdjustingPinId(null);
    setDetailVisible(true);
  }, []);

  const handleMarkerDragEnd = useCallback(
    (pinId: string, coordinate: LatLng) => {
      updatePin(pinId, { lat: coordinate.latitude, lon: coordinate.longitude });
    },
    [updatePin]
  );

  const { setTarget: setCalibrationTarget } = useCalibration();

  const handleMapLongPress = useCallback(
    (coordinate: LatLng) => {
      if (adjustingPinId !== null) return; // don't interfere with pin dragging
      Alert.alert(
        'Calibrate compass here?',
        'Pick a point you can physically SEE from where you are standing (a peak, tower, building corner). ' +
          'Then go to the Scope tab, aim the reticle at it, and tap Calibrate. ' +
          'This measures and corrects your compass’s error — fully offline.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Set calibration point',
            onPress: () =>
              setCalibrationTarget({ lat: coordinate.latitude, lon: coordinate.longitude }),
          },
        ]
      );
    },
    [adjustingPinId, setCalibrationTarget]
  );

  const showEmptyState = loaded && pins.length === 0;

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={DEFAULT_REGION}
        showsUserLocation
        showsMyLocationButton={false}
        followsUserLocation={following}
        onPanDrag={() => {
          if (following) setFollowing(false);
        }}
        onLongPress={(e) => handleMapLongPress(e.nativeEvent.coordinate)}
        onUserLocationChange={handleUserLocationChange}
        // On iOS this is Apple Maps' base layer being covered by our UrlTile below
        // (shouldReplaceMapContent). We keep default map chrome dark via app-level
        // styling elsewhere; the topo tiles are opaque so the base rarely shows through.
      >
        <UrlTile
          urlTemplate={basemap.urlTemplate}
          // Past the provider's deepest zoom, stretch those tiles instead of
          // showing the empty grid (maximumZ alone stops rendering entirely).
          maximumNativeZ={basemap.maximumZ}
          maximumZ={22}
          tileCachePath={tileCacheDir(basemap.id)}
          tileCacheMaxAge={TILE_CACHE_MAX_AGE_SECONDS}
          // Serve cache/downloads only when there's no internet (with automatic
          // lower-zoom fallback) instead of blanking on failed tile requests.
          offlineMode={isOffline}
          zIndex={-1}
          shouldReplaceMapContent
        />

        {pins.map((pin) => (
          <Marker
            key={pin.id}
            coordinate={{ latitude: pin.lat, longitude: pin.lon }}
            draggable={adjustingPinId === pin.id}
            onPress={() => {
              if (adjustingPinId === null) openPin(pin.id);
            }}
            onDragEnd={(e) => handleMarkerDragEnd(pin.id, e.nativeEvent.coordinate)}
            tracksViewChanges={adjustingPinId === pin.id}
          >
            <PinMarker color={pin.color} highlighted={adjustingPinId === pin.id} />
          </Marker>
        ))}
      </MapView>

      {/* Top-right controls */}
      <View style={styles.topRightControls}>
        <Pressable style={styles.iconButton} onPress={() => setLayersVisible(true)}>
          <Text style={styles.iconButtonText}>≡</Text>
        </Pressable>
        <Pressable
          style={[styles.iconButton, following && styles.iconButtonActive]}
          onPress={handleRecenter}
        >
          <Text style={[styles.iconButtonText, following && styles.iconButtonTextActive]}>◎</Text>
        </Pressable>
      </View>

      {/* Attribution overlay (legally required for OpenTopoMap) */}
      <View style={styles.attributionWrap} pointerEvents="none">
        <Text style={styles.attributionText}>{basemap.attribution}</Text>
      </View>

      {showEmptyState ? (
        <View style={styles.emptyState} pointerEvents="none">
          <Text style={styles.emptyStateTitle}>No waypoints yet</Text>
          <Text style={styles.emptyStateBody}>
            Head to the Scope tab and mark a distant point to drop your first pin here.
          </Text>
        </View>
      ) : null}

      <BasemapPickerModal
        visible={layersVisible}
        activeId={basemap.id}
        onSelect={(id) => {
          setBasemapId(id);
          setLayersVisible(false);
        }}
        onClose={() => setLayersVisible(false)}
      />

      <PinDetailScreen
        pin={selectedPin}
        visible={detailVisible || adjustingPinId !== null}
        adjusting={adjustingPinId !== null}
        onClose={closeDetail}
        onRename={handleRename}
        onColorChange={handleColorChange}
        onDelete={handleDelete}
        onStartAdjust={handleStartAdjust}
        onStopAdjust={handleStopAdjust}
        onMovePin={(lat, lon, distanceM) => {
          if (selectedPinId) updatePin(selectedPinId, { lat, lon, distanceM });
        }}
      />
    </View>
  );
}

function PinMarker({ color, highlighted }: { color: string; highlighted: boolean }) {
  return (
    <View style={styles.markerWrap}>
      {highlighted ? <View style={[styles.markerGlow, { borderColor: color }]} /> : null}
      <View style={[styles.markerDiamond, { backgroundColor: color }]} />
      <View style={[styles.markerPoint, { borderTopColor: color }]} />
    </View>
  );
}

interface BasemapGroup {
  groupId: string;
  groupName: string;
  allowsBulkDownload: boolean;
  layers: BasemapProvider[];
}

function groupBasemaps(items: BasemapProvider[]): BasemapGroup[] {
  const groups: BasemapGroup[] = [];
  for (const item of items) {
    let group = groups.find((g) => g.groupId === item.groupId);
    if (!group) {
      group = {
        groupId: item.groupId,
        groupName: item.groupName,
        allowsBulkDownload: item.allowsBulkDownload,
        layers: [],
      };
      groups.push(group);
    }
    group.layers.push(item);
    // A group is "downloadable" only if every layer in it supports bulk download.
    group.allowsBulkDownload = group.allowsBulkDownload && item.allowsBulkDownload;
  }
  return groups;
}

function BasemapPickerModal({
  visible,
  activeId,
  onSelect,
  onClose,
}: {
  visible: boolean;
  activeId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const groups = groupBasemaps(BASEMAPS);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalOverlay} onPress={onClose}>
        <Pressable style={styles.layersSheet} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.layersTitle}>Basemap</Text>
          <FlatList
            data={groups}
            keyExtractor={(group) => group.groupId}
            renderItem={({ item: group }) => (
              <BasemapGroupSection
                group={group}
                activeId={activeId}
                onSelect={onSelect}
              />
            )}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function BasemapGroupSection({
  group,
  activeId,
  onSelect,
}: {
  group: BasemapGroup;
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <View style={styles.groupSection}>
      <View style={styles.groupHeaderRow}>
        <Text style={styles.groupHeaderText}>{group.groupName}</Text>
        {group.allowsBulkDownload ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>downloadable offline</Text>
          </View>
        ) : null}
      </View>
      {group.layers.map((layer) => (
        <BasemapRow
          key={layer.id}
          item={layer}
          active={layer.id === activeId}
          onPress={() => onSelect(layer.id)}
        />
      ))}
    </View>
  );
}

function BasemapRow({
  item,
  active,
  onPress,
}: {
  item: BasemapProvider;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={[styles.layerRow, active && styles.layerRowActive]} onPress={onPress}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.layerName, active && styles.layerNameActive]}>{item.name}</Text>
        <Text style={styles.layerDescription}>{item.description}</Text>
      </View>
      {active ? <Text style={styles.layerCheck}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#121212',
  },
  topRightControls: {
    position: 'absolute',
    top: Platform.select({ ios: 60, default: 20 }),
    right: 16,
    gap: 10,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#1a1a1ae6',
    borderWidth: 1,
    borderColor: '#3a3226',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButtonText: {
    color: GOLD,
    fontSize: 20,
  },
  iconButtonActive: {
    backgroundColor: GOLD,
    borderColor: GOLD,
  },
  iconButtonTextActive: {
    color: '#1a1a1a',
  },
  attributionWrap: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    backgroundColor: '#00000099',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    maxWidth: '70%',
  },
  attributionText: {
    color: '#ccc',
    fontSize: 9,
  },
  emptyState: {
    position: 'absolute',
    top: '40%',
    left: 32,
    right: 32,
    alignItems: 'center',
    backgroundColor: '#1a1a1ae6',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#3a3226',
    paddingVertical: 20,
    paddingHorizontal: 18,
  },
  emptyStateTitle: {
    color: GOLD,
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
  markerWrap: {
    width: 34,
    height: 44,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  markerGlow: {
    position: 'absolute',
    top: -4,
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 2,
    opacity: 0.6,
  },
  markerDiamond: {
    width: 20,
    height: 20,
    borderRadius: 4,
    transform: [{ rotate: '45deg' }],
    marginTop: 4,
    borderWidth: 1.5,
    borderColor: '#1a1a1a',
  },
  markerPoint: {
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderTopWidth: 10,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    marginTop: -2,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  layersSheet: {
    backgroundColor: '#1a1a1a',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: '#3a3226',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    maxHeight: '60%',
  },
  layersTitle: {
    color: GOLD,
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
  },
  groupSection: {
    marginBottom: 8,
  },
  groupHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 14,
    paddingBottom: 6,
  },
  groupHeaderText: {
    color: '#8a8a8a',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingLeft: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#333',
  },
  layerRowActive: {
    opacity: 1,
  },
  layerName: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 4,
  },
  layerNameActive: {
    color: GOLD,
  },
  layerDescription: {
    color: '#999',
    fontSize: 12,
    lineHeight: 16,
  },
  layerCheck: {
    color: GOLD,
    fontSize: 18,
    marginLeft: 8,
  },
  badge: {
    backgroundColor: '#2a3a2a',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  badgeText: {
    color: '#8fd18f',
    fontSize: 9,
    fontWeight: '600',
  },
});
