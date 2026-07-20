import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Animated,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useScopeSensors, useRawSensorDebug, computeShotSolution } from '../lib/sensors';
import Reticle from '../components/Reticle';
import TopHud from '../components/TopHud';
import ShutterButton from '../components/ShutterButton';
import TargetReadout from '../components/TargetReadout';
import SensorDebugPanel from '../components/SensorDebugPanel';
import { COLORS } from '../components/theme';
import { useHeadingDisplayMode, usePitchTrim } from '../lib/settings';
import {
  useCalibration,
  applyOffset,
  signedDeltaDeg,
  MIN_CALIBRATION_DISTANCE_M,
} from '../lib/calibration';
import { haversineDistanceM, initialBearingDeg } from '../lib/geo';

// -----------------------------------------------------------------------------
// TargetResolver abstraction
// -----------------------------------------------------------------------------
export interface ResolvedTarget {
  lat: number;
  lon: number;
  distanceM: number;
  elevationM: number;
  // Additive confidence fields (see lib/raycast raycastWithConfidence) — a
  // resolver that doesn't compute these can omit them; the UI degrades to the
  // plain single-distance readout.
  distanceLowM?: number;
  distanceHighM?: number;
  confidence?: 'high' | 'medium' | 'low';
  openEnded?: boolean;
}

export type TargetResolver = (
  s: {
    lat: number;
    lon: number;
    headingDeg: number;
    pitchDeg: number;
  },
  spreads?: { headingSpreadDeg: number; pitchSpreadDeg: number }
) => Promise<ResolvedTarget | null>;

// TODO(integration): wire real raycast + elevation service here.
// Another agent owns the real raycast module (src/lib/raycast.ts) — do NOT import
// from it here. This stub always resolves null (as if aiming at the sky) after a
// short delay, purely so the polling/UI plumbing below has something to call.
const defaultTargetResolver: TargetResolver = (_s) =>
  new Promise((resolve) => {
    setTimeout(() => resolve(null), 100);
  });

// -----------------------------------------------------------------------------
// onMark callback contract
// -----------------------------------------------------------------------------
export interface ScopeMark {
  photoUri: string;
  capturedAt: number;
  sensors: {
    lat: number;
    lon: number;
    headingDeg: number;
    pitchDeg: number;
    headingAccuracy: number | null;
    // Additive fields from the settle-capture shot solution (see lib/sensors
    // computeShotSolution) — the wiring integrator can use these to size
    // uncertainty ranges / decide whether to prompt a retake. Existing
    // consumers that ignore them are unaffected.
    headingSpreadDeg: number;
    pitchSpreadDeg: number;
    steadiness: 'steady' | 'ok' | 'unstable';
    sampleCount: number;
    // pitchDeg above is the value USED (raw + trim). These record the split for
    // diagnostics: pitchRawDeg is the uncorrected sensor pitch, pitchTrimDeg the
    // horizon-calibration correction that was applied.
    pitchRawDeg?: number;
    pitchTrimDeg?: number;
    /** GPS horizontal accuracy at mark time, meters (for field diagnostics). */
    locationAccuracyM: number | null;
  };
  target: ResolvedTarget | null;
}

// TODO(integration): connect to pin store. Default implementation just logs and
// shows a brief on-screen confirmation.
function defaultOnMark(mark: ScopeMark) {
  console.log('[ScopeScreen] Marked!', mark);
}

const TARGET_POLL_INTERVAL_MS = 800;
const STEADINESS_POLL_INTERVAL_MS = 250; // ~4Hz — cheap, computeShotSolution just scans the ring buffer
const SETTLE_CAPTURE_MS = 400;
// Heading accuracy considered "bad": raw -1 is invalid per Apple docs; Expo may
// also quantize to 0-3, where lower is worse. Treat <=1 (or invalid -1) as bad.
// This is a conservative, clearly-commented interpretation — real semantics are
// to be confirmed empirically on-device via the debug panel.
function isAccuracyBad(accuracy: number | null): boolean {
  if (accuracy === null) return true;
  if (accuracy < 0) return true; // invalid
  if (accuracy <= 1) return true; // low/none on the 0-3 Expo quantized scale
  return false;
}

interface ScopeScreenProps {
  targetResolver?: TargetResolver;
  onMark?: (mark: ScopeMark) => void;
}

export default function ScopeScreen({
  targetResolver = defaultTargetResolver,
  onMark = defaultOnMark,
}: ScopeScreenProps) {
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [screenFocused, setScreenFocused] = useState(true); // this screen is always "active" while mounted
  const [debugVisible, setDebugVisible] = useState(false);
  const [target, setTarget] = useState<ResolvedTarget | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [markedVisible, setMarkedVisible] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [steadiness, setSteadiness] = useState<'steady' | 'ok' | 'unstable' | null>(null);
  const [settling, setSettling] = useState(false);

  const cameraRef = useRef<CameraView>(null);
  const inFlightRef = useRef(false);
  const markedAnim = useRef(new Animated.Value(0)).current;

  const sensors = useScopeSensors(screenFocused);
  const rawDebug = useRawSensorDebug(screenFocused && debugVisible);
  const { mode: headingDisplayMode, toggleMode: toggleHeadingDisplayMode } =
    useHeadingDisplayMode();

  // Landmark calibration: offset is applied to every heading read below (HUD,
  // live raycast poll, and the shutter snapshot). sensors.headingDeg stays raw
  // so recalibrating never compounds a previous offset.
  const calibration = useCalibration();
  const calOffsetRef = useRef(0);
  useEffect(() => {
    calOffsetRef.current = calibration.offsetDeg;
  }, [calibration.offsetDeg]);

  // Pitch trim ("level to horizon" calibration): a constant correction ADDED to
  // the raw sensor pitch before ray-casting/display, cancelling a systematic
  // downward bias that otherwise lands level aims far too close. Kept in a ref
  // so the poll/shutter read the current value without re-subscribing.
  const { pitchTrimDeg, setPitchTrim, clearPitchTrim } = usePitchTrim();
  const pitchTrimRef = useRef(0);
  useEffect(() => {
    pitchTrimRef.current = pitchTrimDeg;
  }, [pitchTrimDeg]);

  const correctedPitchDeg =
    sensors.pitchDeg !== null ? sensors.pitchDeg + pitchTrimDeg : null;
  // Within ~1.5° of the horizon a terrain ray grazes flat ground for kilometers
  // before touching down — tiny pitch wobble swings the hit distance wildly.
  const isGrazing =
    correctedPitchDeg !== null && Math.abs(correctedPitchDeg) < 1.5 && target !== null;

  // Keep latest sensor snapshot in a ref so the shutter handler and poll loop
  // can read current values without re-subscribing.
  const sensorsRef = useRef(sensors);
  useEffect(() => {
    sensorsRef.current = sensors;
  }, [sensors]);

  // Throttled target polling (~800ms), skip if previous call still in flight.
  useEffect(() => {
    if (!screenFocused) return;
    const interval = setInterval(async () => {
      if (inFlightRef.current) return;
      const s = sensorsRef.current;
      if (s.location === null || s.headingDeg === null || s.pitchDeg === null) {
        setTarget(null);
        return;
      }
      inFlightRef.current = true;
      setTargetLoading(true);
      try {
        // Live preview keeps using the instantaneous reading (cheap, responsive),
        // but also passes the currently-measured spread so a resolver that wants
        // to size a preview uncertainty band can, without waiting for a shot.
        const liveSolution = computeShotSolution();
        const result = await targetResolver(
          {
            lat: s.location.lat,
            lon: s.location.lon,
            headingDeg: applyOffset(s.headingDeg, calOffsetRef.current),
            pitchDeg: s.pitchDeg + pitchTrimRef.current,
          },
          { headingSpreadDeg: liveSolution.headingSpreadDeg, pitchSpreadDeg: liveSolution.pitchSpreadDeg }
        );
        setTarget(result);
      } catch (err) {
        console.warn('[ScopeScreen] targetResolver error', err);
        setTarget(null);
      } finally {
        inFlightRef.current = false;
        setTargetLoading(false);
      }
    }, TARGET_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [screenFocused, targetResolver]);

  // Steadiness dot: cheap poll (just scans the ring buffer, no I/O) so the HUD
  // reflects hand-wobble in near-real-time without waiting for a shot.
  useEffect(() => {
    if (!screenFocused) {
      setSteadiness(null);
      return;
    }
    const interval = setInterval(() => {
      setSteadiness(computeShotSolution().steadiness);
    }, STEADINESS_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [screenFocused]);

  const handleHeadingLongPress = useCallback(() => {
    setDebugVisible((v) => !v);
  }, []);

  const handleCalibrate = useCallback(() => {
    const s = sensorsRef.current;
    const target = calibration.target;
    if (!target) return;
    if (s.location === null || s.headingDeg === null) {
      Alert.alert('No fix yet', 'Waiting for GPS and compass readings — try again in a moment.');
      return;
    }
    const dist = haversineDistanceM(s.location.lat, s.location.lon, target.lat, target.lon);
    if (dist < MIN_CALIBRATION_DISTANCE_M) {
      Alert.alert(
        'Too close',
        `The calibration point is only ${Math.round(dist)} m away. GPS position error makes nearby points unreliable — pick something at least ${MIN_CALIBRATION_DISTANCE_M} m away that you can still see.`
      );
      return;
    }
    const expected = initialBearingDeg(s.location.lat, s.location.lon, target.lat, target.lon);
    // s.headingDeg is the RAW sensor value, so this replaces (never compounds) an old offset.
    const offset = signedDeltaDeg(expected - s.headingDeg);
    const commit = () => {
      calibration.commitOffset(offset);
      Alert.alert(
        'Compass calibrated',
        `Correction of ${offset >= 0 ? '+' : ''}${offset.toFixed(1)}° applied to all readings. Tap the CAL chip on the HUD to clear it.`
      );
    };
    if (Math.abs(offset) > 45) {
      Alert.alert(
        'Large correction',
        `This would correct your compass by ${offset.toFixed(0)}° — that usually means the reticle wasn't on the chosen point. Apply anyway?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Apply', onPress: commit },
        ]
      );
      return;
    }
    commit();
  }, [calibration]);

  const handleLevelHorizon = useCallback(() => {
    // Aim at the true horizon, tap: choose the trim so the corrected pitch reads
    // 0 there. computeShotSolution().pitchDeg is the RAW (untrimmed) median.
    const solution = computeShotSolution();
    if (solution.pitchDeg === null) {
      Alert.alert('No pitch yet', 'Waiting for motion sensor — try again in a moment.');
      return;
    }
    const rawPitch = solution.pitchDeg;
    const newTrim = -rawPitch;
    const apply = () => {
      setPitchTrim(newTrim);
      Alert.alert(
        'Horizon set',
        `Pitch corrected by ${newTrim >= 0 ? '+' : ''}${newTrim.toFixed(1)}°. Aiming level now reads 0°. Tap the TRIM chip to clear it.`
      );
    };
    if (solution.steadiness === 'unstable') {
      Alert.alert(
        'Hold steadier',
        'The phone was moving while leveling. Hold it steady on the horizon and tap again.',
        [{ text: 'OK' }]
      );
      return;
    }
    if (Math.abs(rawPitch) > 30) {
      Alert.alert(
        'Large correction',
        `That would trim pitch by ${newTrim.toFixed(0)}° — make sure the reticle is on the true horizon (not the ground or sky). Apply anyway?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Apply', onPress: apply },
        ]
      );
      return;
    }
    apply();
  }, [setPitchTrim]);

  const showMarkedConfirmation = useCallback(() => {
    setMarkedVisible(true);
    markedAnim.setValue(0);
    Animated.sequence([
      Animated.timing(markedAnim, { toValue: 1, duration: 150, useNativeDriver: true }),
      Animated.delay(650),
      Animated.timing(markedAnim, { toValue: 0, duration: 250, useNativeDriver: true }),
    ]).start(() => setMarkedVisible(false));
  }, [markedAnim]);

  const handleShutterPress = useCallback(async () => {
    if (!cameraRef.current || !cameraReady) return;

    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7 });
      const capturedAt = Date.now();

      // Settle capture: hand wobble + the pitch EMA's lag make a single
      // instantaneous reading unrepresentative of where the phone was
      // actually pointed. Briefly show a "hold steady…" hint while the ring
      // buffer keeps accumulating samples, then derive a robust estimate
      // (circular median heading, median raw pitch) from the trailing window
      // via computeShotSolution — used for BOTH the final resolver call and
      // the recorded snapshot.
      setSettling(true);
      await new Promise((resolve) => setTimeout(resolve, SETTLE_CAPTURE_MS));
      setSettling(false);

      const solution = computeShotSolution();
      const s = sensorsRef.current;
      const resolvedHeadingDeg = solution.headingDeg ?? s.headingDeg;
      const rawPitchDeg = solution.pitchDeg ?? s.pitchDeg;
      // Pitch actually used = raw sensor pitch + horizon-calibration trim.
      const resolvedPitchDeg = rawPitchDeg !== null ? rawPitchDeg + pitchTrimRef.current : null;

      // Snapshot sensor values from the settled solution (calibration-corrected
      // heading; horizon-trimmed pitch — pitchDeg is the value actually used).
      const snapshotSensors = {
        lat: s.location?.lat ?? 0,
        lon: s.location?.lon ?? 0,
        headingDeg: applyOffset(resolvedHeadingDeg ?? 0, calOffsetRef.current),
        pitchDeg: resolvedPitchDeg ?? 0,
        pitchRawDeg: rawPitchDeg ?? 0,
        pitchTrimDeg: pitchTrimRef.current,
        headingAccuracy: s.headingAccuracy,
        headingSpreadDeg: solution.headingSpreadDeg,
        pitchSpreadDeg: solution.pitchSpreadDeg,
        steadiness: solution.steadiness,
        sampleCount: solution.sampleCount,
        locationAccuracyM: s.location?.accuracyM ?? null,
      };

      // One more resolver call for the final answer, using the same settled solution.
      let finalTarget: ResolvedTarget | null = null;
      if (s.location !== null && resolvedHeadingDeg !== null && resolvedPitchDeg !== null) {
        try {
          finalTarget = await targetResolver(
            {
              lat: s.location.lat,
              lon: s.location.lon,
              headingDeg: applyOffset(resolvedHeadingDeg, calOffsetRef.current),
              pitchDeg: resolvedPitchDeg,
            },
            { headingSpreadDeg: solution.headingSpreadDeg, pitchSpreadDeg: solution.pitchSpreadDeg }
          );
        } catch (err) {
          console.warn('[ScopeScreen] final targetResolver error', err);
        }
      }

      onMark({
        photoUri: photo.uri,
        capturedAt,
        sensors: snapshotSensors,
        target: finalTarget,
      });

      showMarkedConfirmation();
    } catch (err) {
      console.warn('[ScopeScreen] takePictureAsync failed', err);
      setSettling(false);
    }
  }, [cameraReady, onMark, targetResolver, showMarkedConfirmation]);

  useEffect(() => {
    return () => setScreenFocused(false);
  }, []);

  // ---------------------------------------------------------------------------
  // Camera permission gating
  // ---------------------------------------------------------------------------
  if (!cameraPermission) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={COLORS.cyan} />
      </View>
    );
  }

  if (!cameraPermission.granted) {
    return (
      <View style={styles.centered}>
        <Text style={styles.permissionTitle}>Sheikah Scope needs your camera</Text>
        <Text style={styles.permissionBody}>
          Aim the scope at landmarks to mark waypoints. We only use the camera
          while this screen is open.
        </Text>
        <Pressable style={styles.permissionButton} onPress={requestCameraPermission}>
          <Text style={styles.permissionButtonText}>Grant Camera Access</Text>
        </Pressable>
      </View>
    );
  }

  const accuracyBad = isAccuracyBad(sensors.headingAccuracy);

  return (
    <View style={styles.container}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing="back"
        onCameraReady={() => setCameraReady(true)}
      />

      {/* Dark scrim to help HUD legibility over bright scenes */}
      <View style={styles.scrim} pointerEvents="none" />

      <TopHud
        headingDeg={
          headingDisplayMode === 'magnetic'
            ? sensors.magHeadingDeg !== null
              ? applyOffset(sensors.magHeadingDeg, calibration.offsetDeg)
              : null
            : sensors.headingDeg !== null
              ? applyOffset(sensors.headingDeg, calibration.offsetDeg)
              : null
        }
        headingSource={sensors.headingSource}
        displayMode={headingDisplayMode}
        onToggleDisplayMode={toggleHeadingDisplayMode}
        pitchDeg={correctedPitchDeg}
        accuracyBad={accuracyBad}
        steadiness={steadiness}
        calOffsetDeg={calibration.calibratedAt !== null ? calibration.offsetDeg : null}
        onClearCalibration={() => {
          Alert.alert('Clear calibration?', 'Headings go back to the uncorrected compass.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Clear', style: 'destructive', onPress: calibration.clear },
          ]);
        }}
        pitchTrimDeg={pitchTrimDeg}
        onClearPitchTrim={() => {
          Alert.alert('Clear horizon trim?', 'Pitch goes back to the uncorrected sensor value.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Clear', style: 'destructive', onPress: clearPitchTrim },
          ]);
        }}
        onHeadingLongPress={handleHeadingLongPress}
      />

      {calibration.target !== null && (
        <View style={styles.calBanner}>
          <Text style={styles.calBannerText}>
            CALIBRATING — aim the reticle at your chosen point
          </Text>
          <View style={styles.calBannerButtons}>
            <Pressable style={styles.calButton} onPress={handleCalibrate}>
              <Text style={styles.calButtonText}>Calibrate</Text>
            </Pressable>
            <Pressable
              style={styles.calCancelButton}
              onPress={() => calibration.setTarget(null)}
            >
              <Text style={styles.calCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}

      <View style={styles.centerArea} pointerEvents="none">
        <Reticle marked={markedVisible} />
        <TargetReadout
          distanceM={target?.distanceM ?? null}
          loading={targetLoading}
          distanceLowM={target?.distanceLowM ?? null}
          distanceHighM={target?.distanceHighM ?? null}
          confidence={target?.confidence ?? null}
          openEnded={target?.openEnded ?? false}
        />
        {settling && <Text style={styles.settleHint}>hold steady…</Text>}
        {!settling && isGrazing && (
          <Text style={styles.grazingHint}>
            Aim near the horizon — distance readings are unreliable on flat ground
          </Text>
        )}
      </View>

      {/* Level-to-horizon pitch calibration. Hidden while the compass
          calibration banner is up to avoid a cluttered control area. */}
      {calibration.target === null && (
        <Pressable style={styles.levelButton} onPress={handleLevelHorizon}>
          <Text style={styles.levelButtonText}>⊹ Level to horizon</Text>
        </Pressable>
      )}

      <View style={styles.bottomArea}>
        <ShutterButton onPress={handleShutterPress} disabled={!cameraReady} />
      </View>

      {markedVisible && (
        <Animated.View
          style={[
            styles.markedBanner,
            {
              opacity: markedAnim,
              transform: [
                {
                  translateY: markedAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [12, 0],
                  }),
                },
              ],
            },
          ]}
          pointerEvents="none"
        >
          <Text style={styles.markedText}>Marked!</Text>
        </Animated.View>
      )}

      {sensors.permissionGranted === false && (
        <View style={styles.locationWarn} pointerEvents="none">
          <Text style={styles.locationWarnText}>
            Location permission needed for azimuth &amp; targeting
          </Text>
        </View>
      )}

      {debugVisible && (
        <SensorDebugPanel
          raw={rawDebug}
          smoothedHeadingDeg={sensors.headingDeg}
          headingSource={sensors.headingSource}
          smoothedPitchDeg={sensors.pitchDeg}
          onClose={() => setDebugVisible(false)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  centered: {
    flex: 1,
    backgroundColor: '#0a1014',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.08)',
  },
  centerArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomArea: {
    paddingBottom: 48,
    alignItems: 'center',
  },
  levelButton: {
    position: 'absolute',
    bottom: 140,
    alignSelf: 'center',
    backgroundColor: 'rgba(10,16,20,0.8)',
    borderWidth: 1,
    borderColor: COLORS.cyan,
    borderRadius: 16,
    paddingVertical: 7,
    paddingHorizontal: 16,
  },
  levelButtonText: {
    color: COLORS.cyan,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  permissionTitle: {
    color: COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 12,
  },
  permissionBody: {
    color: COLORS.textDim,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
  },
  permissionButton: {
    backgroundColor: COLORS.cyan,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 28,
  },
  permissionButtonText: {
    color: '#0a1014',
    fontWeight: '700',
    fontSize: 15,
  },
  calBanner: {
    position: 'absolute',
    top: 150,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(10,16,20,0.9)',
    borderWidth: 1,
    borderColor: COLORS.gold,
    borderRadius: 12,
    padding: 12,
    alignItems: 'center',
  },
  calBannerText: {
    color: COLORS.gold,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
    textAlign: 'center',
  },
  calBannerButtons: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 10,
  },
  calButton: {
    backgroundColor: COLORS.gold,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 22,
  },
  calButtonText: {
    color: '#0A1014',
    fontWeight: '700',
    fontSize: 13,
  },
  calCancelButton: {
    borderWidth: 1,
    borderColor: COLORS.textDim,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 18,
  },
  calCancelText: {
    color: COLORS.textDim,
    fontSize: 13,
    fontWeight: '600',
  },
  grazingHint: {
    marginTop: 10,
    marginHorizontal: 40,
    textAlign: 'center',
    color: COLORS.gold,
    fontSize: 11,
    backgroundColor: 'rgba(10,16,20,0.75)',
    borderRadius: 6,
    paddingVertical: 4,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  settleHint: {
    marginTop: 10,
    marginHorizontal: 40,
    textAlign: 'center',
    color: COLORS.cyan,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.5,
    backgroundColor: 'rgba(10,16,20,0.75)',
    borderRadius: 6,
    paddingVertical: 4,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  markedBanner: {
    position: 'absolute',
    top: '42%',
    alignSelf: 'center',
    backgroundColor: COLORS.panelBg,
    borderWidth: 1,
    borderColor: COLORS.gold,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 24,
  },
  markedText: {
    color: COLORS.gold,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 1,
  },
  locationWarn: {
    position: 'absolute',
    bottom: 140,
    alignSelf: 'center',
    backgroundColor: COLORS.warnBg,
    borderWidth: 1,
    borderColor: COLORS.warn,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  locationWarnText: {
    color: COLORS.warn,
    fontSize: 12,
    fontWeight: '600',
  },
});
