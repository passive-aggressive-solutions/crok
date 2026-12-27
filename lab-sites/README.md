# Sample sites (hidden demo)

Three small static sites shown at `/lab/sites` in CROK. The page and every file are owner only (the software owner's
login). Anyone else, signed in or not, gets a plain 404. The page is in no menu, nav, sitemap or search, and it is
reached by clicking the CROK logo five times quickly.

| Folder | What it is |
|---|---|
| `astro-src/` | Astro 5 source of the generic site ("Sample Controls Integration Co.", a made-up company, 13 pages). |
| `sample/` | The built generic site. Links are rewritten to `/lab/sites/sample/`. |
| `preview-replacements.json` | The find-and-replace map for the Northline preview. Plain strings, applied top to bottom, each with a reason. |
| `preview/` | `sample/` after the map. Generated, never edited by hand. `preview/replacements.json` is a copy of the map. Its last rule adds the lab switch to v2. |
| `concept-src/` | Astro 5 source of the v2 concept: a full replacement site for Northline's controls division (19 pages). Its README lists the swap slots. |
| `concept/` | The built v2 site. Links are rewritten to `/lab/sites/concept/`. Photos are base64 text (`img/*.webp.b64`), served as image bytes. Generated, never edited by hand. |

The Northline preview uses Northline Integration's public business details (name, tagline, phone, email, both offices, careers
and consultation blurbs) read from northline.example on 2026-12-12. No Northline photos or logo files are copied; the
name shows as a text wordmark.

The v2 concept uses the same public contact details and its own AI-generated photos (no Northline photos or logo files). Its project tiles are generic, with no client names, testimonials, certifications or awards. The gallery has a switch that flips one frame between the current clone and v2, and both sites carry a small "Lab: Current | v2" switch.

The forms are demo only. They send nothing and store nothing, and the response headers block any form post.

## Rebuild

```
# in astro-src (Astro is not a CROK dependency; use a scratch copy)
npm install astro@5 && npx astro build
# in the CROK repo
node scripts/lab-sites.mjs sample <path to the astro dist>
node scripts/lab-sites.mjs preview
node scripts/lab-sites.mjs check

# v2: copy concept-src to a scratch folder, then
node <crok>/scripts/lab-sites.mjs v2-unpack <scratch>/public/img
npm install astro@5 && npx astro build
node <crok>/scripts/lab-sites.mjs v2 <scratch>/dist
```

The files are inlined into the server build by Vite (`import.meta.glob`, like migrations), so they are not in the
public folder. They are served only by `src/routes/lab.sites.$.ts`.
