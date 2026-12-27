import type { Weather } from "./weather";
import { parseNws, parseOpenMeteo, weatherKey } from "./weather-core.ts";

/** api.weather.gov rejects requests without a User-Agent naming the app. */
const UA = "CROK weather (crok.us.com)";
const TIMEOUT_MS = 6000;
const TTL_MS = 15 * 60 * 1000;
const cache = new Map<string, { at: number; value: Weather }>();

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/geo+json, application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

async function openMeteo(lat: number, lon: number, units: "F" | "C") {
  const qs = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    temperature_unit: units === "C" ? "celsius" : "fahrenheit",
    wind_speed_unit: "mph",
    timezone: "auto",
    forecast_days: "5",
  });
  return parseOpenMeteo(await getJson(`https://api.open-meteo.com/v1/forecast?${qs}`));
}

async function nws(lat: number, lon: number, units: "F" | "C") {
  const pt = (await getJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`)) as {
    properties?: { forecast?: string; forecastHourly?: string; timeZone?: string };
  };
  const p = pt.properties ?? {};
  if (!p.forecast || !p.forecastHourly) throw new Error("No NWS forecast for this place");
  const [daily, hourly] = await Promise.all([getJson(p.forecast), getJson(p.forecastHourly)]);
  return parseNws(daily, hourly, p.timeZone || "UTC", units);
}

export async function loadWeather(lat: number, lon: number, units: "F" | "C"): Promise<Weather> {
  const key = weatherKey(lat, lon, units);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: Weather;
  try {
    value = await openMeteo(lat, lon, units);
  } catch (first) {
    try {
      value = await nws(lat, lon, units);
    } catch (second) {
      console.error("[weather] both providers failed", { key, first: String(first), second: String(second) });
      if (hit) return hit.value; // stale beats nothing
      throw new Error("Weather unavailable");
    }
  }
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}
