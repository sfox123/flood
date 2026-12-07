# IWMI Flood Intelligence

A global flood archive and 3D flood replay on real satellite imagery, built
with **Next.js 16 (App Router)** and **CesiumJS**.

- **World archive**: every flood from 1900 to 2025 on one of two maps, with a
  switch between them (the flat map wraps into the globe):
  - a **flat map** (light theme) of 1,341 river basins (HydroBASINS level 4),
    shaded white to navy by the number of floods, deaths, people affected,
    damage, or floods nobody recorded; click a basin for its floods;
  - a **globe** (dark theme) where floods are grouped into H3 hexagon cells,
    drawn as a flat mosaic (or light beams, a heat glow, pulsing dots or
    extruded columns).
  Zoom in and either map resolves into individual events. A timeline along the bottom filters by year and can play through
  125 years of floods.
- **3D replay**: pick any flood and the app flies to it, samples the terrain,
  and raises data-driven flood water over real relief and imagery. A
  hydrograph drives the water level day by day; the shader clips the water to
  the satellite flood extent and can colour it by depth. Includes a climate
  stress test (+15%, +30%, breach), a before/after swipe against NASA MODIS
  false colour imagery for the replay day, and settlement margins for curated
  events.
- **Clean data adapters** for EM-DAT, DesInventar, UNDRR DELTA Resilience,
  Dartmouth Flood Observatory, the Global Flood Database (MODIS, Earth
  Engine), Copernicus GFM and GloFAS. Records from different databases are
  merged into one event with every source kept as a "witness".

> **Sample data.** Until you connect a real source, the app runs on clearly
> labelled sample data: 26 landmark floods with approximate figures rounded
> from public reporting, plus 2,400 synthetic events. A "SAMPLE DATA" flag
> shows in the top bar, every dossier is badged, and the Sources tab says what
> is in use. Do not quote numbers from the sample.

---

## Run it locally

Requirements: **Node.js 20.9 or newer** and an internet connection (the map
streams satellite and terrain tiles from Esri, AWS, NASA and EOX).

```bash
cd iwmi-flood-app
npm install        # also copies Cesium's static files into public/cesium
npm run dev        # http://localhost:3000
```

For a production build: `npm run build && npm start`.

Optional: copy `.env.example` to `.env.local` and add a free
[Cesium ion](https://ion.cesium.com) token as `NEXT_PUBLIC_CESIUM_ION_TOKEN`
for sharper terrain (Cesium World Terrain). You can also paste a token into
the Layers panel at runtime. Without one the app uses free AWS terrain.

**Why it has to run on your machine (or Vercel), not in a preview pane:**
Cesium uses web workers and WebGL, and the map needs to reach the tile
servers. Sandboxed previews usually block one or both, so you would see an
empty blue globe.

### Troubleshooting

| Symptom | Fix |
|---|---|
| "Could not load /cesium/Cesium.js" | `public/cesium` is missing. Run `npm install` again (or `node scripts/copy-cesium.mjs`). |
| Blue globe, no imagery | The tile servers are blocked by your network or proxy. Try another basemap in the Layers panel. |
| Flat terrain / replay fails | AWS terrain tiles (`s3.amazonaws.com/elevation-tiles-prod`) are blocked. Add a Cesium ion token. |
| Blank page on an old laptop | WebGL is disabled. Use a recent Chrome or Edge with hardware acceleration on. |

---

## Deploy to Vercel

1. Push this folder to a GitHub repository (it already has a `.gitignore`;
   `public/cesium` is regenerated on install and is not committed).
2. In [vercel.com/new](https://vercel.com/new), import the repository. The
   framework is detected as Next.js; keep the default build command
   (`npm run build`) and install command (`npm install`, which runs the
   Cesium copy step).
3. Add environment variables in **Project → Settings → Environment
   Variables** (all optional): `NEXT_PUBLIC_CESIUM_ION_TOKEN`, and any data
   source settings from `.env.example`.
4. Deploy.

Or from the command line: `npm i -g vercel && vercel` (first run links the
project), then `vercel --prod`.

Notes:
- EM-DAT's licence forbids redistributing the raw data. Do not commit your
  EM-DAT export to a public repository. For a public deployment, keep it in a
  private repo, or serve aggregated figures only.
- The data is not in the repository. Production reads `data/derived/` from a
  private S3 bucket (see below).

### Production data (private S3 bucket)

The licensed data never goes into git. The live site reads the derived files
from the private bucket `iwmi-flood-intelligence-data` (us-east-1, public
access blocked, encrypted, versioned), prefix `derived/`. Vercel signs in with
OIDC and assumes the read-only role `flood-vercel-data-reader`, so no AWS keys
are stored anywhere. The role trusts only this project's production and
preview deployments (`oidc.vercel.com/sfox123s-projects`).

Vercel environment variables (production and preview):

| Variable | Value |
|---|---|
| `FLOOD_DATA_BUCKET` | `iwmi-flood-intelligence-data` |
| `FLOOD_DATA_REGION` | `us-east-1` |
| `FLOOD_DATA_ROLE_ARN` | `arn:aws:iam::923848131456:role/flood-vercel-data-reader` |

On first use a server instance downloads the files it needs into its temp
folder (`src/lib/data/remote.ts`); footprints are fetched one flood at a time.
Locally, with `data/derived/` on disk, nothing is fetched.

To refresh production after rebuilding the data (needs `aws login` with an
account that can write to the bucket):

    python scripts/build_derived.py
    npm run data:upload

---

## Project structure

```
app/
  page.tsx, layout.tsx, globals.css   App shell and the glass HUD styles
  api/events/route.ts                 Merged events from all configured sources
  api/sources/route.ts                Status of every adapter
  api/hydrograph/[id]/route.ts        GloFAS hydrograph for a replay (if fetched)
  api/basins/route.ts                 River basins for the flat map (HydroBASINS)
  api/footprint/route.ts              Observed flood footprint of one flood (GFD / GFM)
src/components/
  FloodApp.tsx      Loads data, lays out the HUD
  Globe.tsx         Mounts Cesium, syncs the store to the globe, replay clock
  TopBar.tsx        IWMI logo, view switch, headline numbers
  LayersPanel.tsx   Basemaps, terrain, layers, filters, replay controls
  StatsPanel.tsx    Dossier, analytics, sources tabs
  Dock.tsx          1900–2025 timeline (world) and hydrograph (replay)
  MapLegend.tsx     Map legend and the flat / globe switch
  Swipe.tsx         Before/after split handle
src/lib/
  types.ts          FloodEvent and source schemas
  store.ts          App state (zustand)
  replay.ts         Hydrograph and satellite-coverage helpers
  basins.ts         Loads the basins, places each flood in one, sums the measure
  footprint.ts      Observed footprints for the replay: fetch, framing, rasterising
  cesium/
    loader.ts       Loads /cesium/Cesium.js at runtime (no bundling)
    controller.ts   Owns the viewer: imagery, terrain, camera, pins, picking
    hex.ts          H3 aggregation and colour ramps
    basinLayer.ts   River basins: the flat map's shading, the globe's land
    hotspots.ts     Globe cell styles: flat cells, beams, heat glow, pulse dots, columns
    heat.ts         Heat-glow imagery provider (density tiles drawn on demand)
    floodReplay.ts  The 3D water layer (terrain sampling, HAND, shader)
    scenes.ts       Curated replay settings (e.g. Ratnapura 2017)
    imagery.ts      Esri, Sentinel-2 cloudless, NASA GIBS providers
    terrain.ts      Free AWS Terrarium terrain provider
  data/
    sample.ts       Labelled sample data
    merge.ts        Cross-source de-duplication
    load.ts         Runs the adapters
    adapters/       One file per source
scripts/
  copy-cesium.mjs   postinstall: copy Cesium static build to public/cesium
  fetch_glofas.py   Download a GloFAS discharge series for an event
  export_gfd.py     Export Global Flood Database footprints from Earth Engine (export_gfd.js: Code Editor fallback)
  fetch_gfm.py      Fetch Copernicus GFM (Sentinel-1) flood extents for the DFO floods since 2015
  build_basins.py   Simplify HydroBASINS level 4 into data/derived/basins.json for the flat map
  fetch_evidence.py Evidence per flood: ReliefWeb reports, Wikipedia, GDELT news (BigQuery) -> data/derived/evidence/
data/               Your local data files (see data/README.md)
```

---

## Data sources and adapters

Every adapter implements one small interface
(`src/lib/data/adapters/types.ts`): it says whether it is configured and turns
its dataset into `FloodEvent` records. `merge.ts` then groups records of the
same flood (same country, within 250 km and 12 days), takes people and damage
figures from the highest-priority impact database and area from the
satellite-based ones, and keeps every source as a witness.

| Source | What it gives | How to connect | Licence |
|---|---|---|---|
| **EM-DAT** (CRED) | Deaths, affected, damage, 1900– | Export floods from [public.emdat.be](https://public.emdat.be) to CSV, set `EMDAT_CSV_PATH` | Non-commercial, no raw redistribution |
| **DesInventar** (UNDRR) | Local-level losses incl. small floods | Per-country CSVs in `data/desinventar/` with lat/lon joined from admin units | Open, per national database |
| **DELTA Resilience** (UNDRR) | Successor to DesInventar | `DELTA_API_BASE` + `DELTA_API_TOKEN` once your country instance has an API | Per national agreement |
| **Dartmouth Flood Observatory** | Large floods 1985–, area, severity | CSV from Zenodo [10.5281/zenodo.19288171](https://doi.org/10.5281/zenodo.19288171), set `DFO_CSV_PATH` | Check the record |
| **Global Flood Database** (MODIS) | 913 satellite-mapped floods 2000–2018 | `python scripts/export_gfd.py` (Earth Engine-registered Cloud project), then `python scripts/build_derived.py`; footprints served by `/api/footprint?id=<DFO number>` | CC BY-NC 4.0 |
| **Copernicus GFM** | Sentinel-1 flood extent, 2015– (maximum extent of each DFO flood) | Account at portal.gfm.eodc.eu, `GFM_API_USER` / `GFM_API_PASSWORD` in `.env.local`; `python scripts/fetch_gfm.py`, then `python scripts/build_derived.py`; footprints served by `/api/footprint?id=<DFO number>&source=gfm` | Free & open (credit Copernicus EMS) |
| **HydroBASINS** (WWF / HydroSHEDS) | River basin outlines for the flat map | Level-4 zips from [hydrosheds.org](https://www.hydrosheds.org/products/hydrobasins) into `data/raw/hydrobasins/`, then `python scripts/build_basins.py` | Free with attribution |
| **ReliefWeb** (UN OCHA) | Official reports per flood disaster (situation reports, maps, appeals), 1984– | Approved app name in `RELIEFWEB_APPNAME` (`.env.local`); `python scripts/fetch_evidence.py reliefweb`, then `build`; served by `/api/evidence?ids=<records>` | Titles and links only; reports belong to their publishers |
| **GDELT** GKG 2.0 | News articles per flood, 2015– (flood-tagged, naming a place near the flood, during it) | Google Cloud project in `GDELT_BQ_PROJECT`, `gcloud auth application-default login`; `python scripts/fetch_evidence.py gdelt --years 2019-2026` (about 0.1 TB a year of the free 1 TB/month; capped) | Open; links out, headlines read from URLs |
| **Wikipedia / Wikidata** | The flood's article and lead paragraph | `python scripts/fetch_evidence.py wiki` | CC BY-SA, shown with a link |
| **Copernicus GloFAS** | River discharge 1979– | `scripts/fetch_glofas.py` writes `data/hydrographs/<eventId>.json` | Free & open |

`INCLUDE_SAMPLE=0` turns the sample off once real data is loaded (by default
it switches off automatically when any real source returns events).

**Geocoding.** EM-DAT often has no coordinates and DesInventar is tied to
administrative units. Those rows are skipped until they have a lat/lon. The
next step is a geocoder that joins EM-DAT `Location` / admin codes and
DesInventar `level1/level2` to admin-unit centroids (for example GADM or
geoBoundaries).

### How the 3D water works

`src/lib/cesium/floodReplay.ts`:

1. Sample terrain on a 112 × 112 grid over the event window.
2. Estimate the normal river surface with a **HAND-style** proxy (height above
   nearest drainage): the local valley floor, smoothed into a surface that
   slopes with the river.
3. Build a water mesh on that surface and raise it by the hydrograph's rise.
   The globe hides the water wherever the ground is higher.
4. A data texture carries HAND and permanent water, and a second texture the
   flood-extent mask, into a GLSL material that clips, colours by depth and
   animates the water.

The extent mask is the flood's **observed footprint** when it has one: the
Global Flood Database (MODIS, 2000–2018) or Copernicus GFM (Sentinel-1, DFO's
floods 2015–2023), fetched from `/api/footprint` and drawn at 1024 px. The
scene is framed on the footprint (the most flooded 220 km of a larger one) and,
without a GloFAS river level, the peak rise is set so the water fills it. Floods
without a footprint fall back to a **simulated** low-ground mask. The hydrograph
is **synthetic** unless you fetched GloFAS data. The replay's dossier lists
what is real and what is modelled for each flood.

### Basemaps

| Basemap | Notes |
|---|---|
| Esri World Imagery | Default, highest resolution. Check Esri's terms for production use. |
| Sentinel-2 cloudless 2020 (EOX) | 10 m, CC BY-NC-SA 4.0 (non-commercial). |
| NASA GIBS MODIS | Imagery for the actual event day, 2000 onwards (often cloudy during floods; the 7-2-1 false colour in the swipe shows water better). |

---

## Roadmap ideas

- Satellite extents for floods since 2024 (GFM over EM-DAT districts and dates).
- WorldPop / GHSL population grids for exposure instead of scaled records.
- Geocoder for EM-DAT and DesInventar rows.
- "Ask the archive" natural-language queries and analogue finder (from the
  concept work).
- Postgres + PostGIS (or DuckDB) behind the API for the full merged archive.
