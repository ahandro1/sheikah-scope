/**
 * Integration wiring: connects the ScopeScreen UI (built against stubs) to the
 * real ray-cast engine, elevation service, pin store, and field diagnostics.
 */
import React, { useCallback } from 'react';
import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Updates from 'expo-updates';

import ScopeScreen, { type ScopeMark, type ResolvedTarget, type TargetResolver } from '../screens/ScopeScreen';
import { TerrariumElevationService, type TileDisk } from './elevation';
import { raycastWithConfidence } from './raycast';
import { usePins, DEFAULT_PIN_COLOR } from '../store/pins';
import { useActiveBasemap } from './basemaps';
import { useIsOffline } from './network';
import { useCalibration } from './calibration';
import { useHeadingDisplayMode } from './settings';
import { writeDiagnostic } from './diagnostics';
import { getSensorWindow } from './sensors';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg = require('../../package.json') as { version?: string };

/**
 * Reads Terrarium tiles previously saved by offline region downloads
 * (tileStore.ts writes them to Paths.document/terrain/{z}/{x}/{y}.png).
 * Disk is consulted before the network, so ray-casts work offline inside
 * downloaded regions.
 */
const terrainDisk: TileDisk = {
  async read(z, x, y) {
    try {
      const file = new File(Paths.document, 'terrain', String(z), String(x), `${y}.png`);
      if (!file.exists) return null;
      return await file.bytes();
    } catch {
      return null;
    }
  },
};

const elevationService = new TerrariumElevationService({ disk: terrainDisk });

// Minimum perturbation cone used for the confidence cast, regardless of
// measured sensor spread — a perfectly steady hand still has real compass
// and pitch-sensor noise (see AGENTS.md sensor research), so the range shown
// is never falsely tight.
const MIN_HEADING_SPREAD_DEG = 3;
const MIN_PITCH_SPREAD_DEG = 0.4;

const resolveTarget: TargetResolver = async (s, spreads): Promise<ResolvedTarget | null> => {
  const headingSpreadDeg = Math.max(MIN_HEADING_SPREAD_DEG, spreads?.headingSpreadDeg ?? 0);
  const pitchSpreadDeg = Math.max(MIN_PITCH_SPREAD_DEG, spreads?.pitchSpreadDeg ?? 0);

  const result = await raycastWithConfidence(
    { lat: s.lat, lon: s.lon, headingDeg: s.headingDeg, pitchDeg: s.pitchDeg },
    elevationService,
    { headingSpreadDeg, pitchSpreadDeg },
  );
  if (!result) return null;

  return {
    lat: result.hit.lat,
    lon: result.hit.lon,
    distanceM: result.hit.distanceM,
    elevationM: result.hit.elevationM,
    distanceLowM: result.distanceLowM,
    distanceHighM: result.distanceHighM,
    confidence: result.confidence,
    openEnded: result.openEnded,
  };
};

export default function WiredScopeScreen() {
  const { pins, addPin } = usePins();
  const { basemap } = useActiveBasemap();
  const offline = useIsOffline();
  const calibration = useCalibration();
  const { mode: headingDisplayMode } = useHeadingDisplayMode();

  const onMark = useCallback(
    (mark: ScopeMark) => {
      // No terrain hit (aiming at sky / no elevation data) — nothing to pin.
      // The scope UI already shows the no-target state.
      if (!mark.target) return;
      const target = mark.target;

      void addPin({
        lat: target.lat,
        lon: target.lon,
        elevationM: target.elevationM,
        distanceM: target.distanceM,
        headingUsed: mark.sensors.headingDeg,
        pitchUsed: mark.sensors.pitchDeg,
        photoUri: mark.photoUri,
        label: `Waypoint ${pins.length + 1}`,
        color: DEFAULT_PIN_COLOR,
        // Origin = observer's own position at mark time — needed for manual
        // range mode and "report inaccurate pin" error-split diagnostics.
        originLat: mark.sensors.lat,
        originLon: mark.sensors.lon,
        confidence: target.confidence ?? null,
        distanceLowM: target.distanceLowM ?? null,
        distanceHighM: target.distanceHighM ?? null,
      }).then((pin) => {
        void writeDiagnostic({
          kind: 'mark',
          id: pin.id,
          createdAt: mark.capturedAt,
          appVersion: pkg.version ?? null,
          updateId: Updates.updateId ?? null,
          device: { model: null, os: Platform.OS },
          location: {
            lat: mark.sensors.lat,
            lon: mark.sensors.lon,
            accuracyM: mark.sensors.locationAccuracyM,
          },
          calibrationOffsetDeg: calibration.offsetDeg,
          headingDisplayMode,
          shot: {
            headingDeg: mark.sensors.headingDeg,
            pitchDeg: mark.sensors.pitchDeg,
            headingAccuracy: mark.sensors.headingAccuracy,
            headingSpreadDeg: mark.sensors.headingSpreadDeg,
            pitchSpreadDeg: mark.sensors.pitchSpreadDeg,
            steadiness: mark.sensors.steadiness,
            sampleCount: mark.sensors.sampleCount,
          },
          sensorWindow: getSensorWindow(),
          raycast: {
            nominalDistanceM: target.distanceM,
            nominalElevationM: target.elevationM,
            distanceLowM: target.distanceLowM ?? null,
            distanceHighM: target.distanceHighM ?? null,
            confidence: target.confidence ?? null,
            openEnded: target.openEnded ?? false,
          },
          pin: {
            id: pin.id,
            lat: pin.lat,
            lon: pin.lon,
            distanceM: pin.distanceM,
            headingUsed: pin.headingUsed,
            pitchUsed: pin.pitchUsed,
          },
          basemapId: basemap.id,
          offline,
        }).catch((err) => {
          console.warn('[wiring] writeDiagnostic failed', err);
        });
      });
    },
    [addPin, pins.length, basemap.id, offline, calibration.offsetDeg, headingDisplayMode],
  );

  return <ScopeScreen targetResolver={resolveTarget} onMark={onMark} />;
}
