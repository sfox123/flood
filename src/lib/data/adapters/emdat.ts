// EM-DAT, the International Disaster Database (CRED / UCLouvain).
// https://public.emdat.be — free registration, non-commercial use only and no
// redistribution of the raw data. So the app reads YOUR local export: download
// "Natural > Hydrological > Flood" as xlsx, save the sheet as CSV, and set
// EMDAT_CSV_PATH. Do not commit that file to a public repo.
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { isoDate, daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

export const emdatAdapter: FloodSourceAdapter = {
  id: "emdat",
  name: "EM-DAT (CRED)",
  kind: "impact",
  coverage: "Global, 1900–present, events meeting EM-DAT entry criteria",
  licence: "Non-commercial, registration required, no raw redistribution",
  url: "https://public.emdat.be",
  setupHint: "Export floods from public.emdat.be as CSV and set EMDAT_CSV_PATH.",
  isConfigured: () => !!resolveDataPath(process.env.EMDAT_CSV_PATH),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const p = resolveDataPath(process.env.EMDAT_CSV_PATH);
    if (!p) return [];
    const out: FloodEvent[] = [];
    for (const r of parseCsv(readText(p))) {
      if (!/flood/i.test(pick(r, "Disaster Type", "Disaster Subgroup"))) continue;
      const year = num(pick(r, "Start Year", "Year"));
      const lat = num(pick(r, "Latitude")), lon = num(pick(r, "Longitude"));
      // EM-DAT coordinates are often blank. Those rows need geocoding from
      // "Location"/admin units (see README, "Geocoding"); they are skipped here.
      if (year == null || year < yearMin || year > yearMax || lat == null || lon == null) continue;
      const m = num(pick(r, "Start Month")), d = num(pick(r, "Start Day"));
      const start = isoDate(year, m, d);
      const ey = num(pick(r, "End Year")) ?? year;
      const end = isoDate(ey, num(pick(r, "End Month")) ?? m, num(pick(r, "End Day")) ?? d);
      const dmgK = num(pick(r, "Total Damage, Adjusted ('000 US$)", "Total Damage ('000 US$)", "Total Damages ('000 US$)"));
      const id = pick(r, "DisNo.", "Dis No");
      out.push({
        id: `emdat-${id}`,
        name: pick(r, "Event Name") || `${pick(r, "Disaster Subtype") || "Flood"}, ${pick(r, "Location").slice(0, 60)}`,
        country: pick(r, "Country"), iso3: pick(r, "ISO"),
        region: regionFor(lat, lon), lat, lon, start, year, month: (m ?? 1) - 1,
        durationDays: daysBetween(start, end),
        cause: mapCause(`${pick(r, "Disaster Subtype")} ${pick(r, "Origin", "Associated Types", "Associated Dis")}`),
        deaths: num(pick(r, "Total Deaths")), affected: num(pick(r, "Total Affected")),
        damageUsdM: dmgK == null ? null : dmgK / 1000, areaKm2: null,
        provenance: "observed",
        sources: [{ source: "emdat", recordId: id, url: "https://public.emdat.be" }],
      });
    }
    return out;
  },
};
