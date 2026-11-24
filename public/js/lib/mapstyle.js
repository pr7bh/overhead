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

/** Used when the tile server cannot be reached: planes still show on a plain field. */
export const blankStyle = (theme) => ({
  version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': (PALETTES[theme] ?? PALETTES.light).bg } }],
});
