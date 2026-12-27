# Northline Integration, controls division: v2 concept site (source)

A concept for what Northline Integration's controls division site could become. It is shown only inside CROK at the hidden,
owner-only lab page, next to the clone of the current site. Nothing here is a claim made by Northline: capabilities are written
as what the division offers, project tiles are generic representative profiles with no client names, and there are no
testimonials, certifications or awards. The forms are demo only: they send nothing and store nothing.

Contact details (email, phone, the two Tennessee offices) are Northline's own public business details, the same ones the
current-site clone uses. Photos are original AI-generated art made for this concept (no Northline photos or logo files).

## Swap slots

Filled on 2026-12-13: all six slots. The four 3D slots hold the 3D technician's renders (img/3d-*-{720,1280}.webp, Render.astro;
the panel render was cropped from 1280x549 to 973x549 to drop its side bands). The two dashboard slots hold same-origin
lazy iframes (dash/dash-line-oee.html, dash/dash-fleet.html, Dash.astro). Slot.astro stays for any future placeholder.

Placeholders a teammate fills later carry `data-slot`. Search the source for `<Slot` to find them all:

| Slot id | Kind | Where |
|---|---|---|
| `3d-hero-cell` | 3D render or model (robot cell) | home page |
| `3d-mower` | 3D render or turntable of the mower R&D rig | /edge-ai/ |
| `3d-panel` | 3D render of a control panel layout | /services/plc-hmi-scada/ |
| `3d-part-preview` | 3D part preview viewer | /parts/ |
| `dash-line-oee` | Reporting dashboard embed (line OEE and downtime) | home page and /services/plc-hmi-scada/ |
| `dash-fleet` | Reporting dashboard embed (autonomy test-fleet telemetry) | /edge-ai/ |

An embed should be a static HTML file dropped into this site (same origin), so the lab CSP (default-src 'self') allows it.

## Favicon

The Northline favicon set (Variant D, 2026-12-14) lives in lab-sites/concept/icons/ with the first 8 hex of each file's sha256 in its name, so a changed icon is a new URL. Only the v2 pages link to it; CROK's own favicon is untouched.

## Logo

The header shows the Northline logo (Variant D, Family DNA) lockup for dark backgrounds, and the footer shows the endorsed lockup ("a sample construction company") for dark backgrounds. Both are SVG files in lab-sites/concept/icons/ with the first 8 hex of the file's sha256 in the name. The header and footer markup is in src/layouts/Base.astro.

## Rebuild

    cp -r lab-sites/concept-src <scratch> && cd <scratch>
    node <crok>/scripts/lab-sites.mjs v2-unpack public/img     # the photos (lab-sites/concept/img) into public/img, the favicons into public/icons
    npm install astro@5 && npx astro build
    node <crok>/scripts/lab-sites.mjs v2 dist                  # writes <crok>/lab-sites/concept
