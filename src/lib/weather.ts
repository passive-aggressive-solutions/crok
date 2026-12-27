/**
 * ME Weather widget. Place search calls Open-Meteo geocoding directly; the forecast
 * comes from the signed-in /api/weather route; the widget caches results for 15 minutes. Pure apart
 * from fetch, so the code mapping is testable under node.
 * Data: Open-Meteo.com, CC BY 4.0 (the widget shows the attribution).
 */
export type GeoResult = {
  name: string;
  lat: number;
  lon: number;
  tz?: string;
  admin1?: string;
  country?: string;
};

export type WeatherNow = {
  temp: number;
  feels: number;
  code: number;
  wind: number;
  humidity: number;
  isDay: boolean;
};
export type WeatherDay = { date: string; code: number; hi: number; lo: number; rain: number | null };
export type Weather = { now: WeatherNow; days: WeatherDay[]; tz: string };

export const WEATHER_TTL_MS = 15 * 60 * 1000;

export type WeatherKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

/** WMO weather interpretation codes (Open-Meteo `weather_code`). */
export function describeWeather(code: number): { label: string; kind: WeatherKind } {
  if (code === 0) return { label: "Clear", kind: "clear" };
  if (code === 1) return { label: "Mostly clear", kind: "clear" };
  if (code === 2) return { label: "Partly cloudy", kind: "partly" };
  if (code === 3) return { label: "Overcast", kind: "cloudy" };
  if (code === 45 || code === 48) return { label: "Fog", kind: "fog" };
  if (code >= 51 && code <= 55) return { label: "Drizzle", kind: "drizzle" };
  if (code === 56 || code === 57) return { label: "Freezing drizzle", kind: "drizzle" };
  if (code >= 61 && code <= 65) return { label: code === 65 ? "Heavy rain" : "Rain", kind: "rain" };
  if (code === 66 || code === 67) return { label: "Freezing rain", kind: "rain" };
  if (code >= 71 && code <= 77) return { label: "Snow", kind: "snow" };
  if (code >= 80 && code <= 82) return { label: "Showers", kind: "rain" };
  if (code === 85 || code === 86) return { label: "Snow showers", kind: "snow" };
  if (code >= 95) return { label: "Thunderstorm", kind: "storm" };
  return { label: "—", kind: "cloudy" };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : Number.NaN;
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<GeoResult[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const qs = new URLSearchParams({ name: term, count: "6", language: "en", format: "json" });
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${qs}`, { signal });
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const body = (await res.json()) as { results?: Record<string, unknown>[] };
  return (body.results ?? [])
    .map((r) => ({
      name: String(r.name ?? ""),
      lat: num(r.latitude),
      lon: num(r.longitude),
      tz: typeof r.timezone === "string" ? r.timezone : undefined,
      admin1: typeof r.admin1 === "string" ? r.admin1 : undefined,
      country: typeof r.country === "string" ? r.country : undefined,
    }))
    .filter((r) => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

export function placeLabel(r: GeoResult) {
  return [r.name, r.admin1, r.country].filter(Boolean).join(", ");
}

export async function fetchWeather(
  lat: number,
  lon: number,
  units: "F" | "C",
  signal?: AbortSignal,
): Promise<Weather> {
  const qs = new URLSearchParams({ lat: String(lat), lon: String(lon), units });
  // Same-origin, signed-in route: the server talks to the providers (timeout, cache, NWS fallback).
  const res = await fetch(`/api/weather?${qs}`, { signal, credentials: "same-origin" });
  if (!res.ok) throw new Error(`Weather unavailable (${res.status})`);
  return (await res.json()) as Weather;
}

export function parseWeather(body: unknown): Weather {
  const b = (body ?? {}) as {
    timezone?: string;
    current?: Record<string, unknown>;
    daily?: Record<string, unknown[]>;
  };
  const c = b.current ?? {};
  const d = b.daily ?? {};
  const dates = (d.time ?? []) as string[];
  const days: WeatherDay[] = dates.slice(0, 5).map((date, i) => {
    const rain = num(d.precipitation_probability_max?.[i]);
    return {
      date,
      code: num(d.weather_code?.[i]),
      hi: num(d.temperature_2m_max?.[i]),
      lo: num(d.temperature_2m_min?.[i]),
      rain: Number.isFinite(rain) ? rain : null,
    };
  });
  const now: WeatherNow = {
    temp: num(c.temperature_2m),
    feels: num(c.apparent_temperature),
    code: num(c.weather_code),
    wind: num(c.wind_speed_10m),
    humidity: num(c.relative_humidity_2m),
    isDay: c.is_day !== 0,
  };
  if (!Number.isFinite(now.temp)) throw new Error("Weather answer had no current temperature");
  return { now, days, tz: b.timezone || "UTC" };
}
