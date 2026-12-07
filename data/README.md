# data/

Local data files read by the server-side adapters. Nothing here is committed
by default except this README and the example hydrograph.

**The full list of datasets the app needs, how to collect each one, and what we
already hold lives in [`src/lib/data/catalog.ts`](../src/lib/data/catalog.ts).**
The Sources tab renders it and checks this folder for the files on every load.

Put licensed raw downloads (EM-DAT, FAO GAUL, GADM, the Africa hazard layer) in
`data/raw/`, then run:

    python scripts/build_derived.py

That writes the small files the app reads to `data/derived/`. The live site
reads the same files from a private S3 bucket; after a rebuild, `npm run
data:upload` refreshes it (see "Production data" in the main README).

| File | Contents |
|---|---|
| `emdat_floods.json` | Every EM-DAT flood with the fields we use and a map position (own coordinates → district centre → province centre → country centre) |
| `country_stats.json` | Per country: hazard counts, flood impacts by year, how floods are located |
| `admin_flood_frequency.csv` | Floods per GAUL/GADM admin-1 and admin-2 unit, by decade |
| `africa_adm2.geojson` | Simplified Africa districts with EM-DAT flood counts recomputed per decade |
| `admin_units.json` | GADM admin-1/2 centroids `{gid: [lon, lat, name]}` |
| `dfo_floods.json` / `dfo_extents.geojson` | DFO large floods (position, country, EM-DAT links) and their affected-area polygons |
| `countries.geojson` | Simplified Natural Earth country outlines |
| `desinventar_floods.json` / `desinventar_admin_frequency.csv` | DesInventar flood records grouped into events, and per admin unit by decade |
| `places.json` | GeoNames places ≥1,000 people, served to the replay by `/api/places` |
| `gfd_events.json` / `gfd_footprints/` | Global Flood Database floods and one MODIS footprint per flood |
| `gfm_events.json` / `gfm_footprints/` | DFO floods since 2015 with a Copernicus GFM (Sentinel-1) maximum extent, one footprint per flood |
| `basins.json` | 1,341 river basins (HydroBASINS level 4, ~5 km), the flat map's shapes. Built by `scripts/build_basins.py`, not `build_derived.py` |
| `evidence/<record>.json`, `evidence_index.json` | Evidence per EM-DAT / DFO record (`emdat-<DisNo>`, `dfo-<id>`): ReliefWeb disaster and key reports, Wikipedia article, GDELT news (titles, dates, links). Built by `scripts/fetch_evidence.py build` |
| `manifest.json` | Input checksums, output sizes, build statistics |

Freely downloadable inputs (each in its own folder under `data/raw/`):

```sh
# GADM 4.1 admin-1/2, per country EM-DAT references (non-commercial, no redistribution)
curl -fLO https://geodata.ucdavis.edu/gadm/gadm4.1/json/gadm41_LKA_1.json.zip   # … and _2, per ISO3
# DFO Global Flood Records v0.9.0 (CC0 / CC BY 4.0)
curl -fL -o dfo/Global_Flood_Records.gpkg https://zenodo.org/api/records/19288171/files/Global_Flood_Records.gpkg/content
# Natural Earth countries (public domain) and GeoNames places (CC BY 4.0)
curl -fLO https://naciscdn.org/naturalearth/50m/cultural/ne_50m_admin_0_countries.zip
curl -fLO https://download.geonames.org/export/dump/cities1000.zip
# DesInventar national loss databases (open; no login), into desinventar/
curl -fLO https://www.desinventar.net/DesInventar/download/DI_export_lka.zip  # … npl, pak, mmr, khm, vnm, idn, eth, gha, ken, moz, mwi, tza, uga, zmb, nga, ner, mli, sen, bfa, rwa, mdg, ago
```

Both folders are git-ignored: the derived files inherit EM-DAT's
no-redistribution licence. Never put any of them in `public/`, because
anything there is downloadable from the site.

| File / folder | Source | How to get it |
|---|---|---|
| `emdat_floods.csv` | EM-DAT | public.emdat.be export (non-commercial; do not commit) |
| `dfo_flood_records.csv` | Dartmouth Flood Observatory | Zenodo DOI 10.5281/zenodo.19288171 |
| `gfd/gfd_footprints.geojson` | Global Flood Database footprints | `python scripts/export_gfd.py` (Earth Engine) → `build_derived.py` writes `gfd_events.json` + `gfd_footprints/<dfo_id>.json` |
| `desinventar/*.csv` | DesInventar | per-country export + admin-unit lat/lon join |
| `gfm/<dfo_id>.json` | Copernicus GFM (Sentinel-1) extents | `python scripts/fetch_gfm.py` (GFM account) → `build_derived.py` writes `gfm_events.json` + `gfm_footprints/<dfo_id>.json` |
| `hydrobasins/hybas_<region>_lev04_v1c.zip` | HydroBASINS level 4, 9 regions (data.hydrosheds.org, free with attribution) | `python scripts/build_basins.py` writes `basins.json` |
| `evidence/` | ReliefWeb flood disasters and reports, Wikidata floods + Wikipedia summaries, GDELT matches per year (`gdelt_<year>.json`) | `python scripts/fetch_evidence.py reliefweb`, `wiki`, `gdelt`, then `build` |
| `hydrographs/<eventId>.json` | GloFAS | `scripts/fetch_glofas.py` |
