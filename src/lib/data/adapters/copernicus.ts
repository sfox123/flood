// Copernicus Emergency Management Service: GFM and GloFAS.
//
// These are not event catalogues, so they add no rows to the archive. They feed
// the 3D replay instead:
//  - GFM (Global Flood Monitoring): Sentinel-1 flood extent, every pass, global,
//    2015–present. Used as the "observed extent" mask that clips the water.
//    API: https://api.gfm.eodc.eu/v2/ (free account). WMS/WCS also available.
//  - GloFAS: modelled river discharge, 1979–present reanalysis + forecasts.
//    Used as the hydrograph that drives the water level over time.
//    Data via the EWDS / CDS API (Python cdsapi). scripts/fetch_glofas.py turns
//    a point time-series into data/hydrographs/<eventId>.json, which
//    /api/hydrograph/[id] serves to the replay.
import type { FloodSourceAdapter } from "./types";

export const gfmAdapter: FloodSourceAdapter = {
  id: "gfm",
  name: "Copernicus GFM (Sentinel-1)",
  kind: "observed-extent",
  coverage: "Global, every Sentinel-1 pass, 2015–present, 20 m",
  licence: "Copernicus free & open",
  url: "https://global-flood.emergency.copernicus.eu/technical-information/glofas-gfm/",
  setupHint: "Create a GFM account and set GFM_API_USER / GFM_API_PASSWORD to fetch extents for replays.",
  isConfigured: () => !!(process.env.GFM_API_USER && process.env.GFM_API_PASSWORD),
  async load() {
    return [];
  },
};

/** Fetch GFM observed-flood products for an area and date window. Server side only. */
export async function gfmProducts(bbox: [number, number, number, number], from: string, to: string) {
  const user = process.env.GFM_API_USER, pass = process.env.GFM_API_PASSWORD;
  if (!user || !pass) return null;
  const api = "https://api.gfm.eodc.eu/v2";
  const login = await fetch(`${api}/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user, password: pass }),
  });
  if (!login.ok) throw new Error(`GFM login ${login.status}`);
  const { access_token } = (await login.json()) as { access_token: string };
  // Register an AOI then list products in the window. See the GFM API docs for
  // the current request shapes; they have changed between versions.
  const [w, s, e, n] = bbox;
  const aoi = await fetch(`${api}/aoi/create`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${access_token}` },
    body: JSON.stringify({ aoi_name: `iwmi-${Date.now()}`, description: "IWMI replay", user_id: user, geoJSON: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } }),
  });
  if (!aoi.ok) throw new Error(`GFM aoi ${aoi.status}`);
  const { aoi_id } = (await aoi.json()) as { aoi_id: string };
  const prods = await fetch(`${api}/aoi/${aoi_id}/products?time=range&from=${from}T00:00:00&to=${to}T23:59:59`, { headers: { Authorization: `Bearer ${access_token}` } });
  return prods.ok ? prods.json() : null;
}

export const glofasAdapter: FloodSourceAdapter = {
  id: "glofas",
  name: "Copernicus GloFAS v4",
  kind: "model",
  coverage: "Global river discharge, 1979–present reanalysis, ~5 km",
  licence: "Copernicus free & open",
  url: "https://ewds.climate.copernicus.eu",
  setupHint: "Run scripts/fetch_glofas.py (needs an EWDS key) to write hydrographs to data/hydrographs/.",
  isConfigured: () => !!process.env.GLOFAS_EWDS_KEY,
  async load() {
    return [];
  },
};
