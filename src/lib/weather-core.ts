/**
 * Pure weather helpers shared by the server route and tests: Open-Meteo parsing,
 * National Weather Service (api.weather.gov) parsing as the fallback, and the cache key.
 */
import { parseWeather, type Weather, type WeatherDay } from "./weather.ts";

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : Number.NaN;
}

export const parseOpenMeteo = parseWeather;

/** Rough WMO code for an NWS short forecast text, enough to pick an icon and label. */
export function nwsCode(text: string): number {
  const t = text.toLowerCase();
  if (/thunder|t-storm/.test(t)) return 95;
  if (/snow|flurr|sleet|blizzard/.test(t)) return 73;
  if (/freezing/.test(t)) return 66;
  if (/shower/.test(t)) return 80;
  if (/rain/.test(t)) return 63;
  if (/drizzle/.test(t)) return 53;
  if (/fog|haze|smoke/.test(t)) return 45;
  if (/mostly cloudy|overcast|^cloudy/.test(t)) return 3;
  if (/partly|mostly sunny|mostly clear/.test(t)) return 2;
  if (/sunny|clear/.test(t)) return 0;
  return 3;
}

const toC = (f: number) => Math.round(((f - 32) * 5) / 9 * 10) / 10;

type NwsPeriod = {
  startTime?: string;
  isDaytime?: boolean;
  temperature?: number;
  temperatureUnit?: string;
  windSpeed?: string;
  shortForecast?: string;
  probabilityOfPrecipitation?: { value?: number | null };
  relativeHumidity?: { value?: number | null };
};

/** Builds a Weather from NWS /forecast (12h periods) and /forecast/hourly. */
export function parseNws(daily: unknown, hourly: unknown, tz: string, units: "F" | "C"): Weather {
  const periods = (b: unknown) => (((b ?? {}) as { properties?: { periods?: NwsPeriod[] } }).properties?.periods ?? []);
  const conv = (p: NwsPeriod) => {
    const v = num(p.temperature);
    const f = p.temperatureUnit === "C" ? (v * 9) / 5 + 32 : v;
    return units === "C" ? toC(f) : f;
  };
  const h = periods(hourly)[0];
  if (!h || !Number.isFinite(conv(h))) throw new Error("Weather answer had no current temperature");
  const temp = conv(h);
  const now = {
    temp,
    feels: temp,
    code: nwsCode(h.shortForecast ?? ""),
    wind: Number.parseFloat(h.windSpeed ?? "") || 0,
    humidity: num(h.relativeHumidity?.value ?? undefined),
    isDay: h.isDaytime !== false,
  };
  const byDate = new Map<string, WeatherDay>();
  for (const p of periods(daily)) {
    const date = (p.startTime ?? "").slice(0, 10);
    if (!date) continue;
    const t = conv(p);
    const rain = p.probabilityOfPrecipitation?.value;
    const cur = byDate.get(date) ?? { date, code: nwsCode(p.shortForecast ?? ""), hi: Number.NaN, lo: Number.NaN, rain: null };
    if (p.isDaytime) {
      cur.hi = t;
      cur.code = nwsCode(p.shortForecast ?? "");
    } else cur.lo = t;
    if (typeof rain === "number") cur.rain = Math.max(cur.rain ?? 0, rain);
    byDate.set(date, cur);
  }
  const days = [...byDate.values()].slice(0, 5).map((d) => ({
    ...d,
    hi: Number.isFinite(d.hi) ? d.hi : d.lo,
    lo: Number.isFinite(d.lo) ? d.lo : d.hi,
  }));
  return { now, days, tz };
}

/** Cache key: ~1 km grid so nearby users share one upstream call. */
export function weatherKey(lat: number, lon: number, units: "F" | "C") {
  return `${lat.toFixed(2)},${lon.toFixed(2)},${units}`;
}

export function validCoords(lat: number, lon: number) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}
