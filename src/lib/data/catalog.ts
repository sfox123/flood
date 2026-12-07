// The data inventory: every dataset the app needs, what it powers, how we
// collect it, and what we found when we profiled the files we hold.
// The Sources tab renders this; the server (inventory.ts) adds live
// availability by looking for the files and credentials on disk.
//
// Notes ("found", "gaps", "caveats") describe the files as built on 2026-12-04
// by scripts/build_derived.py. Update them whenever a file is replaced.

export type Availability = "have" | "partial" | "missing" | "live" | "simulated";

/** What it takes to get the data. */
export type Access = "open" | "account" | "key" | "request";

export type GroupId = "archive" | "locate" | "records" | "hazard" | "extent" | "replay" | "basemap";

export const GROUPS: Record<GroupId, { name: string; powers: string }> = {
  archive: { name: "Flood event archive", powers: "Hotspots, KPIs, timeline, dossier, analytics" },
  locate: { name: "Putting events on the map", powers: "Turns admin codes and country names into map positions" },
  records: { name: "More flood records", powers: "Floods missing from EM-DAT, local detail inside big floods" },
  hazard: { name: "Hazard & frequency layers", powers: "District-level flood frequency and hazard maps" },
  extent: { name: "Observed flood extents", powers: "Real flood footprints in the 3D replay and the before/after view" },
  replay: { name: "3D replay physics & exposure", powers: "Water level over time, rivers, people exposed, towns" },
  basemap: { name: "Basemaps & terrain", powers: "Satellite imagery and relief under everything" },
};

export interface DatasetSpec {
  id: string;
  group: GroupId;
  name: string;
  provider: string;
  url: string;
  /** App features that use it. */
  powers: string;
  /** The fields / variables we need from it. */
  need: string;
  coverage: string;
  format: string;
  licence: string;
  /** 1 = blocks real data in the app, 2 = major upgrade, 3 = nice to have */
  priority: 1 | 2 | 3;
  access: Access;
  collect: string[];
  /** The next concrete step, shown in the "Next actions" list while it applies. */
  todo?: string;
  /** What the supplied file contains (shown when the file is present). */
  found?: string;
  /** Open issues someone can act on. A present file with open issues is "partial". */
  gaps?: string[];
  /** Permanent limitations of the data: worth knowing, nothing to collect. */
  caveats?: string[];
  /** Streamed from a public tile service: nothing to collect. */
  live?: boolean;
  /** What the app shows today in its place. */
  simulatedNow?: string;
  /** Licence forbids redistributing the raw file, so it must not sit in /public or git. */
  restricted?: boolean;
  detect?: {
    /** Case-insensitive regexes matched against file names. */
    files?: string[];
    /** Folders to search instead of the defaults (data/, data/raw/ and its subfolders, data/derived/, public/). */
    dirs?: string[];
    /** Env vars holding a file path (counts if the file exists). */
    envPaths?: string[];
    /** Env vars holding credentials (counts if set). */
    envKeys?: string[];
  };
}

export const PHASES: { name: string; goal: string; ids: string[] }[] = [
  {
    name: "Phase 1 · Real event archive",
    goal: "Every recorded flood, placed on the map.",
    ids: ["emdat-raw", "emdat-freq", "gadm", "natural-earth"],
  },
  {
    name: "Phase 2 · Floods missing from EM-DAT",
    goal: "Satellite-detected and nationally recorded floods, merged without double counting.",
    ids: ["dfo", "desinventar", "africa-hazard"],
  },
  {
    name: "Phase 3 · Observed flood extents",
    goal: "Real flood footprints instead of the simulated mask.",
    ids: ["gfd", "gfm"],
  },
  {
    name: "Phase 4 · Physically based replay",
    goal: "Real river discharge, rivers, population and towns in the 3D replay.",
    ids: ["glofas", "rivers", "population", "settlements"],
  },
  {
    name: "Optional",
    goal: "Global GAUL districts and return-period hazard maps.",
    ids: ["gaul", "jrc-hazard"],
  },
];

export const CATALOG: DatasetSpec[] = [
  // ------------------------------------------------------------ archive
  {
    id: "emdat-raw",
    group: "archive",
    name: "EM-DAT event records",
    provider: "CRED / UCLouvain",
    url: "https://public.emdat.be",
    powers: "Every recorded flood on the globe, deaths / affected / damage, timeline, dossier",
    need: "DisNo., dates, subtype, country, location text, admin units (GAUL + GADM), lat/lon, deaths, affected, damage (adjusted), External IDs",
    coverage: "Global incl. Oceania, 1900–2026; events with ≥10 deaths, ≥100 affected, an emergency declaration or an appeal",
    format: "xlsx export (public custom request)",
    licence: "Non-commercial, registration required, no redistribution of raw data",
    priority: 1,
    access: "account",
    restricted: true,
    collect: [
      "Log in at public.emdat.be → Custom request → Natural, all hazards, 1900–present, all regions.",
      "Save the xlsx to data/raw/ (never public/ or git). The build always uses the newest export.",
      "Run python scripts/build_derived.py. It writes data/derived/emdat_floods.json, which the app loads.",
    ],
    todo: "Re-export EM-DAT every quarter: CRED revises past records.",
    found:
      "Export of 4 Dec 2026 (database version 2026-11-27), all five regions: 18,131 natural-hazard records, 6,231 of them floods. All are on the map: 1,007 at their own coordinates, 1,619 at district centres, 1,167 at province centres (GADM worldwide, GAUL for Africa), 2,438 at country centres. Merging with DFO and DesInventar gives better positions to some of those, so 27% of EM-DAT floods remain at a country centre.",
    caveats: [
      "Floods still at a country centre are almost all pre-2000 records with no admin units, so they can't be placed more precisely.",
      "Deaths are blank for about a quarter of floods and damage for about two thirds. The app shows “not reported”, not zero.",
      "The older 13 Nov export is still in data/raw/. It's redundant and can be deleted.",
    ],
    detect: { files: ["^public_emdat_custom_request.*\\.xlsx$", "^emdat_floods.*\\.(xlsx|csv|json)$"], envPaths: ["EMDAT_CSV_PATH", "EMDAT_JSON_PATH"] },
  },
  {
    id: "emdat-freq",
    group: "archive",
    name: "EM-DAT hazard frequency workbook",
    provider: "Derived from EM-DAT (prepared for IWMI)",
    url: "https://doi.org/10.1016/j.ijdrr.2025.105509",
    powers: "Country centroids; country and district flood frequency tables",
    need: "Country centroids (Country_Frequency); the frequency tables are now recomputed from the export",
    coverage: "Same as the EM-DAT export it was built from",
    format: "xlsx, 15 sheets",
    licence: "Derived from EM-DAT: same non-commercial terms",
    priority: 1,
    access: "request",
    restricted: true,
    collect: [
      "Keep in data/raw/. The build reads only its country centroids.",
      "The flood tables are recomputed from each new EM-DAT export (country_stats.json, admin_flood_frequency.csv).",
    ],
    found:
      "Built 13 Nov 2026: country, admin-1 and admin-2 frequency tables, event–unit links, country centroids. The build recomputes the flood tables from the current export: data/derived/country_stats.json (231 countries) and admin_flood_frequency.csv (17,994 admin units, by decade).",
    caveats: ["Built from the older export without Oceania; Oceania country centres come from Natural Earth instead."],
    detect: { files: ["^EMDAT_Global_Hazard_Frequency.*\\.xlsx$", "^country_stats\\.json$", "^admin_flood_frequency\\.csv$"] },
  },

  // ------------------------------------------------------------ locate
  {
    id: "gadm",
    group: "locate",
    name: "GADM 4.1 admin boundaries",
    provider: "GADM",
    url: "https://gadm.org",
    powers: "Places floods by the district / province codes EM-DAT lists",
    need: "Levels 1–2 with GID_1 / GID_2 and names",
    coverage: "Every country EM-DAT floods reference (171)",
    format: "GeoJSON per country and level (gadm41_<ISO>_<1|2>.json.zip)",
    licence: "Non-commercial use, no redistribution",
    priority: 1,
    access: "open",
    restricted: true,
    collect: [
      "For each country EM-DAT references, download https://geodata.ucdavis.edu/gadm/gadm4.1/json/gadm41_<ISO>_1.json.zip and _2 into data/raw/gadm/.",
      "Run python scripts/build_derived.py: centroids → data/derived/admin_units.json, and floods re-geocoded by GID.",
    ],
    found:
      "322 files (68 MB) for 171 countries, downloaded 4 Dec 2026: 49,478 districts and provinces. All 10,598 GADM units cited by EM-DAT floods are found.",
    caveats: ["Non-commercial licence: if the app is ever used commercially, switch to geoBoundaries (CC BY 4.0)."],
    detect: { files: ["^gadm.*\\.(gpkg|zip|shp)$", "^admin_units\\.json$"] },
  },
  {
    id: "natural-earth",
    group: "locate",
    name: "Country boundaries & centroids",
    provider: "Natural Earth",
    url: "https://www.naturalearthdata.com/downloads/50m-cultural-vectors/",
    powers: "Country-level floods, each DFO flood's country, country outlines",
    need: "Admin-0 polygons with ISO3, a point per country",
    coverage: "Global, 242 countries",
    format: "Shapefile (zip) → GeoJSON",
    licence: "Public domain",
    priority: 1,
    access: "open",
    collect: [
      "Download https://naciscdn.org/naturalearth/50m/cultural/ne_50m_admin_0_countries.zip into data/raw/naturalearth/.",
      "The build writes simplified outlines to data/derived/countries.geojson.",
    ],
    found: "1:50m outlines for 242 countries (downloaded 4 Dec 2026). Country centres come from the frequency workbook, with Natural Earth label points for Oceania and successors for historical states (USSR, Yugoslavia…).",
    detect: { files: ["^ne_.*admin_0", "^countries\\.geojson$"] },
  },
  {
    id: "gaul",
    group: "locate",
    name: "FAO GAUL 2015 admin boundaries (global)",
    provider: "FAO",
    url: "https://developers.google.com/earth-engine/datasets/catalog/FAO_GAUL_2015_level2",
    powers: "GAUL-coded district maps outside Africa",
    need: "Level 1 + level 2 polygons with ADM0/1/2 codes and names",
    coverage: "Global, 2015 boundaries",
    format: "Shapefile / GeoPackage (Earth Engine export)",
    licence: "FAO GAUL licence: non-commercial, no redistribution",
    priority: 3,
    access: "account",
    restricted: true,
    collect: [
      "Optional: GADM already places the floods. Only needed for GAUL-coded district maps outside Africa.",
      "Export FAO/GAUL/2015/level1 and level2 from Earth Engine as Shapefile, or request them from FAO.",
    ],
    found: "Africa only: the Africa hazard shapefile carries GAUL admin-2 polygons (6,632 districts, 68 countries).",
    caveats: ["Africa only. Outside Africa the floods are placed with GADM."],
    detect: { files: ["gaul", "^g2015_.*", "^AFRIC.*Flood_Hazard.*\\.(zip|shp)$", "^africa_adm2\\.geojson$"] },
  },

  // ------------------------------------------------------------ more flood records
  {
    id: "dfo",
    group: "records",
    name: "DFO Global Flood Records",
    provider: "Dartmouth Flood Observatory",
    url: "https://doi.org/10.5281/zenodo.19288171",
    powers: "Floods missing from impact databases (“unrecorded”), affected area, severity, better positions",
    need: "ID, began/ended, dead, displaced, area km², severity, main cause, affected-area polygon",
    coverage: "Global large floods, 1985–2023 (release v0.9.0)",
    format: "GeoPackage + CSV (Zenodo)",
    licence: "CC0 1.0 (file) / CC BY 4.0 (Zenodo record); cite DFO",
    priority: 2,
    access: "open",
    collect: [
      "Download Global_Flood_Records.gpkg from Zenodo record 19288171 into data/raw/dfo/.",
      "Run python scripts/build_derived.py → data/derived/dfo_floods.json and dfo_extents.geojson.",
    ],
    todo: "Check Zenodo for a DFO release covering 2024–2026 (the live archive page was offline on 4 Dec 2026).",
    found:
      "5,503 large floods, 1985–2023, each with its affected-area polygon (downloaded 4 Dec 2026). Merged: 2,428 are the same flood as an EM-DAT record (240 via EM-DAT's own DFO references), 128 match only a DesInventar record, 2,943 appear in no impact database and show as “unrecorded”.",
    caveats: [
      "Ends in 2023: later floods come from EM-DAT and DesInventar only.",
      "DFO figures come from news reports: “displaced” is shown as affected, and there is no damage figure.",
      "Floods placed only at a country centre are matched by country + date, which can join two separate floods in large countries.",
    ],
    detect: { files: ["^dfo.*\\.(csv|xlsx|json)$", "FloodArchive", "^Global_Flood_Records\\.(csv|gpkg)$"], envPaths: ["DFO_CSV_PATH", "DFO_JSON_PATH"] },
  },
  {
    id: "desinventar",
    group: "records",
    name: "National loss databases (DesInventar)",
    provider: "UNDRR / national disaster agencies",
    url: "https://www.desinventar.net",
    powers: "Local floods below EM-DAT's thresholds, district-level flood counts, detail inside big EM-DAT floods",
    need: "Event date, admin unit, deaths, missing, affected, houses destroyed/damaged, losses",
    coverage: "24 national databases (23 with data), 1970s–2026, varies by country",
    format: "Per-country XML export with admin-unit centres (DI_export_<iso>.zip)",
    licence: "Open (per national database terms); cite DesInventar / UNDRR",
    priority: 2,
    access: "open",
    collect: [
      "Download https://www.desinventar.net/DesInventar/download/DI_export_<iso>.zip into data/raw/desinventar/ (no login).",
      "Run python scripts/build_derived.py → data/derived/desinventar_floods.json and desinventar_admin_frequency.csv.",
    ],
    todo: "Review 3 implausible death tolls, and request India's and Bangladesh's national loss data (not on DesInventar).",
    found:
      "Downloaded 4 Dec 2026: Sri Lanka, Nepal, Pakistan, Myanmar, Lao PDR, Cambodia, Viet Nam, Indonesia, Ethiopia, Ghana, Kenya, Mozambique, Malawi, Tanzania, Uganda, Zambia, Nigeria, Niger, Mali, Senegal, Burkina Faso, Rwanda, Madagascar, Angola. About 58,000 flood records (flood terms matched in English, French, Portuguese, Indonesian, Vietnamese and Khmer), placed at their admin unit's centre and grouped into 6,226 events. 1,616 fall inside EM-DAT floods and count toward them, not twice; 4,610 are local floods EM-DAT doesn't have.",
    gaps: [
      "3 events report ≥ 3,000 deaths (Indonesia 1917: 15,000; Mozambique 2019: 20,050; Tanzania 2025: 3,458). These look like entry errors and are held back until someone checks them with the national teams.",
      "India and Bangladesh have no DesInventar database: their national loss data needs a separate request.",
    ],
    caveats: [
      "Lao PDR's database has no records.",
      "Events are records grouped by country and date (gaps ≤ 2 days, ≤ 15 days long); records without a day count as the whole month.",
      "“Affected” adds DesInventar's affected and victims (damnificados) fields.",
      "Coverage years differ widely by country (e.g. Nepal ends in 2013, Pakistan in 2014).",
    ],
    detect: { files: ["^DI_export_[a-z]{3}\\.zip$", "^desinventar_floods\\.json$"], envKeys: ["DELTA_API_TOKEN"] },
  },

  // ------------------------------------------------------------ hazard
  {
    id: "africa-hazard",
    group: "hazard",
    name: "Africa admin-2 flood hazard layer",
    provider: "IWMI (compiled 2021 from EM-DAT + a second flood source)",
    url: "",
    powers: "Africa district flood-frequency map, by decade",
    need: "Polygon per district with flood counts per decade and per source",
    coverage: "Africa, 6,632 GAUL admin-2 districts, 1990–2020 (rebuilt to 2026)",
    format: "Shapefile (zip) → simplified GeoJSON",
    licence: "Internal. Boundaries are FAO GAUL (non-commercial)",
    priority: 2,
    access: "request",
    restricted: true,
    collect: [
      "Keep the zip in data/raw/ and run python scripts/build_derived.py.",
    ],
    todo: "Ask the layer's author what the “FL” source is before showing those counts.",
    found:
      "Rebuilt as data/derived/africa_adm2.geojson (7.3 MB, simplified to ~1 km). Its EM-DAT counts are recomputed from the current export per decade (pre-1990 to 2020s). 6,029 of 6,632 districts match the 2021 totals; the rest reflect EM-DAT revisions. The FL counts are carried over unchanged.",
    gaps: ["Unknown source behind the “FL” counts (DFO? FloodList?)."],
    caveats: [
      "The original EM20002010 / EM20102020 columns are corrupted (values up to 58,717 per district). The derived layer replaces them; don't use the originals.",
      "4 district codes appear twice in the original (6,636 rows, 6,632 codes); the build keeps one of each.",
    ],
    detect: { files: ["^AFRIC.*Flood_Hazard.*\\.(zip|shp)$", "^africa_adm2\\.geojson$"] },
  },
  {
    id: "jrc-hazard",
    group: "hazard",
    name: "Return-period flood hazard maps",
    provider: "JRC (CEMS-GloFAS)",
    url: "https://data.jrc.ec.europa.eu/search?q=global%20river%20flood%20hazard%20maps",
    powers: "Where floods are likely, not just where they were recorded; depth for 10–500-year floods",
    need: "Flood depth rasters, 10/20/50/100/200/500-year return periods",
    coverage: "Global river floods, ~90 m",
    format: "GeoTIFF tiles",
    licence: "CC BY 4.0",
    priority: 3,
    access: "open",
    collect: [
      "Download the 100-year tiles first, then other return periods if needed.",
      "Serve them as a raster tile layer (COG → tiles) over the basemap. Best done together with the hazard-map UI work.",
    ],
    detect: { files: ["floodmapgl", "jrc.*flood.*hazard", "_rp\\d+y"] },
  },

  // ------------------------------------------------------------ extent
  {
    id: "gfd",
    group: "extent",
    name: "Global Flood Database footprints",
    provider: "Tellman et al. 2021 / Cloud to Street",
    url: "https://global-flood-database.cloudtostreet.ai",
    powers: "Real flood extent in the 3D replay (2000–2018), area, population exposed",
    need: "Per-event inundation polygons/rasters and DFO ID",
    coverage: "913 large floods, 2000–2018, MODIS 250 m",
    format: "Earth Engine image collection → GeoJSON footprints",
    licence: "CC BY-NC 4.0 (cite Tellman et al. 2021)",
    priority: 2,
    access: "account",
    simulatedNow: "Replay extents are a simulated GFM-style mask",
    collect: [
      "Register a Cloud project for Earth Engine (non-commercial, Community tier) and run earthengine authenticate once.",
      "Run python scripts/export_gfd.py → data/raw/gfd/ (one file per flood; re-run to resume).",
      "Run python scripts/build_derived.py → data/derived/gfd_events.json and one footprint file per flood in data/derived/gfd_footprints/.",
    ],
    found:
      "Exported 4 Dec 2026 from Earth Engine (project flood-intelligence): all 913 floods, 905 with a footprint at 1 km (the other 8 are too small or scattered to leave polygons over 2 km²). Each links to its DFO record, which gives the map its flooded area; 436 are also EM-DAT floods. The replay can load one flood's footprint from /api/footprint?id=<DFO number> (100 kB on average, 2 MB at most).",
    caveats: [
      "The 3D replay clips its water to the footprint and, without a GloFAS river level, sets the peak so the water fills it.",
      "MODIS sees through no cloud: footprints miss water under persistent cloud and floods shorter than a few days, so they're a lower bound.",
      "Flooded area is measured at 250 m and excludes permanent water (JRC). The drawn footprint is coarser: 1 km cells at least 20% flooded.",
      "CC BY-NC 4.0: credit Tellman et al. 2021 wherever footprints are shown, and no commercial use.",
    ],
    detect: { files: ["^gfd.*\\.(geojson|json|csv)$"], envPaths: ["GFD_EVENTS_PATH"] },
  },
  {
    id: "gfm",
    group: "extent",
    name: "Copernicus Global Flood Monitoring (GFM)",
    provider: "Copernicus EMS",
    url: "https://global-flood.emergency.copernicus.eu",
    powers: "Real flood extent in the 3D replay for floods since 2015 (Sentinel-1 radar sees through cloud), flooded area",
    need: "Observed flood extent per Sentinel-1 pass, for each flood's area and dates",
    coverage: "Global, Sentinel-1 20 m, 2015–present",
    format: "API (GeoTIFF per scene) → GeoJSON footprints",
    licence: "Free, Copernicus licence (attribution)",
    priority: 2,
    access: "account",
    simulatedNow: "Replay extents are a simulated GFM-style mask",
    collect: [
      "Register at portal.gfm.eodc.eu and put GFM_API_USER / GFM_API_PASSWORD in .env.local (never in .env.example).",
      "Run python scripts/fetch_gfm.py → data/raw/gfm/ (one file per DFO flood since 2015; re-run to resume or retry failures).",
      "Run python scripts/build_derived.py → data/derived/gfm_events.json and one footprint per flood in data/derived/gfm_footprints/.",
    ],
    found:
      "Fetched 4–7 Dec 2026: the maximum Sentinel-1 extent of each of DFO's 1,289 floods since 2015, inside DFO's outline (about 100 m cells; 350 m for the largest areas). 1,078 have a footprint; 148 had radar passes that saw no flood water and 63 had no pass in the window. Footprints are served from /api/footprint?id=<DFO number>&source=gfm and merged with their DFO records, which then take GFM's measured flooded area.",
    caveats: [
      "The 3D replay clips its water to the footprint and, without a GloFAS river level, sets the peak so the water fills it.",
      "Only DFO's floods are fetched (DFO's list ends in 2023), searched inside DFO's affected-area outline; floods since 2024 need another source for their area and dates.",
      "Sentinel-1 passed every 6–12 days (12 after Sentinel-1B failed in Dec 2021), so a short flood can fall between passes and the peak is often missed: the extent is a lower bound.",
      "The window runs from a day before the flood to five days after it ends (at most 60 days); GFM's own flood layer already removes permanent and seasonal water.",
      "Credit Copernicus Emergency Management Service (GFM) wherever footprints are shown.",
    ],
    todo: "Floods since 2024: search GFM over each EM-DAT flood's districts and dates (DFO's list ends in 2023).",
    detect: { files: ["^gfm_events\\.json$"] },
  },

  // ------------------------------------------------------------ replay
  {
    id: "glofas",
    group: "replay",
    name: "GloFAS river discharge reanalysis",
    provider: "Copernicus EMS (ECMWF)",
    url: "https://ewds.climate.copernicus.eu/datasets/cems-glofas-historical",
    powers: "The replay's water-level curve (hydrograph) and peak timing",
    need: "Daily river discharge at the event's river cell, ±30 days around the event",
    coverage: "Global, 0.05°, 1979–present",
    format: "NetCDF / GRIB via the EWDS API",
    licence: "Copernicus licence (free, attribution)",
    priority: 2,
    access: "key",
    simulatedNow: "Synthetic unit hydrograph scaled to the event",
    collect: [
      "Create an EWDS account, accept the GloFAS licence and set GLOFAS_EWDS_KEY.",
      "Run scripts/fetch_glofas.py per landmark event. It writes data/hydrographs/<eventId>.json.",
    ],
    todo: "Create a free Copernicus EWDS account, accept the GloFAS licence and add GLOFAS_EWDS_KEY to .env.local.",
    detect: { envKeys: ["GLOFAS_EWDS_KEY"], dirs: ["data/hydrographs"], files: ["\\.json$"] },
  },
  {
    id: "rivers",
    group: "replay",
    name: "River network & floodplain (HydroSHEDS)",
    provider: "WWF / McGill (HydroSHEDS)",
    url: "https://www.hydrosheds.org/products/hydrorivers",
    powers: "Which river floods, where water spreads first (HAND)",
    need: "HydroRIVERS lines with upstream area; HAND / floodplain raster",
    coverage: "Global, 15 arc-second",
    format: "Shapefile / GeoTIFF",
    licence: "Free with attribution",
    priority: 3,
    access: "open",
    simulatedNow: "River and HAND estimated from the terrain around the event",
    collect: ["Download HydroRIVERS (and MERIT Hydro HAND if needed) for the replay regions into data/raw/. Large files: best done together with the replay changes that read them."],
    detect: { files: ["hydrorivers", "hydrosheds", "merit_?hydro", "(^|_)hand(_|\\.)"] },
  },
  {
    id: "population",
    group: "replay",
    name: "Gridded population",
    provider: "JRC GHS-POP (or WorldPop)",
    url: "https://human-settlement.emergency.copernicus.eu/download.php?ds=pop",
    powers: "“People exposed” in the replay, for the year of the event",
    need: "Population per 100 m cell, for the epoch closest to the event year",
    coverage: "Global, 1975–2030 in 5-year epochs, 100 m",
    format: "GeoTIFF",
    licence: "CC BY 4.0",
    priority: 2,
    access: "open",
    simulatedNow: "Scaled from EM-DAT “affected” by the flooded share of the peak area",
    collect: ["Download GHS-POP tiles for the replay regions (several epochs). Large files: best done together with the replay changes that read them.", "Sum population under the water mask for each replay frame."],
    detect: { files: ["ghs_pop", "worldpop", "ppp_\\d{4}"] },
  },
  {
    id: "settlements",
    group: "replay",
    name: "Settlements & places",
    provider: "GeoNames",
    url: "https://download.geonames.org/export/dump/",
    powers: "Town markers and “towns underwater” list in the replay",
    need: "Place name, lat/lon, population",
    coverage: "Global, places with ≥1,000 people (cities1000 file)",
    format: "Tab-separated text (zip)",
    licence: "CC BY 4.0",
    priority: 3,
    access: "open",
    simulatedNow: "Hand-entered town lists for curated events only",
    collect: [
      "Download https://download.geonames.org/export/dump/cities1000.zip into data/raw/geonames/.",
      "The build writes data/derived/places.json; /api/places serves the largest places inside each replay's area.",
    ],
    found: "149,246 populated places (downloaded 4 Dec 2026). Automatic replays get the 8 largest towns in their scene; curated replays keep their hand-picked lists.",
    detect: { files: ["^cities\\d+", "geonames", "^places\\.json$"] },
  },

  // ------------------------------------------------------------ basemap
  {
    id: "imagery",
    group: "basemap",
    name: "Satellite imagery",
    provider: "Esri World Imagery · EOX Sentinel-2 cloudless · NASA GIBS MODIS",
    url: "https://gibs.earthdata.nasa.gov",
    powers: "Globe surface, before/after swipe",
    need: "Tile services",
    coverage: "Global",
    format: "WMTS / XYZ tiles",
    licence: "Per provider (attribution shown on the map)",
    priority: 1,
    access: "open",
    live: true,
    collect: ["Nothing to collect: streamed live."],
  },
  {
    id: "terrain",
    group: "basemap",
    name: "Terrain elevation",
    provider: "AWS Terrain Tiles (free) · Cesium World Terrain (token)",
    url: "https://registry.opendata.aws/terrain-tiles/",
    powers: "3D relief, the water surface in the replay",
    need: "Elevation tiles",
    coverage: "Global, ~30 m",
    format: "Terrarium PNG / quantized-mesh",
    licence: "Open (AWS); Cesium ion free tier",
    priority: 1,
    access: "open",
    live: true,
    collect: ["Nothing to collect. Add NEXT_PUBLIC_CESIUM_ION_TOKEN for sharper relief."],
  },
];
