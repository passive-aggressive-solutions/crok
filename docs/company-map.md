# Company Map

Apps > Company Map (`/apps/company-map`, screen S-785) is a private globe for one company. It shows:

| Layer | Marker | Where the rows come from |
| --- | --- | --- |
| Offices | Square with a building icon. The main office is larger and carries a MAIN tag. | Office locations (CROKPIT). Active offices only. |
| Worksites | Triangle with a briefcase icon. | Open jobs. The address is a worksite address typed on the map for that job, else the address on the job's CRM account. |
| Prospects | Diamond with a handshake icon. | CRM accounts of kind prospect, and any account with an open lead or quote. |
| Favorites | Circle with a category icon (restaurant, hotel, coffee, fuel, supplier counter, parking, other). | Added by people in the company (`visibility = 'company'`) or kept private (`visibility = 'personal'`, optionally shared via `shared_with`), with 1 to 5 star ratings, notes, and comments with thumbs. |
| Live Devices | Hexagon with a beacon icon (dimmed with a dashed label when offline or stale). | Software-owner-only layer backed by a self-hosted Traccar server, showing each device's latest reported position, status, last seen time, and battery level. |

Every layer has a checkbox with its shape and name. Shape, icon, and words carry the meaning. Color is never the only cue. Labels show from zoom 3.5, on hover, and on the selected pin.

The list beside the map is the shared tree. Each row has a … menu and a right-click menu with only the actions the person can take. Near me asks the browser for a location on that tap only. The point stays in the page to sort the list and is never sent or saved. Directions open the device's own maps app (`maps:` on Apple devices, `geo:` elsewhere). Browser geolocation is never stored; optional live device tracking is strictly server-backed via Traccar and visible only to the software owner.

The toolbar Zoom menu is Region, City, Neighborhood, or Street. Neighborhood is the start. A list row, a pin, Near me, and any other jump to one place land at that stop. The choice is stored on this device for the signed-in person. The first view, which frames every pin, does not use it.

This page is not the owner-only host network map.

## Who can do what

| Action | Who |
| --- | --- |
| Open the map | Everyone in the company, unless a role turns S-785 off. |
| See worksites | People who can open Jobs (S-410). |
| See prospects | People who can open CRM (S-450). |
| Add a favorite, rate, comment, give a thumb | Everyone who can open the map except the Viewer role. |
| Read comments and thumbs | Everyone who can open the map, Viewer role included. |
| See a personal favorite | Only the person who added it and users explicitly listed in `shared_with` (hidden even from moderators). |
| Edit or delete a favorite | Company favorites: the person who added it, or Owner/Admin/managers/developers. Personal favorites: only the person who added it. |
| See Live Devices | Software owner only; the server returns `{ enabled: false, devices: [] }` for everyone else without revealing whether tracking is configured. |
| Edit or delete a comment | The person who wrote it. Owner, Admin, managers, and developers moderate every comment. |
| Place, drag, or clear a pin | Offices: Owner, Admin, or CROKPIT edit. Worksites: Job edit. Prospects: CRM edit. |

One rating per person per favorite. The average is shown to one decimal with the number of people. The database lets a person write only their own rating. Deleting a favorite removes its ratings.

## Comments and thumbs

Row menu > Rate & comments… opens one compact dialog with two tabs: Ratings (the stars, unchanged) and Comments (n). People without the right to rate see Comments… and can read, not write.

- A person can post any number of comments on a favorite (1 to 1000 characters). The newest three show first, and Show all opens the rest, so the dialog has no scroll of its own.
- Each comment has a thumbs up and a thumbs down with a count. Tapping the thumb you already gave clears it. Tapping the other one switches to it. One thumb per person per comment. The icon fills and the border changes when the thumb is yours, so color is never the only cue.
- Edit and Delete show on a comment for its author and for moderators. A comment that was changed after posting says edited. Times are on the device clock.
- Deleting a comment removes its thumbs. Deleting a favorite removes its ratings, comments, and thumbs.
- The star ratings stay as they are. Comments and thumbs are separate from the short comment on a star rating.

## Data

Migration `0262_company_map.sql` adds three tables. Migration `0271_company_map_comments.sql` adds two more. Each has forced row security scoped to `crok.shop_id`. Every request sets the shop through `withShopScope`.

- `company_map_geo` caches a point for an office, a job, or a prospect, with the address it came from. A changed address is looked up again. A hand-placed pin (source manual) is kept until someone clears it. A lookup with no match is remembered for that address.
- `company_map_favorites` holds favorites and who added them.
- `company_map_ratings` holds one rating per person per favorite.
- `company_map_favorite_comments` holds the comments on a favorite and who wrote each. The database lets a person add a comment only as themselves. Editing and deleting are checked in the app (author or moderator), the same as favorites.
- `company_map_comment_votes` holds one thumb (1 up, -1 down) per person per comment. The database lets a person write only their own thumb.

The existing office, job, and CRM tables are read, never changed. The company archive owns the five tables under the `company-map` module. Down paths: `migrations/down/0262_company_map.sql` and `migrations/down/0271_company_map_comments.sql`.

## Basemap

The map uses MapLibre GL JS with the globe projection. No outside map service is called and there are no API keys or per-view fees.

- **Default:** a bundled world outline (Natural Earth country shapes, public domain). Works offline. Good enough to see offices and worksites by region. The outline has no street names. The camera can still move in to the Street stop so a chosen place fills the view.
- **Streets:** a Protomaps `.pmtiles` file built from OpenStreetMap. CROK serves it at `/api/company-map-tiles` behind sign-in and the S-785 screen rule, with HTTP Range requests.

The globe needs WebGL2. When the browser does not offer it (LibreWolf often does not), the page switches to a flat 2D map of the same bundled outline, with the same pins, clicks, and filters. A notice reads "2D view (WebGL unavailable)". Street tiles stay off in that mode because they also need WebGL. When WebGL2 is present, a 2D map / 3D globe control can switch views.

A full planet file is over 100 GB. Most companies need one region:

| Extract | Typical size |
| --- | --- |
| World to zoom 6 | about 1 GB |
| One US state to zoom 15 | 1 to 5 GB |
| A group of states | 5 to 20 GB |
| Planet to zoom 15 | over 100 GB |

### Operator steps (basemap)

1. On a machine with internet, get the `pmtiles` command line tool (BSD-3, from the Protomaps project).
2. Cut a region from a recent Protomaps planet build, for example `pmtiles extract <planet build URL> region.pmtiles --bbox=<west>,<south>,<east>,<north> --maxzoom=15`.
3. Copy `region.pmtiles` to the app host, for example `/srv/crok-map/region.pmtiles`, owned by root, readable by the `crok` group (mode 640).
4. Create `/etc/crok/env.d/company-map.env` (mode 640 `root:crok`) with `CROK_MAP_PMTILES_PATH=/srv/crok-map/region.pmtiles`.
5. Optional street and place names: copy a folder of MapLibre font glyphs (for example the Protomaps basemaps-assets `fonts` folder, which includes `Noto Sans Regular`) to `/srv/crok-map/fonts` and add `CROK_MAP_GLYPHS_DIR=/srv/crok-map/fonts`.
6. Restart the app service. Open Apps > Company Map and zoom into the region.

Optional, for large files: let nginx send the bytes. Add an internal location and set `CROK_MAP_PMTILES_ACCEL=/_crok_tiles` next to `CROK_MAP_PMTILES_PATH`. CROK still checks sign-in first.

```
location /_crok_tiles/ {
  internal;
  alias /srv/crok-map/;
}
```

`CROK_MAP_PMTILES_URL` points at a LAN-only tile host instead. CROK fetches it on the server side, so the browser never talks to that host.

## Geocoding

Addresses are turned into points only by a geocoder this install names. Nothing goes to Google or another public service.

- `CROK_GEOCODER_URL` is the base address of a self-hosted Nominatim or Photon server on the LAN.
- `CROK_GEOCODER_KIND` is `nominatim` or `photon`. Unset tries both paths.
- A public geocoder address is refused unless `CROK_GEOCODER_ALLOW_PUBLIC=1`. Leave it unset.

Without a geocoder, or when it does not answer, people place pins by hand: a row menu > Place pin on map, then click the map, or right-click the map > Put … here. Select a pin and drag it to correct it. The server looks up at most eight records per page load, and only records with an address and no cached answer.

### Operator steps (geocoder)

1. Run Photon (Apache-2.0) or Nominatim (GPL-2.0, run as a separate service, not linked into CROK) on a LAN host with an import for the same region as the basemap.
2. Keep it off the internet. Allow the CROK app host only.
3. Add `CROK_GEOCODER_URL=http://<geocoder host>:<port>` and `CROK_GEOCODER_KIND=photon` (or `nominatim`) to `/etc/crok/env.d/company-map.env`.
4. Restart the app service. Open the map; records with an address fill in a few at a time.

`crok doctor` lists every name above as set or missing and never prints a value.


## Personal favorites

Favorites default to `visibility = 'company'`, visible to everyone who can open the map. Setting `visibility = 'personal'` keeps a favorite private to its creator and any user IDs explicitly listed in `shared_with`. Moderators cannot see or edit another person's personal favorites.

## Live Devices (Traccar)

An optional **Live Devices** layer reads the latest device positions from a self-hosted Traccar server on the server side only (never exposing credentials or raw Traccar attributes to the browser).

- Gated strictly to the software owner on the server; all other users receive an empty disabled response.
- Each plotted device renders as a hexagon with a beacon icon (dimmed when offline or stale for more than 30 minutes) and refreshes periodically in place.
- Only safe normalized fields (`id`, `name`, `status`, `lastUpdate`, `lat`, `lng`, `fixTime`, `accuracy`, `speed`, `course`, `batteryLevel`) ever leave the server.

## Shared packages (`@crok/module-host` & `@crok/globe`)

The portable globe core, React 3D/2D map components, framework-free Web Component, and public landmark catalog are extracted into two workspace packages so multiple hosts share one codebase:

- `packages/module-host` (`@crok/module-host`): minimal typed host contract (`ModuleIdentity`, `GlobeFavoritesAdapter`, `GlobeTrackingAdapter`, `GlobeBasemapConfig`, `GlobeGeocoderAdapter`, `ModuleAuditLogger`, theme tokens).
- `packages/globe` (`@crok/globe`):
  - `@crok/globe`: pure types, favorite visibility/sharing rules, Web Mercator & view helpers, Traccar device normalizer, and the anonymous landmark catalog.
  - `@crok/globe/react`: `CompanyGlobe` (MapLibre GL JS 3D globe), `CompanyMapFlat` (WebGL-free 2D fallback), and marker primitives used directly by `/apps/company-map`.
  - `@crok/globe/element`: framework-free `<crok-globe mode="landmark-viewers">` custom element for static/Astro sites.
  - `@crok/globe/landmarks`: ISO-3166-1 country and US-state public landmark catalog with a single common indicator and zero visitor metadata.
