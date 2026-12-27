# Drawing preview

The Library tab is the one drawing list, with compact search, status, and checkout filters. Checkout can show any file, files that are out, or only yours. Old Checked out and Browse links open Library with the checked-out filter.

Opening a file previews it when it is small enough.

- DXF is drawn in the browser with dxf-viewer (MPL-2.0) and three.js (MIT).
- DWG is converted to DXF on the server by `dwg2dxf`, then drawn the same way. The DXF is cached on the engineering volume next to the revision.
- PDF and images are shown when they are under the browser cap.
- A larger file shows its name, size, and checkout state. The sentence is: File too large to preview, download instead.
- Other failures name the cause: Converter not installed, Not a valid DWG file, Unsupported DWG version, Conversion timed out, File missing from the vault, or Viewer could not draw this file. A file that is not a drawing still says: Preview not available, download instead.
- The full viewer uses WebGL. When the browser blocks WebGL (LibreWolf asks per site), or the full viewer fails, the preview switches to the basic view: the same DXF scene drawn on a 2D canvas, with Fit, Zoom, drag to pan, the wheel to zoom, and the same Layers button. A note above it says it is the basic view and that allowing WebGL for the site gives the full view. Text, including title-block attributes, is drawn in both views with the bundled Liberation Sans font, a stand-in for the drawing's original fonts. Letter spacing in a title block can differ slightly from the original. The font is a hashed app asset, not a new public route. The basic view adds no server work, route, or host program. It uses the same preview call and the same cached DXF.
- One bad entity does not blank the drawing. The viewer drops that entity and draws the rest. Parsing stays on the main thread, so the page does not need a worker.
- LibreDWG 0.13 writes a layer color as a negative group 62 even when the layer is on. The preview treats that sign as on. A DXF that did not come from LibreDWG still treats a negative layer color as off.
- A layout viewport is applied before the picture is drawn, so model-space text and geometry sit on the sheet with the paper-space border. A drawing saved in model space, one with no layout viewport, or a viewport that is already one-to-one, is left as it is.

Fit, Zoom in, and Zoom out sit on one row with Layers. The button reads Layers N/M, visible over total. It opens the list under the button. A checkbox toggles that layer. A click on the name shows only that layer, and a second click on the name puts the previous layers back. Each row has the layer's color and its name. The choice is remembered in this browser for that person and that file. A layer the file did not have last time stays visible.

Drawing markup (a change request over a drawing) has its own page: `docs/drawing-markup.md`. It is off until a company turns it on.

Compare is read-only. Open it from the Compare tab, from Set as A or Set as B in a row menu, or from Compare on the Library tree or list: check A, then B, then Compare A and B. Pick the older drawing as A and the newer one as B, then Compare. It places them side by side with one pan and zoom, or draws an overlay. The overlay uses the same flattened scene as the basic view, including block inserts and filled shapes. It never relies on color alone: only in A is dashed, only in B is thick and solid, on both is thin, and a legend names each one in words. Content that is only on the newer side is Only in B (added). Nothing is merged. Compare draws on a 2D canvas, so it works without WebGL. Layers that a converted DXF marks off or frozen still draw until the Layers list hides them.

In Compare, one Layers N/M button sits on the toolbar next to Fit, Swap A/B, and Link zoom. It covers both drawings and lists the layers of A and B together (the union). The popover, checkbox, solo, and color rules are the same as in the viewer. The choice is remembered in this browser for that person and that pair of files, and Swap A/B does not change it.

Link zoom (Side by side only) is on by default. On: pan and zoom in either pane move the other, in drawing coordinates. Off: each pane pans and zooms on its own, and Fit still fits both. Turning it off starts both panes at the same view. Turning it back on makes the second pane follow the first. The choice is remembered in this browser for that person. Overlay and Changes have one pane, so the button is hidden there.

The header tabs are Library, Compare, and Settings. ?tab=checkout, ?tab=browse, and /engineering/checkout still open Library with Checkout set to Checked out.

## Markup

When drawing markup is on for the company, a DXF preview shows a Markup button that adds a mark layer over the drawing. See `docs/drawing-markup.md`. The viewer exposes a small projection (drawing point to screen point and back) for both the WebGL viewer and the basic 2D view, and the layer reads it every frame, so it needs no viewer events.

## Limits

- Browser preview cap: 8 MB.
- DWG conversion cap: 32 MB and 20 seconds.
- The converter's environment is `PATH`, `LANG`, and `TMPDIR` only.

## Access

Every preview and compare call checks that Engineering is open and that the person can view drawings. A closed module or a person with no Engineering access gets the same not-found answer as an unknown path.

## Host setup

On each staging and production app host:

```bash
sudo apt-get install libredwg-tools
# or, from the installer:
sudo crok module enable engineering
```

`dwg2dxf` must be on `PATH`. Set `CROK_DWG2DXF` only when the binary lives somewhere else. The value may contain letters, numbers, dots, slashes, underscores, and hyphens.

LibreDWG is GPLv3. Keep it as that separate program. Do not vendor it into the CROK bundle.

Diagnostics lists LibreDWG. Missing `dwg2dxf` leaves Engineering open and turns DWG preview off. The same program reads a title block during import planning. The preview says title block unavailable, and the CSV values still import.

## Title block on import

Import planning runs `dwg2dxf` on each DWG, in a private temp directory, with the same time limit and size limit as preview. The vault path is not an argument. A folder import runs only when the file sits under `CROK_DRAWING_IMPORT_ROOTS`. A zip is copied into that temp directory first.

The shop tag map, on Engineering → Title block, sends ATTRIB tags and HEADER `$CUSTOMPROPERTY` values onto drawing number, title, description, revision, and material. A blank CSV cell is filled. A CSV cell that already has text stays. DWG properties fill a cell only when the title block did not. An admin can turn the read off for the shop. The built-in tags are `DWG_NO`, `DWGNO`, `PART_NO`, `TITLE`, `DESC`, `DESCRIPTION`, `REV`, `REVISION`, `MATERIAL`, and `MATL`.

## Load test

```bash
node --experimental-strip-types scripts/seed-drawing-load.mjs --shop SHOP --user USER
node --experimental-strip-types scripts/seed-drawing-load.mjs --shop SHOP --user USER --cleanup
```

The script refuses when `CROK_ENVIRONMENT` is prod, or when `CROK_DATASET_PREFIX` is missing or is not a staging prefix. It writes through `storeDrawing`. Names start with `LOADTEST-` and the discipline is `loadtest`. Cleanup deletes only those rows and logs the CLI delete. The Remove load test button in Settings, on the Keep tab, spends a step-up grant. Step-up opens only when that button is clicked.

Turn Engineering to live or beta first, with the engineering volume assigned and file scan answering. `--count` defaults to 2000, `--cap-gb` to 15, `--real` to 20. Real samples are generated DXF, PNG, and PDF under CC0-1.0. `--manifest path` writes the source and license for each one.
