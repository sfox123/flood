# data/

Local data files read by the server-side adapters. Nothing here is committed
by default except this README and the example hydrograph.

| File / folder | Source | How to get it |
|---|---|---|
| `emdat_floods.csv` | EM-DAT | public.emdat.be export (non-commercial; do not commit) |
| `dfo_flood_records.csv` | Dartmouth Flood Observatory | Zenodo DOI 10.5281/zenodo.19288171 |
| `gfd_events.geojson` | Global Flood Database | `scripts/export_gfd.js` in Earth Engine |
| `desinventar/*.csv` | DesInventar | per-country export + admin-unit lat/lon join |
| `hydrographs/<eventId>.json` | GloFAS | `scripts/fetch_glofas.py` |
