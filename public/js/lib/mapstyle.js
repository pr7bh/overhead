// Recolours the OpenFreeMap Liberty style so the base map stays quiet under the planes,
// in a light and a dark version. Only colours and clutter change; sources are untouched.
const PALETTES = {
  light: {
    bg: '#ecedea', park: '#e0e5da', wood: '#dde3d8', built: '#e4e5e1', ice: '#f7f8f6', sand: '#ebe8df', water: '#cbd4d1',
    waterText: '#54645f', building: '#dcddd8', runway: '#a89a55', aero: '#e6e2cf', casing: '#dcddd9', road: '#fbfbfa', major: '#ffffff',
    motorway: '#cfcfc8', rail: '#cccdc8', border: '#8d8e88', text: '#33342f', halo: 'rgba(246,247,244,0.9)',
  },
  dark: {
    bg: '#191a19', park: '#1b1e1a', wood: '#1a1d19', built: '#1d1e1d', ice: '#262827', sand: '#1f1e1b', water: '#0d0f0e',
    waterText: '#66716c', building: '#232423', runway: '#8d7c2c', aero: '#27251b', casing: '#191a19', road: '#252625', major: '#2c2d2b',
    motorway: '#3b3c39', rail: '#2b2c2a', border: '#5b5c57', text: '#a5a69f', halo: 'rgba(14,15,14,0.92)',
  },
};

const DROP = /^(poi_|building-3d|road_one_way|highway-name-(path|minor)|highway-shield|highway-name-major|road_shield|label_other|landuse_(pitch|track|hospital|school|cemetery)|road_area_pattern|waterway_line_label)|_hatching$|transit_rail/;

function fillColor(layer, c) {
  const id = layer.id;
  switch (layer['source-layer']) {
    case 'water': return c.water;
    case 'building': return c.building;
    case 'aeroway': return c.aero;
    case 'park': return c.park;
    case 'landcover': return id.includes('ice') ? c.ice : id.includes('sand') ? c.sand : c.wood;
    case 'landuse': return /pitch|track|cemetery/.test(id) ? c.park : c.built;
    default: return c.built;
  }
}
function lineColor(layer, c) {
  const id = layer.id;
  switch (layer['source-layer']) {
    case 'waterway': return c.water;
    case 'boundary': return c.border;
    case 'aeroway': return c.runway;
    case 'park': return c.park;
    default:
      if (id.includes('casing')) return c.casing;
      if (id.includes('rail')) return c.rail;
      if (id.includes('motorway')) return c.motorway;
      return /trunk|secondary|link/.test(id) ? c.major : c.road;
  }
}

export function themedStyle(style, theme) {
  const c = PALETTES[theme] ?? PALETTES.light;
  const out = structuredClone(style);
  out.layers = out.layers.filter((l) => !DROP.test(l.id) && !(theme === 'dark' && l.type === 'raster'));
  for (const layer of out.layers) {
    const paint = (layer.paint ??= {});
    if (layer.type === 'background') paint['background-color'] = c.bg;
    else if (layer.type === 'fill' && !paint['fill-pattern']) {
      paint['fill-color'] = fillColor(layer, c);
      delete paint['fill-outline-color'];
    } else if (layer.type === 'line') paint['line-color'] = lineColor(layer, c);
    else if (layer.type === 'symbol') {
      paint['text-color'] = /^water/.test(layer['source-layer'] ?? '') ? c.waterText : c.text;
      paint['text-halo-color'] = c.halo;
      if (theme === 'dark' && layer.layout?.['icon-image']) paint['icon-opacity'] = 0.55;
    }
  }
  // A light tint over the sea, under the names, keeps coasts readable through wind colours.
  const firstLabel = out.layers.findIndex((l) => l.type === 'symbol' || l['source-layer'] === 'boundary');
  const water = out.layers.find((l) => l['source-layer'] === 'water' && l.type === 'fill');
  if (water && firstLabel >= 0) {
    out.layers.splice(firstLabel, 0, {
      id: 'sea-tint', type: 'fill', source: water.source, 'source-layer': 'water', layout: { visibility: 'none' },
      paint: { 'fill-color': theme === 'dark' ? '#000000' : '#5f736d', 'fill-opacity': theme === 'dark' ? 0.34 : 0.2, 'fill-antialias': false },
    });
  }
  return out;
}

/** Satellite pictures with borders and place names on top. */
export function satelliteStyle(style) {
  const out = structuredClone(style);
  const keep = out.layers.filter((l) => !DROP.test(l.id) && (l['source-layer'] === 'boundary' || l['source-layer'] === 'place' || l['source-layer'] === 'aerodrome_label'));
  for (const layer of keep) {
    const paint = (layer.paint ??= {});
    if (layer.type === 'line') Object.assign(paint, { 'line-color': '#ffffff', 'line-opacity': 0.5 });
    else if (layer.type === 'symbol') Object.assign(paint, { 'text-color': '#ffffff', 'text-halo-color': 'rgba(10,11,10,0.85)', 'text-halo-width': 1.4 });
  }
  out.sources.satellite = {
    type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14,
    attribution: '<a href="https://cloudless.eox.at" target="_blank" rel="noopener noreferrer">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017)',
  };
  out.layers = [
    { id: 'background', type: 'background', paint: { 'background-color': '#0d100e' } },
    // A little darker than the originals, so planes and names stand out.
    { id: 'satellite', type: 'raster', source: 'satellite', paint: { 'raster-brightness-max': 0.86, 'raster-saturation': -0.08 } },
    ...keep,
  ];
  return out;
}

const DEM = {
  type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 13, tiles: ['https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png'],
};
/** Real and drawn heights differ by this much in 3D, for planes and land alike. */
export const HEIGHT_SCALE = 2;

/** Adds hills, shaded relief and, close in, buildings. `original` is the untouched style. */
export function withTerrain(style, original, { dark, satellite }) {
  const out = structuredClone(style);
  out.sources.dem = { ...DEM, attribution: 'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">Tilezen and its sources</a>' };
  out.sources['dem-shade'] = { ...DEM };
  out.terrain = { source: 'dem', exaggeration: HEIGHT_SCALE };
  const firstLabel = () => {
    const i = out.layers.findIndex((l) => l.type === 'symbol');
    return i < 0 ? out.layers.length : i;
  };
  if (!satellite) {
    const road = out.layers.findIndex((l) => l['source-layer'] === 'transportation');
    out.layers.splice(road < 0 ? firstLabel() : road, 0, {
      id: 'relief', type: 'hillshade', source: 'dem-shade',
      paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': dark ? '#000000' : '#6d6e68', 'hillshade-highlight-color': dark ? '#4a4b47' : '#ffffff', 'hillshade-accent-color': dark ? '#000000' : '#8d8e88' },
    });
  }
  const building = original?.layers.find((l) => l.id === 'building-3d');
  if (building) {
    out.layers.splice(firstLabel(), 0, {
      ...structuredClone(building),
      paint: { ...building.paint, 'fill-extrusion-color': satellite ? '#b9b7ae' : dark ? '#33342f' : '#d4d5cf', 'fill-extrusion-opacity': 0.85 },
    });
  }
  return out;
}

/** Used when the tile server cannot be reached: planes still show on a plain field. */
export const blankStyle = (theme) => ({
  version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': (PALETTES[theme] ?? PALETTES.light).bg } }],
});
