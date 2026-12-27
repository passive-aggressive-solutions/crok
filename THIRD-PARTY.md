# Third-party notices

CROK ships these libraries in the browser for drawing preview.

| Piece | License | How it is used |
| --- | --- | --- |
| [dxf-viewer](https://github.com/vagran/dxf-viewer) 1.0.51 | MPL-2.0 | Preview of one DXF in the browser. The maintained package is MPL-2.0. The 1.0.0 release was MIT. CROK does not change the library source. |
| [three.js](https://github.com/mrdoob/three.js) | MIT | Used by dxf-viewer for the WebGL view. |
| [Liberation Sans Regular](https://github.com/liberationfonts/liberation-fonts) | SIL OFL 1.1 | Bundled TTF so the drawing preview can render TEXT, MTEXT, and ATTRIB. The license is in `src/lib/engineering/fonts/LICENSE`. |

The company map ships these libraries and data:

| Piece | License | How it is used |
| --- | --- | --- |
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) 6.x | BSD-3-Clause | Globe map in the browser. Its own dependencies are BSD, ISC, MIT, or MIT OR Apache-2.0. |
| [PMTiles](https://github.com/protomaps/PMTiles) | BSD-3-Clause | Reads a self-hosted `.pmtiles` basemap with Range requests. |
| [world-atlas](https://github.com/topojson/world-atlas) | ISC (data: Natural Earth, public domain) | Bundled world outline when no basemap file is set. |
| [topojson-client](https://github.com/topojson/topojson-client) | ISC | Turns the world outline into map shapes. |
| OpenStreetMap data in an operator-supplied `.pmtiles` file | ODbL | Not in the repository. The map shows the attribution. |

LibreDWG (`dwg2dxf`, package `libredwg-tools`) is GPLv3. It is not an npm dependency, not linked, and not bundled into the client. The app host may install it and CROK starts it as a separate process with a private temp directory, a time limit, and a size limit. See `docs/drawing-preview.md`.
