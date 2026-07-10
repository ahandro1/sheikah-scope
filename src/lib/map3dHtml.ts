// -----------------------------------------------------------------------------
// map3dHtml.ts
//
// Builds the self-contained HTML string rendered inside the <WebView> on
// Map3DScreen. The page loads MapLibre GL JS from a public CDN (unpkg), renders
// the OpenFreeMap "liberty" vector style, drapes it over Terrarium raster-DEM
// terrain for real 3D relief, and plots the app's waypoint pins as markers.
//
// IMPORTANT constraints (Expo Go, no build step):
//   - All in-page JS is intentionally simple / ES5-ish. No modules, no async
//     syntax, no optional chaining. It runs as-is in the WebView.
//   - Pins are injected two ways: (1) serialized into the initial HTML via
//     __BOOTSTRAP__, and (2) live-updated from RN via window.__setPins(...)
//     called through webViewRef.injectJavaScript.
//   - Every message to RN goes through window.ReactNativeWebView.postMessage as
//     a JSON string: { type, ... }.
// -----------------------------------------------------------------------------

// Pinned, known-good MapLibre GL JS release. v5.x supports setTerrain / setSky.
export const MAPLIBRE_VERSION = '5.6.0';
export const MAPLIBRE_JS_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.js`;
export const MAPLIBRE_CSS_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.css`;

export const OPENFREEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const TERRARIUM_TILES_URL =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

// Raster basemaps that can be draped over the 3D terrain (MapLibre wraps raster
// layers onto the terrain mesh automatically). MapLibre substitutes {x}/{y}/{z}
// by name, so USGS's z/y/x path order works as written.
export const OPENTOPO_TILES_URL = 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png';
export const USGS_TOPO_TILES_URL =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
export const USGS_IMAGERY_TILES_URL =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';

/** Base-layer choices for the 3D view; ids are consumed by window.__setBaseLayer. */
export type Map3DBaseLayer = 'terrain' | 'opentopo' | 'usgs-topo' | 'usgs-imagery';

// A trimmed pin shape — only what the in-page renderer needs. Map3DScreen maps
// the shared Pin type down to this before serializing.
export interface Map3DPin {
  id: string;
  lat: number;
  lon: number;
  color: string;
  label: string;
  elevationM: number | null;
  distanceM: number | null;
}

export interface Map3DBootstrap {
  pins: Map3DPin[];
  // Optional initial center [lon, lat]; when omitted the page fits pins or falls
  // back to a continental-US overview.
  center?: [number, number] | null;
}

// Continental US overview used when there are no pins to frame.
const CONUS_CENTER: [number, number] = [-98.5, 39.5];
const CONUS_ZOOM = 3.2;

/**
 * Serializes a value for safe inline embedding inside a <script> block. Escaping
 * `<` prevents a literal `</script>` inside string data from closing the tag.
 */
function toInlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function buildMap3DHtml(bootstrap: Map3DBootstrap): string {
  const bootstrapJson = toInlineJson({
    pins: bootstrap.pins,
    center: bootstrap.center ?? null,
    styleUrl: OPENFREEMAP_STYLE_URL,
    terrainUrl: TERRARIUM_TILES_URL,
    openTopoUrl: OPENTOPO_TILES_URL,
    usgsTopoUrl: USGS_TOPO_TILES_URL,
    usgsImageryUrl: USGS_IMAGERY_TILES_URL,
    conusCenter: CONUS_CENTER,
    conusZoom: CONUS_ZOOM,
  });

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link href="${MAPLIBRE_CSS_URL}" rel="stylesheet" />
<script src="${MAPLIBRE_JS_URL}"></script>
<style>
  html, body, #map { margin: 0; padding: 0; height: 100%; width: 100%; background: #0A1014; }
  #map { position: absolute; top: 0; bottom: 0; left: 0; right: 0; }
  /* Hide the library's own attribution/logo — RN draws a themed one instead. */
  .maplibregl-ctrl-attrib, .maplibregl-ctrl-logo, .maplibregl-ctrl-bottom-right,
  .maplibregl-ctrl-bottom-left, .maplibregl-ctrl-top-right { display: none !important; }
  .swp-marker {
    width: 18px; height: 18px; border-radius: 50%;
    border: 2px solid #0A1014;
    box-shadow: 0 0 0 1px rgba(255,255,255,0.55), 0 2px 4px rgba(0,0,0,0.6);
    cursor: pointer;
  }
  .swp-user {
    width: 16px; height: 16px; border-radius: 50%;
    background: #3B8BEB;
    border: 3px solid #FFFFFF;
    box-shadow: 0 0 8px 2px rgba(59,139,235,0.65);
  }
  .maplibregl-popup-content {
    background: rgba(10,16,20,0.92);
    color: #EAF6F6;
    border: 1px solid rgba(92,225,230,0.4);
    border-radius: 6px;
    font-family: -apple-system, Roboto, sans-serif;
    font-size: 12px;
    padding: 8px 10px;
  }
  .maplibregl-popup-tip { display: none; }
  .swp-popup-label { font-weight: 700; color: #E8B84B; margin-bottom: 2px; }
  .swp-popup-meta { color: rgba(234,246,246,0.7); font-size: 11px; }
</style>
</head>
<body>
<div id="map"></div>
<script>
(function () {
  var BOOT = ${bootstrapJson};

  function post(obj) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(obj));
      }
    } catch (e) {}
  }

  function reportError(message) {
    post({ type: 'error', message: String(message) });
  }

  if (!window.maplibregl) {
    reportError('MapLibre GL JS failed to load (no connection?)');
    return;
  }

  var map;
  var markers = {}; // id -> maplibregl.Marker

  function fmtMeters(m) {
    if (m === null || m === undefined || isNaN(m)) return null;
    if (m >= 1000) return (m / 1000).toFixed(1) + ' km';
    return Math.round(m) + ' m';
  }

  function popupHtml(pin) {
    var meta = [];
    var elev = fmtMeters(pin.elevationM);
    var dist = fmtMeters(pin.distanceM);
    if (elev) meta.push('Elev ' + elev);
    if (dist) meta.push('Dist ' + dist);
    var label = (pin.label && pin.label.length) ? pin.label : 'Waypoint';
    // Escape angle brackets in user text.
    label = label.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var html = '<div class="swp-popup-label">' + label + '</div>';
    if (meta.length) html += '<div class="swp-popup-meta">' + meta.join(' \\u00b7 ') + '</div>';
    return html;
  }

  function clearMarkers() {
    for (var id in markers) {
      if (markers.hasOwnProperty(id)) {
        try { markers[id].remove(); } catch (e) {}
      }
    }
    markers = {};
  }

  function addMarker(pin) {
    var el = document.createElement('div');
    el.className = 'swp-marker';
    el.style.background = pin.color || '#E8B84B';

    var marker = new maplibregl.Marker({ element: el })
      .setLngLat([pin.lon, pin.lat]);

    var popup = new maplibregl.Popup({ offset: 14, closeButton: false, closeOnClick: true })
      .setHTML(popupHtml(pin));
    marker.setPopup(popup);

    el.addEventListener('click', function (ev) {
      ev.stopPropagation();
      post({ type: 'pinTap', id: pin.id });
    });

    marker.addTo(map);
    markers[pin.id] = marker;
  }

  // Idempotent full refresh: clear then re-add. Pin counts are small.
  function renderPins(pins) {
    clearMarkers();
    if (!pins || !pins.length) return;
    for (var i = 0; i < pins.length; i++) {
      addMarker(pins[i]);
    }
  }

  function frameToPins(pins, initialCenter) {
    if (initialCenter && initialCenter.length === 2) {
      map.jumpTo({ center: initialCenter, zoom: 12 });
      return;
    }
    if (!pins || !pins.length) {
      map.jumpTo({ center: BOOT.conusCenter, zoom: BOOT.conusZoom, pitch: 45 });
      return;
    }
    if (pins.length === 1) {
      map.flyTo({ center: [pins[0].lon, pins[0].lat], zoom: 13, pitch: 65 });
      return;
    }
    var bounds = new maplibregl.LngLatBounds(
      [pins[0].lon, pins[0].lat],
      [pins[0].lon, pins[0].lat]
    );
    for (var i = 1; i < pins.length; i++) {
      bounds.extend([pins[i].lon, pins[i].lat]);
    }
    try {
      map.fitBounds(bounds, { padding: 64, maxZoom: 14, pitch: 55, duration: 0 });
    } catch (e) {
      map.jumpTo({ center: bounds.getCenter(), zoom: 8 });
    }
  }

  // ----- Live update / control hooks callable from RN via injectJavaScript ----
  window.__setPins = function (pins) {
    try { renderPins(pins); } catch (e) { reportError('setPins failed: ' + e); }
  };

  window.__easePitch = function (pitch) {
    try { map.easeTo({ pitch: pitch, duration: 500 }); } catch (e) {}
  };

  window.__resetNorth = function () {
    try { map.easeTo({ bearing: 0, pitch: map.getPitch(), duration: 500 }); } catch (e) {}
  };

  // User-location dot + fly-to, driven from RN (the WebView has no geolocation
  // permission of its own; RN passes coordinates from expo-location).
  var userMarker = null;
  window.__setUser = function (lon, lat, fly) {
    try {
      if (!userMarker) {
        var el = document.createElement('div');
        el.className = 'swp-user';
        userMarker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
      } else {
        userMarker.setLngLat([lon, lat]);
      }
      if (fly) {
        map.flyTo({ center: [lon, lat], zoom: 13.5, pitch: map.getPitch(), duration: 1200 });
      }
    } catch (e) { reportError('setUser failed: ' + e); }
  };

  // Base-layer switching: raster basemaps drape over the terrain mesh. The
  // hillshade layer adds computed relief shading; it stays on for the flat
  // vector style and the contour-only USGS topo, and off for basemaps with
  // shading already baked in (OpenTopoMap) or natural shading (imagery).
  var RASTER_LAYER_IDS = ['basemap-opentopo', 'basemap-usgs-topo', 'basemap-usgs-imagery'];
  window.__setBaseLayer = function (id) {
    try {
      var showRaster = {
        'opentopo': 'basemap-opentopo',
        'usgs-topo': 'basemap-usgs-topo',
        'usgs-imagery': 'basemap-usgs-imagery'
      }[id] || null;
      for (var i = 0; i < RASTER_LAYER_IDS.length; i++) {
        var lid = RASTER_LAYER_IDS[i];
        if (map.getLayer(lid)) {
          map.setLayoutProperty(lid, 'visibility', lid === showRaster ? 'visible' : 'none');
        }
      }
      var hillshadeOn = (id === 'terrain' || id === 'usgs-topo');
      if (map.getLayer('hillshading')) {
        map.setLayoutProperty('hillshading', 'visibility', hillshadeOn ? 'visible' : 'none');
      }
    } catch (e) { reportError('setBaseLayer failed: ' + e); }
  };

  // ---------------------------------------------------------------------------
  try {
    map = new maplibregl.Map({
      container: 'map',
      style: BOOT.styleUrl,
      center: BOOT.conusCenter,
      zoom: BOOT.conusZoom,
      pitch: 65,
      maxPitch: 85,
      bearing: 0,
      attributionControl: false
    });

    var mapReady = false;
    map.on('error', function (e) {
      // After load, ignore per-tile/source fetch errors (e.g. USGS tiles 404
      // outside US coverage while panning) — only surface real map errors.
      if (mapReady && e && e.sourceId) return;
      var msg = (e && e.error && e.error.message) ? e.error.message : 'Map error';
      reportError(msg);
    });

    map.on('load', function () {
      try {
        map.addSource('terrain', {
          type: 'raster-dem',
          tiles: [BOOT.terrainUrl],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 15
        });
        map.setTerrain({ source: 'terrain', exaggeration: 1.3 });

        // Separate DEM source for hillshading (sharing the terrain source with
        // a hillshade layer is a known MapLibre rough edge).
        map.addSource('hillshade-dem', {
          type: 'raster-dem',
          tiles: [BOOT.terrainUrl],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 15
        });

        // Drape-able raster basemaps, hidden until selected via __setBaseLayer.
        map.addSource('src-opentopo', {
          type: 'raster', tiles: [BOOT.openTopoUrl], tileSize: 256, maxzoom: 15
        });
        map.addSource('src-usgs-topo', {
          type: 'raster', tiles: [BOOT.usgsTopoUrl], tileSize: 256, maxzoom: 16
        });
        map.addSource('src-usgs-imagery', {
          type: 'raster', tiles: [BOOT.usgsImageryUrl], tileSize: 256, maxzoom: 16
        });
        map.addLayer({
          id: 'basemap-opentopo', type: 'raster', source: 'src-opentopo',
          layout: { visibility: 'none' }
        });
        map.addLayer({
          id: 'basemap-usgs-topo', type: 'raster', source: 'src-usgs-topo',
          layout: { visibility: 'none' }
        });
        map.addLayer({
          id: 'basemap-usgs-imagery', type: 'raster', source: 'src-usgs-imagery',
          layout: { visibility: 'none' }
        });

        // Computed relief shading on top of the base layers; visible by default
        // (the vector style is flat colors — this is what makes the 3D read).
        map.addLayer({
          id: 'hillshading', type: 'hillshade', source: 'hillshade-dem',
          layout: { visibility: 'visible' },
          paint: {
            'hillshade-exaggeration': 0.6,
            'hillshade-shadow-color': '#0A1014',
            'hillshade-highlight-color': '#FFFFFF',
            'hillshade-accent-color': '#274156'
          }
        });

        if (map.setSky) {
          map.setSky({
            'sky-color': '#0A1826',
            'horizon-color': '#274156',
            'fog-color': '#0A1014',
            'fog-ground-blend': 0.5,
            'sky-horizon-blend': 0.6,
            'horizon-fog-blend': 0.5,
            'atmosphere-blend': 0.8
          });
        }
      } catch (e) {
        reportError('Terrain/sky init failed: ' + e);
      }

      renderPins(BOOT.pins);
      frameToPins(BOOT.pins, BOOT.center);
      mapReady = true;
      post({ type: 'ready' });
    });
  } catch (e) {
    reportError('Init failed: ' + e);
  }
})();
</script>
</body>
</html>`;
}
