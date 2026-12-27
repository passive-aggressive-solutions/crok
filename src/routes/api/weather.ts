import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * ME Weather card forecast for signed-in users. The server calls Open-Meteo (falling back
 * to api.weather.gov), with a timeout and a 15 minute cache, so browser blockers and
 * provider hiccups don't break the card. Read only.
 */
export const Route = createFileRoute("/api/weather")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const u = new URL(request.url).searchParams;
        const lat = Number(u.get("lat"));
        const lon = Number(u.get("lon"));
        const units = u.get("units") === "C" ? "C" : "F";
        const { validCoords } = await import("@/lib/weather-core");
        if (!validCoords(lat, lon)) return Response.json({ error: "bad coordinates" }, { status: 400 });
        const { loadWeather } = await import("@/lib/weather.server");
        try {
          const w = await loadWeather(lat, lon, units);
          return Response.json(w, { headers: { "cache-control": "private, max-age=600" } });
        } catch {
          return Response.json({ error: "weather unavailable" }, { status: 502, headers: { "cache-control": "no-store" } });
        }
      },
    },
  },
});
