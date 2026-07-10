import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import * as Location from 'expo-location';
import { usePins, Pin } from '../store/pins';
import { useIsOffline } from '../lib/network';
import { COLORS } from '../components/theme';
import {
  buildMap3DHtml,
  Map3DPin,
  MAPLIBRE_VERSION,
} from '../lib/map3dHtml';

// -----------------------------------------------------------------------------
// Message protocol (WebView -> RN). Every message is a JSON string:
//   { type: 'ready' }
//   { type: 'pinTap', id: string }
//   { type: 'error', message: string }
// -----------------------------------------------------------------------------
type WebMessage =
  | { type: 'ready' }
  | { type: 'pinTap'; id: string }
  | { type: 'error'; message: string };

const BASE_ATTRIBUTION = 'Terrain: Mapzen/AWS';

// Pitch used by the 2D/3D toggle.
const PITCH_3D = 65;
const PITCH_2D = 0;

function toMap3DPin(p: Pin): Map3DPin {
  return {
    id: p.id,
    lat: p.lat,
    lon: p.lon,
    color: p.color,
    label: p.label,
    elevationM: p.elevationM,
    distanceM: p.distanceM,
  };
}

function fmtMeters(m: number | null): string | null {
  if (m === null || isNaN(m)) return null;
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m)} m`;
}

// Base layers draped over the 3D terrain. 'terrain' is the flat vector style
// with computed hillshading; the raster options wrap real map imagery over the
// terrain mesh (contour lines bending over ridges).
interface LayerOption {
  id: 'terrain' | 'opentopo' | 'usgs-topo' | 'usgs-imagery';
  label: string;
  attribution: string;
}
const LAYER_OPTIONS: LayerOption[] = [
  {
    id: 'terrain',
    label: 'Terrain',
    attribution: `© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors | ${BASE_ATTRIBUTION}`,
  },
  {
    id: 'opentopo',
    label: 'Topo',
    attribution: `© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA) | ${BASE_ATTRIBUTION}`,
  },
  {
    id: 'usgs-topo',
    label: 'USGS',
    attribution: `USGS, The National Map | ${BASE_ATTRIBUTION}`,
  },
  {
    id: 'usgs-imagery',
    label: 'Satellite',
    attribution: `USGS, The National Map | ${BASE_ATTRIBUTION}`,
  },
];

export default function Map3DScreen() {
  const { pins } = usePins();
  const offline = useIsOffline();

  const webViewRef = useRef<WebView>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [is3D, setIs3D] = useState(true);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);

  const map3dPins = useMemo(() => pins.map(toMap3DPin), [pins]);

  // Build the initial HTML only once per mount. Subsequent pin changes are
  // pushed live via injectJavaScript so the map/terrain never reloads.
  const initialHtml = useMemo(
    () => buildMap3DHtml({ pins: map3dPins, center: null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Push pin updates into the page whenever the list changes (after first load).
  const readyRef = useRef(false);
  const pushPins = useCallback(() => {
    if (!readyRef.current || !webViewRef.current) return;
    const payload = JSON.stringify(map3dPins);
    webViewRef.current.injectJavaScript(
      `window.__setPins && window.__setPins(${payload}); true;`
    );
  }, [map3dPins]);

  React.useEffect(() => {
    pushPins();
  }, [pushPins]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: WebMessage;
      try {
        msg = JSON.parse(event.nativeEvent.data) as WebMessage;
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        readyRef.current = true;
        setLoading(false);
        setErrorBanner(null);
        pushPins();
      } else if (msg.type === 'pinTap') {
        setSelectedPinId(msg.id);
      } else if (msg.type === 'error') {
        setErrorBanner(msg.message);
      }
    },
    [pushPins]
  );

  const togglePitch = useCallback(() => {
    const next = is3D ? PITCH_2D : PITCH_3D;
    setIs3D(!is3D);
    webViewRef.current?.injectJavaScript(
      `window.__easePitch && window.__easePitch(${next}); true;`
    );
  }, [is3D]);

  const resetNorth = useCallback(() => {
    webViewRef.current?.injectJavaScript(
      `window.__resetNorth && window.__resetNorth(); true;`
    );
  }, []);

  const [locating, setLocating] = useState(false);
  const locateMe = useCallback(async () => {
    if (locating) return;
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      const pos =
        (await Location.getLastKnownPositionAsync()) ??
        (await Location.getCurrentPositionAsync({}));
      if (!pos) return;
      const { latitude, longitude } = pos.coords;
      webViewRef.current?.injectJavaScript(
        `window.__setUser && window.__setUser(${longitude}, ${latitude}, true); true;`
      );
    } catch {
      // Location unavailable; ignore.
    } finally {
      setLocating(false);
    }
  }, [locating]);

  const [activeLayer, setActiveLayer] = useState<LayerOption['id']>('terrain');
  const selectLayer = useCallback((id: LayerOption['id']) => {
    setActiveLayer(id);
    webViewRef.current?.injectJavaScript(
      `window.__setBaseLayer && window.__setBaseLayer(${JSON.stringify(id)}); true;`
    );
  }, []);
  const attribution =
    LAYER_OPTIONS.find((o) => o.id === activeLayer)?.attribution ?? BASE_ATTRIBUTION;

  const selectedPin = useMemo(
    () => pins.find((p) => p.id === selectedPinId) ?? null,
    [pins, selectedPinId]
  );

  // Offline: this screen fundamentally needs remote tiles + CDN scripts.
  if (offline) {
    return (
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <View style={styles.centerState}>
          <Text style={styles.stateTitle}>3D view needs a connection</Text>
          <Text style={styles.stateBody}>
            The 3D topographic map streams terrain and map tiles from the
            internet. Reconnect to explore your waypoints in relief.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <WebView
        ref={webViewRef}
        source={{ html: initialHtml, baseUrl: 'https://localhost' }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        onMessage={onMessage}
        onError={(e) =>
          setErrorBanner(e.nativeEvent.description || 'WebView failed to load')
        }
        style={styles.webview}
        // Transparent so the dark root shows during first paint.
        containerStyle={styles.webviewContainer}
      />

      {/* Error banner */}
      {errorBanner ? (
        <View style={styles.banner} pointerEvents="box-none">
          <Text style={styles.bannerText} numberOfLines={2}>
            {errorBanner}
          </Text>
        </View>
      ) : null}

      {/* Loading overlay */}
      {loading ? (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator color={COLORS.cyan} size="large" />
          <Text style={styles.loadingText}>Rendering terrain…</Text>
        </View>
      ) : null}

      {/* Empty-state hint when there are no pins to frame */}
      {!loading && pins.length === 0 ? (
        <View style={styles.emptyHint} pointerEvents="none">
          <Text style={styles.emptyHintText}>
            No waypoints yet — mark some in the Scope tab to see them rise from
            the terrain here.
          </Text>
        </View>
      ) : null}

      {/* Right-side control stack */}
      <View style={styles.controls} pointerEvents="box-none">
        <Pressable style={styles.ctrlBtn} onPress={togglePitch} hitSlop={6}>
          <Text style={styles.ctrlBtnText}>{is3D ? '2D' : '3D'}</Text>
        </Pressable>
        <Pressable style={styles.ctrlBtn} onPress={resetNorth} hitSlop={6}>
          <Text style={styles.ctrlBtnText}>N</Text>
        </Pressable>
        <Pressable style={styles.ctrlBtn} onPress={locateMe} hitSlop={6}>
          <Text style={styles.ctrlBtnText}>◎</Text>
        </Pressable>
        {/* Layer control — tap a layer to drape it over the 3D terrain. */}
        <View style={styles.layerControl}>
          {LAYER_OPTIONS.map((opt) => (
            <Pressable
              key={opt.id}
              style={opt.id === activeLayer ? styles.layerOptActive : styles.layerOpt}
              onPress={() => selectLayer(opt.id)}
            >
              <Text style={styles.layerOptText}>{opt.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {/* Tapped-pin info card */}
      {selectedPin ? (
        <View style={styles.infoCard}>
          <View style={styles.infoCardHeader}>
            <View
              style={[styles.infoSwatch, { backgroundColor: selectedPin.color }]}
            />
            <Text style={styles.infoLabel} numberOfLines={1}>
              {selectedPin.label || 'Waypoint'}
            </Text>
            <Pressable
              onPress={() => setSelectedPinId(null)}
              hitSlop={10}
              style={styles.infoClose}
            >
              <Text style={styles.infoCloseText}>×</Text>
            </Pressable>
          </View>
          <Text style={styles.infoMeta}>
            {[
              fmtMeters(selectedPin.elevationM)
                ? `Elev ${fmtMeters(selectedPin.elevationM)}`
                : null,
              fmtMeters(selectedPin.distanceM)
                ? `Dist ${fmtMeters(selectedPin.distanceM)}`
                : null,
              `${selectedPin.lat.toFixed(5)}, ${selectedPin.lon.toFixed(5)}`,
            ]
              .filter(Boolean)
              .join('  ·  ')}
          </Text>
        </View>
      ) : null}

      {/* Attribution */}
      <View style={styles.attribution} pointerEvents="none">
        <Text style={styles.attributionText} numberOfLines={1}>
          {attribution}
        </Text>
      </View>
    </SafeAreaView>
  );
}

// Silence "unused" for the version export we surface in report/debug contexts.
void MAPLIBRE_VERSION;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0A1014' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  webviewContainer: { backgroundColor: '#0A1014' },

  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  stateTitle: {
    color: COLORS.gold,
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 10,
    textAlign: 'center',
  },
  stateBody: {
    color: COLORS.textDim,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },

  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(10,16,20,0.85)',
  },
  loadingText: { color: COLORS.textDim, marginTop: 12, fontSize: 13 },

  emptyHint: {
    position: 'absolute',
    top: 72,
    left: 16,
    right: 16,
    backgroundColor: COLORS.panelBg,
    borderColor: COLORS.panelBorder,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
  },
  emptyHintText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },

  banner: {
    position: 'absolute',
    top: 8,
    left: 12,
    right: 12,
    backgroundColor: COLORS.warnBg,
    borderColor: COLORS.warn,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  bannerText: { color: COLORS.textPrimary, fontSize: 12 },

  controls: {
    position: 'absolute',
    right: 12,
    top: '38%',
    alignItems: 'center',
  },
  ctrlBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.panelBg,
    borderColor: COLORS.goldDim,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  ctrlBtnText: { color: COLORS.gold, fontSize: 15, fontWeight: '700' },

  layerControl: {
    backgroundColor: COLORS.panelBg,
    borderColor: COLORS.goldDim,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  layerOpt: {
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  layerOptActive: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    backgroundColor: COLORS.goldDim,
  },
  layerOptText: { color: COLORS.gold, fontSize: 11, fontWeight: '600' },

  infoCard: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 44,
    backgroundColor: COLORS.panelBg,
    borderColor: COLORS.panelBorder,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  infoCardHeader: { flexDirection: 'row', alignItems: 'center' },
  infoSwatch: {
    width: 14,
    height: 14,
    borderRadius: 7,
    marginRight: 8,
    borderColor: '#0A1014',
    borderWidth: 1,
  },
  infoLabel: {
    flex: 1,
    color: COLORS.gold,
    fontSize: 15,
    fontWeight: '700',
  },
  infoClose: { paddingHorizontal: 4 },
  infoCloseText: { color: COLORS.textDim, fontSize: 20, lineHeight: 20 },
  infoMeta: { color: COLORS.textDim, fontSize: 12, marginTop: 6 },

  attribution: {
    position: 'absolute',
    bottom: 4,
    left: 8,
    right: 8,
  },
  attributionText: {
    color: 'rgba(234,246,246,0.45)',
    fontSize: 9,
    textAlign: 'center',
  },
});
