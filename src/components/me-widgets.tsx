import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  ExternalLink,
  LocateFixed,
  MapPin,
  Moon,
  Plus,
  Search,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FeedbackWidget } from "@/components/feedback-widget";
import { useClientNow } from "@/components/use-client-now";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { clockFace, formatIsoWeekday, zoneCity } from "@/lib/clock-time";
import { getTimePrefs } from "@/lib/time";
import { cn } from "@/lib/cn";
import {
  DEFAULT_SETTINGS,
  LINKS_MAX,
  LINK_NAME_MAX,
  NOTE_MAX,
  normalizeUrl,
  type GeoPlace,
  type WidgetId,
  type WidgetSettings,
} from "@/lib/home-layout";
import {
  WEATHER_TTL_MS,
  describeWeather,
  fetchWeather,
  placeLabel,
  searchPlaces,
  type GeoResult,
  type WeatherKind,
} from "@/lib/weather";

/**
 * ME homepage widget registry. Each widget: id, title, one-line blurb, default
 * settings (from home-layout.ts), Render, and an optional settings Editor shown
 * in the Customize panel. To add one, see the note at the top of home-layout.ts.
 */
export type WidgetCtx = { customize: (id: WidgetId) => void };
export type WidgetProps<K extends WidgetId> = {
  settings: WidgetSettings[K];
  update: (next: WidgetSettings[K]) => void;
  ctx: WidgetCtx;
};
export type WidgetDef<K extends WidgetId> = {
  id: K;
  title: string;
  blurb: string;
  defaults: WidgetSettings[K];
  Render: (p: WidgetProps<K>) => ReactNode;
  Editor?: (p: WidgetProps<K>) => ReactNode;
};

export const WIDGETS: { [K in WidgetId]: WidgetDef<K> } = {
  weather: {
    id: "weather",
    title: "Weather",
    blurb: "Now and the next 5 days.",
    defaults: DEFAULT_SETTINGS.weather,
    Render: WeatherWidget,
    Editor: WeatherEditor,
  },
  clock: {
    id: "clock",
    title: "Clock",
    blurb: "Time and date, plus a second time zone.",
    defaults: DEFAULT_SETTINGS.clock,
    Render: ClockWidget,
    Editor: ClockEditor,
  },
  links: {
    id: "links",
    title: "Quick links",
    blurb: "Your own list of web links.",
    defaults: DEFAULT_SETTINGS.links,
    Render: LinksWidget,
    Editor: LinksEditor,
  },
  feedback: {
    id: "feedback",
    title: "Feedback",
    blurb: "Report a bug or suggest an idea; see what everyone asked for.",
    defaults: DEFAULT_SETTINGS.feedback,
    Render: FeedbackWidget,
  },
  notes: {
    id: "notes",
    title: "Notes",
    blurb: "A sticky note that saves as you type.",
    defaults: DEFAULT_SETTINGS.notes,
    Render: NotesWidget,
  },
  settings: {
    id: "settings",
    title: "Settings",
    blurb: "Colors, catalogs, temperature, assistant, chat.",
    defaults: DEFAULT_SETTINGS.settings,
    Render: SettingsWidget,
  },
};

export function widgetDef<K extends WidgetId>(id: K): WidgetDef<K> {
  return WIDGETS[id] as unknown as WidgetDef<K>;
}

/* ---------------------------------------------------------------- weather */

const WEATHER_ICON: Record<WeatherKind, { day: typeof Sun; night: typeof Sun }> = {
  clear: { day: Sun, night: Moon },
  partly: { day: CloudSun, night: CloudMoon },
  cloudy: { day: Cloud, night: Cloud },
  fog: { day: CloudFog, night: CloudFog },
  drizzle: { day: CloudDrizzle, night: CloudDrizzle },
  rain: { day: CloudRain, night: CloudRain },
  snow: { day: CloudSnow, night: CloudSnow },
  storm: { day: CloudLightning, night: CloudLightning },
};

function WeatherIcon({ code, night, className }: { code: number; night?: boolean; className?: string }) {
  const kind = describeWeather(code).kind;
  const Icon = night ? WEATHER_ICON[kind].night : WEATHER_ICON[kind].day;
  return <Icon className={cn("shrink-0", className)} aria-hidden />;
}

function deg(n: number) {
  return Number.isFinite(n) ? `${Math.round(n)}°` : "–";
}

function dayName(date: string, i: number) {
  if (i === 0) return "Today";
  return formatIsoWeekday(date);
}

function WeatherWidget({ settings, update, ctx }: WidgetProps<"weather">) {
  const loc = settings.location;
  const q = useQuery({
    queryKey: ["weather", loc?.lat, loc?.lon, settings.units],
    queryFn: ({ signal }) => fetchWeather(loc!.lat, loc!.lon, settings.units, signal),
    enabled: Boolean(loc),
    staleTime: WEATHER_TTL_MS,
    gcTime: WEATHER_TTL_MS * 2,
    refetchInterval: WEATHER_TTL_MS,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  if (!loc) {
    return (
      <div>
        <p className="text-sm text-muted">Where should the forecast be for? Search a city or ZIP, or use this device.</p>
        <LocationPicker onPick={(location) => update({ ...settings, location })} />
      </div>
    );
  }
  const w = q.data;
  return (
    <div data-testid="weather">
      <button
        type="button"
        onClick={() => ctx.customize("weather")}
        className="flex max-w-full items-center gap-1 truncate text-xs text-muted hover:text-fg"
        title="Change location"
      >
        <MapPin className="size-3 shrink-0" aria-hidden />
        <span className="truncate">{loc.name}</span>
      </button>
      {q.isPending ? <p className="mt-3 text-sm text-muted">Loading the forecast…</p> : null}
      {q.isError ? (
        <p className="mt-3 text-sm text-muted">
          The forecast is not answering.{" "}
          <button type="button" className="text-fg underline-offset-2 hover:underline" onClick={() => q.refetch()}>
            Try again
          </button>
        </p>
      ) : null}
      {w ? (
        <>
          <div className="mt-2 flex items-center gap-4">
            <WeatherIcon code={w.now.code} night={!w.now.isDay} className="size-12 text-fg" />
            <div>
              <p className="font-display text-4xl font-semibold leading-none tracking-tight">
                {deg(w.now.temp)}
                <span className="text-lg text-muted">{settings.units}</span>
              </p>
              <p className="mt-1 text-sm">{describeWeather(w.now.code).label}</p>
            </div>
            <dl className="ml-auto grid grid-cols-[auto_auto] gap-x-2 text-xs text-muted">
              <dt>Feels</dt>
              <dd className="text-right text-fg">{deg(w.now.feels)}</dd>
              <dt>Wind</dt>
              <dd className="text-right text-fg">{Number.isFinite(w.now.wind) ? `${Math.round(w.now.wind)} mph` : "–"}</dd>
              <dt>Humidity</dt>
              <dd className="text-right text-fg">{Number.isFinite(w.now.humidity) ? `${Math.round(w.now.humidity)}%` : "–"}</dd>
            </dl>
          </div>
          <ol className="mt-4 grid grid-cols-5 gap-1 border-t border-border pt-3 text-center">
            {w.days.map((d, i) => (
              <li key={d.date} className="min-w-0">
                <p className="truncate text-[11px] font-medium uppercase tracking-wide text-muted">{dayName(d.date, i)}</p>
                <WeatherIcon code={d.code} className="mx-auto mt-1 size-5 text-fg" />
                <p className="mt-1 text-sm">
                  {deg(d.hi)}
                  <span className="text-muted"> {deg(d.lo)}</span>
                </p>
                <p className="text-[11px] text-muted">{d.rain != null && d.rain >= 10 ? `${Math.round(d.rain)}%` : " "}</p>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-right text-[10px] text-subtle">
            <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" className="hover:text-muted max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
              Weather data by Open-Meteo.com and the National Weather Service
            </a>
          </p>
        </>
      ) : null}
    </div>
  );
}

function LocationPicker({ onPick }: { onPick: (p: GeoPlace) => void }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<GeoResult[] | null>(null);
  const [err, setErr] = useState("");

  async function search(e: FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const found = await searchPlaces(q);
      setHits(found);
      if (!found.length) setErr("No places found. Try a city name or a ZIP.");
    } catch {
      setErr("Place search is not answering. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function here() {
    setErr("");
    if (!("geolocation" in navigator)) {
      setErr("This browser cannot share its location.");
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setBusy(false);
        onPick({
          name: "My location",
          lat: Math.round(pos.coords.latitude * 100) / 100,
          lon: Math.round(pos.coords.longitude * 100) / 100,
        });
      },
      () => {
        setBusy(false);
        setErr("Location was not shared. Search a city or ZIP instead.");
      },
      { maximumAge: 60 * 60 * 1000, timeout: 15_000 },
    );
  }

  return (
    <div className="mt-3" data-testid="location-picker">
      <form onSubmit={search} className="flex gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="City or ZIP"
          aria-label="City or ZIP"
          className="h-9"
          maxLength={80}
        />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || q.trim().length < 2}>
          <Search className="size-4" aria-hidden />
          Search
        </Button>
      </form>
      <button
        type="button"
        onClick={here}
        disabled={busy}
        className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg disabled:opacity-50"
      >
        <LocateFixed className="size-4" aria-hidden />
        Use my location
      </button>
      {err ? <p className="mt-2 text-xs text-danger">{err}</p> : null}
      {hits && hits.length ? (
        <ul className="mt-2 divide-y divide-border rounded-sm border border-border">
          {hits.map((h) => (
            <li key={`${h.lat},${h.lon}`}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm hover:bg-raised"
                onClick={() => {
                  setHits(null);
                  setQ("");
                  onPick({ name: placeLabel(h), lat: h.lat, lon: h.lon, tz: h.tz });
                }}
              >
                {placeLabel(h)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function WeatherEditor({ settings, update }: WidgetProps<"weather">) {
  return (
    <div className="space-y-3">
      <div>
        <Label>Location</Label>
        <p className="text-sm">{settings.location ? settings.location.name : "Not set"}</p>
        <LocationPicker onPick={(location) => update({ ...settings, location })} />
      </div>
      <div className="max-w-40">
        <Label htmlFor="weather-units">Units</Label>
        <Select
          id="weather-units"
          className="h-9"
          value={settings.units}
          onChange={(e) => update({ ...settings, units: e.target.value === "C" ? "C" : "F" })}
        >
          <option value="F">°F</option>
          <option value="C">°C</option>
        </Select>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ clock */

const COMMON_ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "UTC",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Kolkata",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Australia/Sydney",
];

function allZones(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  try {
    return fn ? fn("timeZone") : COMMON_ZONES;
  } catch {
    return COMMON_ZONES;
  }
}

function ClockWidget({ settings }: WidgetProps<"clock">) {
  const now = useClientNow(1000);
  const prefs = useQuery({ queryKey: ["time-prefs"], queryFn: () => getTimePrefs() });
  const hour24 = prefs.data?.clockStyle === "military";
  const face = now ? clockFace(now, { ...settings, hour24 }) : null;
  return (
    <div data-testid="clock" data-ready={face ? "true" : "false"}>
      <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">{face ? face.time : "–:–"}</p>
      <p className="mt-1 text-sm text-muted">{face ? face.date : "\u00a0"}</p>
      {face?.zoneLabel ? <p className="text-xs text-subtle">{face.zoneLabel}</p> : null}
      {face?.second ? (
        <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-border pt-3">
          <span className="truncate text-sm">{face.second.label}</span>
          <span className="text-xl font-semibold tabular-nums">
            {face.second.time}
            {face.second.weekday ? (
              <span className="ml-1 text-xs font-normal text-muted">{face.second.weekday}</span>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ClockEditor({ settings, update }: WidgetProps<"clock">) {
  const [zones] = useState(allZones);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <Label htmlFor="clock-tz2">Second time zone</Label>
        <Select
          id="clock-tz2"
          className="h-9"
          value={settings.tz2}
          onChange={(e) => update({ ...settings, tz2: e.target.value, label2: e.target.value ? settings.label2 : "" })}
        >
          <option value="">None</option>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, " ")}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="clock-label2">Label</Label>
        <Input
          id="clock-label2"
          className="h-9"
          value={settings.label2}
          disabled={!settings.tz2}
          maxLength={40}
          placeholder={settings.tz2 ? zoneCity(settings.tz2) : ""}
          onChange={(e) => update({ ...settings, label2: e.target.value })}
        />
      </div>
      <p className="text-xs text-muted sm:col-span-2">AM/PM or 24-hour time follows the shop's time settings and this device's local time.</p>
    </div>
  );
}

/* ------------------------------------------------------------ quick links */

function LinksWidget({ settings, ctx }: WidgetProps<"links">) {
  if (!settings.links.length) {
    return (
      <p className="text-sm text-muted">
        No links yet.{" "}
        <button type="button" className="text-fg underline-offset-2 hover:underline" onClick={() => ctx.customize("links")}>
          Add some
        </button>
        .
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border" data-testid="me-links">
      {settings.links.map((l, i) => (
        <li key={`${i}:${l.url}`}>
          <a
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 py-2 text-sm text-fg hover:underline max-sm:min-h-10"
            title={l.url}
          >
            <ExternalLink className="size-4 shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{l.name}</span>
            <span className="hidden max-w-40 shrink-0 truncate text-xs text-muted sm:inline">
              {new URL(l.url).hostname}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function LinksEditor({ settings, update }: WidgetProps<"links">) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [err, setErr] = useState("");
  const full = settings.links.length >= LINKS_MAX;

  function add(e: FormEvent) {
    e.preventDefault();
    const clean = normalizeUrl(url);
    if (!clean) {
      setErr("Use a web address that starts with http:// or https://.");
      return;
    }
    update({ links: [...settings.links, { name: name.trim() || new URL(clean).hostname, url: clean }] });
    setName("");
    setUrl("");
    setErr("");
  }

  function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= settings.links.length) return;
    const next = [...settings.links];
    [next[i], next[j]] = [next[j], next[i]];
    update({ links: next });
  }

  return (
    <div>
      {settings.links.length ? (
        <ul className="mb-3 divide-y divide-border rounded-sm border border-border">
          {settings.links.map((l, i) => (
            <li key={`${i}:${l.url}`} className="flex items-center gap-2 px-2 py-1.5">
              <Input
                className="h-8 w-40 shrink-0"
                value={l.name}
                maxLength={LINK_NAME_MAX}
                aria-label="Link name"
                onChange={(e) =>
                  update({ links: settings.links.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })
                }
              />
              <span className="min-w-0 flex-1 truncate text-xs text-muted" title={l.url}>
                {l.url}
              </span>
              <button type="button" className="px-1 text-muted hover:text-fg" onClick={() => move(i, -1)} aria-label="Move up">
                ↑
              </button>
              <button type="button" className="px-1 text-muted hover:text-fg" onClick={() => move(i, 1)} aria-label="Move down">
                ↓
              </button>
              <button
                type="button"
                className="text-muted hover:text-danger"
                onClick={() => update({ links: settings.links.filter((_, k) => k !== i) })}
                aria-label={`Remove ${l.name}`}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form onSubmit={add} className="flex flex-wrap gap-2">
        <Input
          className="h-9 w-40"
          placeholder="Name"
          value={name}
          maxLength={LINK_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          aria-label="New link name"
          disabled={full}
        />
        <Input
          className="h-9 min-w-48 flex-1"
          placeholder="https://…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="New link address"
          disabled={full}
        />
        <Button type="submit" size="sm" variant="secondary" disabled={full || !url.trim()}>
          <Plus className="size-4" aria-hidden />
          Add
        </Button>
      </form>
      {full ? <p className="mt-2 text-xs text-muted">{LINKS_MAX} links is the limit.</p> : null}
      {err ? <p className="mt-2 text-xs text-danger">{err}</p> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ notes */

function NotesWidget({ settings, update }: WidgetProps<"notes">) {
  const [text, setText] = useState(settings.text);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(text);
  latest.current = text;
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (latest.current !== settings.text) update({ text: latest.current });
    },
    // flush once on unmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return (
    <div>
      <Textarea
        value={text}
        maxLength={NOTE_MAX}
        rows={7}
        placeholder="Jot something down. It saves as you type."
        aria-label="Notes"
        data-testid="me-notes"
        className="resize-y bg-raised/40"
        onChange={(e) => {
          const v = e.target.value.slice(0, NOTE_MAX);
          setText(v);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => update({ text: v }), 500);
        }}
      />
      <p className="mt-1 text-right text-[11px] text-muted">
        {text.length.toLocaleString()} / {NOTE_MAX.toLocaleString()}
      </p>
    </div>
  );
}

/* --------------------------------------------------------------- settings */

function SettingsWidget() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="min-w-0 flex-1 text-sm text-muted">Colors, catalogs, temperature, assistant and chat.</p>
      <Link
        to="/me/settings"
        search={{ tab: "profile" }}
        className="inline-flex h-9 items-center rounded-sm border border-border px-4 text-sm font-medium text-fg hover:bg-raised max-sm:h-10"
        data-testid="me-settings-link"
      >
        Open settings
      </Link>
    </div>
  );
}
