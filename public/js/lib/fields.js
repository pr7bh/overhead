// Everything that can be fetched from the forecast: wind at seven heights, rain, cloud.
// Heights for pressure levels are standard-atmosphere values.
export const WIND_LEVELS = [
  { id: 'surface', ft: 0, grib: '10 m above ground', levelType: 103, level: 10 },
  { id: '850', ft: 5000, grib: '850 mb', levelType: 100, level: 85000 },
  { id: '700', ft: 10000, grib: '700 mb', levelType: 100, level: 70000 },
  { id: '500', ft: 18000, grib: '500 mb', levelType: 100, level: 50000 },
  { id: '300', ft: 30000, grib: '300 mb', levelType: 100, level: 30000 },
  { id: '250', ft: 34000, grib: '250 mb', levelType: 100, level: 25000 },
  { id: '200', ft: 39000, grib: '200 mb', levelType: 100, level: 20000 },
];
export const windLevel = (id) => WIND_LEVELS.find((l) => l.id === id) ?? null;

/** Field ids: "wind-surface", "wind-250", "rain", "cloud". */
export function forecastField(id) {
  if (id === 'rain' || id === 'cloud') return id;
  return typeof id === 'string' && id.startsWith('wind-') && windLevel(id.slice(5)) ? id : null;
}
