import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Paths } from 'expo-file-system';

export interface BasemapProvider {
  id: string;
  name: string;
  description: string;
  urlTemplate: string; // react-native-maps UrlTile template
  maximumZ: number;
  attribution: string;
  allowsBulkDownload: boolean; // gates the offline region-download feature
  headers?: Record<string, string>;
  groupId: string;
  groupName: string;
}

// Verified 2026-07-09: OpenStreetMap wiki (wiki.openstreetmap.org/wiki/OpenTopoMap)
// lists OpenTopoMap as "Worldwide, Zoom to 17" under Major features. Using 17 as
// maximumZ (react-native-maps auto-upscales beyond a server's native max anyway).
//
// USGS layers (usgs-topo, usgs-imagery, usgs-imagery-topo, usgs-shaded-relief) are
// all served from the same public-domain National Map ArcGIS tile service, all with
// {z}/{y}/{x} path order (see note on usgs-topo below), all downloadable, all
// verified live via HEAD requests on 2026-07-09.
export const BASEMAPS: BasemapProvider[] = [
  {
    id: 'opentopomap',
    name: 'OpenTopoMap',
    description: 'Worldwide topographic map with contour lines, built from OpenStreetMap + SRTM data.',
    urlTemplate: 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
    maximumZ: 17,
    attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)',
    allowsBulkDownload: false,
    groupId: 'opentopomap',
    groupName: 'OpenTopoMap (worldwide)',
  },
  {
    id: 'usgs-topo',
    name: 'Topo',
    description: 'US Geological Survey historical & current topographic maps. US coverage only.',
    // NOTE: path order is z, y, x on the USGS server. react-native-maps' UrlTile
    // substitutes {x}/{y}/{z} by name wherever they appear in the template, so
    // writing {y} before {x} here is correct and works as expected.
    urlTemplate: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    maximumZ: 16,
    attribution: 'USGS, The National Map',
    allowsBulkDownload: true,
    groupId: 'usgs',
    groupName: 'USGS (US)',
  },
  {
    id: 'usgs-imagery',
    name: 'Satellite',
    description: 'US Geological Survey aerial/satellite imagery. US coverage only.',
    urlTemplate: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    maximumZ: 16,
    attribution: 'USGS, The National Map',
    allowsBulkDownload: true,
    groupId: 'usgs',
    groupName: 'USGS (US)',
  },
  {
    id: 'usgs-imagery-topo',
    name: 'Satellite + Topo',
    description: 'US Geological Survey satellite imagery with topographic overlay. US coverage only.',
    urlTemplate: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryTopo/MapServer/tile/{z}/{y}/{x}',
    maximumZ: 16,
    attribution: 'USGS, The National Map',
    allowsBulkDownload: true,
    groupId: 'usgs',
    groupName: 'USGS (US)',
  },
  {
    id: 'usgs-shaded-relief',
    name: 'Shaded relief',
    description: 'US Geological Survey shaded relief terrain map. US coverage only.',
    urlTemplate: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}',
    maximumZ: 16,
    attribution: 'USGS, The National Map',
    allowsBulkDownload: true,
    groupId: 'usgs',
    groupName: 'USGS (US)',
  },
];

const ACTIVE_BASEMAP_KEY = 'sheikah-scope:active-basemap-id';

/**
 * Directory (as a file:// URI string) where tiles for a given provider are cached.
 * Shared contract with the offline-download agent.
 */
export function tileCacheDir(providerId: string): string {
  return Paths.document.uri + 'tiles/' + providerId;
}

export function useActiveBasemap(): {
  basemap: BasemapProvider;
  setBasemapId: (id: string) => void;
} {
  const [basemapId, setBasemapIdState] = useState<string>(BASEMAPS[0].id);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(ACTIVE_BASEMAP_KEY)
      .then((storedId) => {
        if (cancelled || !storedId) return;
        if (BASEMAPS.some((b) => b.id === storedId)) {
          setBasemapIdState(storedId);
        }
      })
      .catch(() => {
        // ignore read errors, fall back to default
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setBasemapId = useCallback((id: string) => {
    if (!BASEMAPS.some((b) => b.id === id)) return;
    setBasemapIdState(id);
    AsyncStorage.setItem(ACTIVE_BASEMAP_KEY, id).catch(() => {
      // ignore persistence errors
    });
  }, []);

  const basemap = BASEMAPS.find((b) => b.id === basemapId) ?? BASEMAPS[0];

  return { basemap, setBasemapId };
}
