/**
 * Integration wiring: connects the ScopeScreen UI (built against stubs) to the
 * real ray-cast engine, elevation service, and pin store.
 */
import React, { useCallback } from 'react';
import { File, Paths } from 'expo-file-system';

import ScopeScreen, { type ScopeMark, type TargetResolver } from '../screens/ScopeScreen';
import { TerrariumElevationService, type TileDisk } from './elevation';
import { raycast } from './raycast';
import { usePins, DEFAULT_PIN_COLOR } from '../store/pins';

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

const resolveTarget: TargetResolver = (s) =>
  raycast(
    { lat: s.lat, lon: s.lon, headingDeg: s.headingDeg, pitchDeg: s.pitchDeg },
    elevationService,
  );

export default function WiredScopeScreen() {
  const { pins, addPin } = usePins();

  const onMark = useCallback(
    (mark: ScopeMark) => {
      // No terrain hit (aiming at sky / no elevation data) — nothing to pin.
      // The scope UI already shows the no-target state.
      if (!mark.target) return;

      void addPin({
        lat: mark.target.lat,
        lon: mark.target.lon,
        elevationM: mark.target.elevationM,
        distanceM: mark.target.distanceM,
        headingUsed: mark.sensors.headingDeg,
        pitchUsed: mark.sensors.pitchDeg,
        photoUri: mark.photoUri,
        label: `Waypoint ${pins.length + 1}`,
        color: DEFAULT_PIN_COLOR,
      });
    },
    [addPin, pins.length],
  );

  return <ScopeScreen targetResolver={resolveTarget} onMark={onMark} />;
}
