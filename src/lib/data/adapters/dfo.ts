// Dartmouth Flood Observatory, Global Active Archive of Large Flood Events
// (1985–present). The curated "Global Flood Records" release is on Zenodo:
// DOI 10.5281/zenodo.19288171 (check the licence on the record).
// Download the CSV and set DFO_CSV_PATH. Column names differ between releases,
// so several aliases are accepted.
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

const toIso = (s: string) => {
  if (!s) return "";
  const t = Date.parse(s);
  return isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
};

export const dfoAdapter: FloodSourceAdapter = {
  id: "dfo",
  name: "Dartmouth Flood Observatory",
  kind: "observed-extent",
  coverage: "Global large floods, 1985–present, from news, government and satellite sources",
  licence: "Check the Zenodo record (CC BY 4.0 / CC0 announced)",
  url: "https://doi.org/10.5281/zenodo.19288171",
  setupHint: "Download the DFO CSV from Zenodo and set DFO_CSV_PATH.",
  isConfigured: () => !!resolveDataPath(process.env.DFO_CSV_PATH),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const p = resolveDataPath(process.env.DFO_CSV_PATH);
    if (!p) return [];
    const out: FloodEvent[] = [];
    for (const r of parseCsv(readText(p))) {
      const start = toIso(pick(r, "Began", "began", "start_date", "Start"));
      const lat = num(pick(r, "lat", "Lat", "centroid_y", "dfo_centroid_y"));
      const lon = num(pick(r, "long", "lon", "Long", "centroid_x", "dfo_centroid_x"));
      if (!start || lat == null || lon == null) continue;
      const year = +start.slice(0, 4);
      if (year < yearMin || year > yearMax) continue;
      const end = toIso(pick(r, "Ended", "ended", "end_date")) || start;
      const id = pick(r, "ID", "id", "dfo_id", "Register #");
      const dead = num(pick(r, "Dead", "dead", "deaths"));
      const displaced = num(pick(r, "Displaced", "displaced"));
      const severity = num(pick(r, "Severity", "severity"));
      const area = num(pick(r, "Area", "area", "area_km2"));
      const dur = daysBetween(start, end);
      out.push({
        id: `dfo-${id}`,
        name: `${pick(r, "MainCause", "main_cause") || "Flood"} (DFO ${id})`,
        country: pick(r, "Country", "country"), region: regionFor(lat, lon), lat, lon,
        start, year, month: +start.slice(5, 7) - 1, durationDays: dur,
        cause: mapCause(pick(r, "MainCause", "main_cause")),
        deaths: dead, affected: displaced, damageUsdM: null, areaKm2: area,
        magnitude: area && severity ? Math.round(Math.log10(dur * severity * area) * 10) / 10 : null,
        provenance: "observed",
        sources: [{ source: "dfo", recordId: id, url: "https://floodobservatory.colorado.edu" }],
      });
    }
    return out;
  },
};
