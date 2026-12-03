// SAMPLE DATA. Not real records.
//
// - LANDMARKS: well-known floods with approximate figures rounded from public
//   reporting. Good enough for a demo, NOT for analysis; verify against EM-DAT,
//   DFO and national records before quoting any number.
// - SYNTHETIC: ~2,400 generated events (seeded, deterministic) placed around
//   flood-prone river basins, with a reporting bias that grows towards the
//   present, so the 1900-2025 timeline looks like a real archive.
//
// Everything produced here carries provenance "sample-landmark" or "synthetic"
// and the source id "sample", and the UI labels it as such.

import type { CauseId, FloodEvent } from "../types";

type LM = [number, number, number, number, string, CauseId, number | null, number | null, number | null, number | null, number, string, string, string];

// [year, month0, lat, lon, region, cause, deaths, affected, damage $M, area km2, days, name, country, iso3]
const LANDMARKS: LM[] = [
  [2025, 10, 7.3, 80.6, "South Asia", "cyclone", 640, 2000000, 4000, 4500, 10, "Cyclone Ditwah floods", "Sri Lanka", "LKA"],
  [2024, 9, 39.4, -0.5, "Europe", "flash", 230, 300000, 11000, 500, 3, "Valencia flash floods", "Spain", "ESP"],
  [2024, 4, -30.0, -51.2, "Brazil & Southern Cone", "heavy-rain", 183, 2400000, 7000, 15000, 30, "Rio Grande do Sul floods", "Brazil", "BRA"],
  [2023, 8, 32.75, 22.6, "Middle East & North Africa", "dam-failure", 5900, 250000, 1700, 100, 3, "Derna dam collapse", "Libya", "LBY"],
  [2022, 7, 26.5, 68.0, "Pakistan & Afghanistan", "monsoon", 1739, 33000000, 30000, 85000, 90, "Pakistan floods", "Pakistan", "PAK"],
  [2021, 6, 50.5, 6.9, "Europe", "heavy-rain", 243, 200000, 43000, 8000, 6, "Western Europe floods", "Germany", "DEU"],
  [2019, 2, -19.5, 34.6, "Southern Africa", "cyclone", 1300, 3000000, 2200, 20000, 25, "Cyclone Idai floods", "Mozambique", "MOZ"],
  [2018, 7, 10.0, 76.5, "South Asia", "monsoon", 480, 5400000, 4300, 10000, 20, "Kerala floods", "India", "IND"],
  [2017, 4, 6.68, 80.4, "South Asia", "monsoon", 219, 700000, 400, 1200, 14, "Kalu Ganga monsoon floods (Ratnapura)", "Sri Lanka", "LKA"],
  [2013, 5, 30.5, 79.2, "South Asia", "flash", 6050, 500000, 1500, 5000, 7, "Uttarakhand floods", "India", "IND"],
  [2011, 7, 15.0, 100.5, "Mainland Southeast Asia", "monsoon", 815, 13600000, 45000, 90000, 150, "Thailand floods", "Thailand", "THA"],
  [2010, 6, 28.5, 69.5, "Pakistan & Afghanistan", "monsoon", 1985, 20000000, 10000, 160000, 75, "Indus floods", "Pakistan", "PAK"],
  [2008, 4, 16.0, 95.0, "Mainland Southeast Asia", "storm-surge", 138000, 2400000, 4000, 30000, 14, "Cyclone Nargis surge", "Myanmar", "MMR"],
  [2005, 7, 29.95, -90.07, "United States & Canada", "storm-surge", 1833, 500000, 125000, 20000, 30, "Hurricane Katrina flooding", "United States", "USA"],
  [2000, 1, -24.5, 33.0, "Southern Africa", "heavy-rain", 800, 4500000, 500, 30000, 40, "Limpopo floods", "Mozambique", "MOZ"],
  [1999, 11, 10.6, -66.9, "Andes & Colombia", "flash", 10000, 300000, 3000, 300, 4, "Vargas mudflows", "Venezuela", "VEN"],
  [1998, 6, 30.5, 114.0, "China", "monsoon", 4150, 180000000, 30000, 250000, 60, "Yangtze floods", "China", "CHN"],
  [1998, 6, 23.8, 90.4, "South Asia", "monsoon", 1050, 30000000, 2800, 100000, 65, "Bangladesh floods", "Bangladesh", "BGD"],
  [1993, 6, 39.0, -91.0, "United States & Canada", "heavy-rain", 48, 500000, 15000, 80000, 120, "Great Mississippi flood", "United States", "USA"],
  [1988, 7, 23.7, 90.3, "South Asia", "monsoon", 2379, 45000000, 2100, 82000, 30, "Bangladesh floods (1988)", "Bangladesh", "BGD"],
  [1975, 7, 32.97, 113.6, "China", "dam-failure", 26000, 10000000, null, 12000, 10, "Banqiao dam failure", "China", "CHN"],
  [1970, 10, 22.3, 90.8, "South Asia", "storm-surge", 300000, 3600000, 86, null, 5, "Bhola cyclone surge", "Bangladesh", "BGD"],
  [1953, 0, 51.6, 4.0, "Europe", "storm-surge", 1836, 100000, null, 1650, 4, "North Sea flood", "Netherlands", "NLD"],
  [1938, 5, 34.8, 114.0, "China", "dam-failure", 500000, 3000000, null, 54000, 60, "Yellow River dike breach", "China", "CHN"],
  [1931, 6, 30.6, 114.3, "China", "monsoon", 2000000, 28000000, null, 180000, 90, "Central China floods", "China", "CHN"],
  [1927, 3, 33.4, -91.0, "United States & Canada", "heavy-rain", 500, 700000, 400, 70000, 120, "Great Mississippi flood (1927)", "United States", "USA"],
];

// Flood-prone anchor points (rivers, deltas, coasts) used to place synthetic events on land.
// [lat, lon, region, country, iso3]
const ANCHORS: [number, number, string, string, string][] = [
  [25.6, 85.1, "South Asia", "India", "IND"], [26.2, 91.7, "South Asia", "India", "IND"], [22.6, 88.4, "South Asia", "India", "IND"],
  [19.1, 72.9, "South Asia", "India", "IND"], [13.1, 80.3, "South Asia", "India", "IND"], [20.3, 85.8, "South Asia", "India", "IND"],
  [23.8, 90.4, "South Asia", "Bangladesh", "BGD"], [22.8, 89.5, "South Asia", "Bangladesh", "BGD"], [24.9, 91.9, "South Asia", "Bangladesh", "BGD"],
  [27.7, 85.3, "South Asia", "Nepal", "NPL"], [26.5, 87.3, "South Asia", "Nepal", "NPL"], [6.9, 79.9, "South Asia", "Sri Lanka", "LKA"],
  [7.9, 81.0, "South Asia", "Sri Lanka", "LKA"], [31.5, 74.3, "Pakistan & Afghanistan", "Pakistan", "PAK"], [25.4, 68.4, "Pakistan & Afghanistan", "Pakistan", "PAK"],
  [34.0, 71.6, "Pakistan & Afghanistan", "Pakistan", "PAK"], [36.7, 67.1, "Pakistan & Afghanistan", "Afghanistan", "AFG"],
  [30.6, 114.3, "China", "China", "CHN"], [28.2, 112.9, "China", "China", "CHN"], [23.1, 113.3, "China", "China", "CHN"],
  [29.6, 106.5, "China", "China", "CHN"], [34.7, 113.6, "China", "China", "CHN"], [32.1, 118.8, "China", "China", "CHN"], [25.3, 110.3, "China", "China", "CHN"],
  [21.0, 105.8, "Mainland Southeast Asia", "Viet Nam", "VNM"], [10.0, 105.8, "Mainland Southeast Asia", "Viet Nam", "VNM"],
  [13.8, 100.5, "Mainland Southeast Asia", "Thailand", "THA"], [11.6, 104.9, "Mainland Southeast Asia", "Cambodia", "KHM"],
  [17.97, 102.6, "Mainland Southeast Asia", "Lao PDR", "LAO"], [16.8, 96.2, "Mainland Southeast Asia", "Myanmar", "MMR"],
  [-6.2, 106.8, "Indonesia & Malaysia", "Indonesia", "IDN"], [-7.25, 112.75, "Indonesia & Malaysia", "Indonesia", "IDN"],
  [3.6, 98.7, "Indonesia & Malaysia", "Indonesia", "IDN"], [-0.03, 109.3, "Indonesia & Malaysia", "Indonesia", "IDN"], [3.1, 101.7, "Indonesia & Malaysia", "Malaysia", "MYS"],
  [14.6, 121.0, "Philippines", "Philippines", "PHL"], [10.7, 122.6, "Philippines", "Philippines", "PHL"], [7.2, 125.5, "Philippines", "Philippines", "PHL"],
  [-1.3, 36.8, "East Africa", "Kenya", "KEN"], [-2.3, 40.1, "East Africa", "Kenya", "KEN"], [9.0, 38.7, "East Africa", "Ethiopia", "ETH"],
  [2.0, 45.3, "East Africa", "Somalia", "SOM"], [4.85, 31.6, "East Africa", "South Sudan", "SSD"], [15.6, 32.5, "East Africa", "Sudan", "SDN"],
  [0.35, 32.6, "East Africa", "Uganda", "UGA"], [-6.8, 39.3, "East Africa", "Tanzania", "TZA"],
  [6.5, 3.4, "West Africa & Sahel", "Nigeria", "NGA"], [7.8, 6.7, "West Africa & Sahel", "Nigeria", "NGA"], [13.5, 2.1, "West Africa & Sahel", "Niger", "NER"],
  [12.6, -8.0, "West Africa & Sahel", "Mali", "MLI"], [14.7, -17.4, "West Africa & Sahel", "Senegal", "SEN"], [5.6, -0.2, "West Africa & Sahel", "Ghana", "GHA"],
  [12.1, 15.0, "West Africa & Sahel", "Chad", "TCD"], [-4.3, 15.3, "West Africa & Sahel", "DR Congo", "COD"],
  [-19.8, 34.9, "Southern Africa", "Mozambique", "MOZ"], [-15.8, 35.0, "Southern Africa", "Malawi", "MWI"], [-29.9, 31.0, "Southern Africa", "South Africa", "ZAF"],
  [-18.9, 47.5, "Southern Africa", "Madagascar", "MDG"], [-17.8, 31.0, "Southern Africa", "Zimbabwe", "ZWE"],
  [-3.1, -60.0, "Brazil & Southern Cone", "Brazil", "BRA"], [-22.9, -43.2, "Brazil & Southern Cone", "Brazil", "BRA"], [-12.97, -38.5, "Brazil & Southern Cone", "Brazil", "BRA"],
  [-27.5, -58.8, "Brazil & Southern Cone", "Argentina", "ARG"], [-34.6, -58.4, "Brazil & Southern Cone", "Argentina", "ARG"], [-25.3, -57.6, "Brazil & Southern Cone", "Paraguay", "PRY"],
  [4.7, -74.1, "Andes & Colombia", "Colombia", "COL"], [-12.0, -77.0, "Andes & Colombia", "Peru", "PER"], [-2.2, -79.9, "Andes & Colombia", "Ecuador", "ECU"],
  [-16.5, -68.1, "Andes & Colombia", "Bolivia", "BOL"], [8.0, -66.0, "Andes & Colombia", "Venezuela", "VEN"],
  [19.4, -99.1, "Mexico & Central America", "Mexico", "MEX"], [18.0, -92.9, "Mexico & Central America", "Mexico", "MEX"], [14.1, -87.2, "Mexico & Central America", "Honduras", "HND"],
  [14.6, -90.5, "Mexico & Central America", "Guatemala", "GTM"], [18.5, -72.3, "Mexico & Central America", "Haiti", "HTI"],
  [29.8, -95.4, "United States & Canada", "United States", "USA"], [38.6, -90.2, "United States & Canada", "United States", "USA"], [35.2, -80.8, "United States & Canada", "United States", "USA"],
  [41.6, -93.6, "United States & Canada", "United States", "USA"], [38.6, -121.5, "United States & Canada", "United States", "USA"], [49.9, -97.1, "United States & Canada", "Canada", "CAN"],
  [51.0, -114.1, "United States & Canada", "Canada", "CAN"],
  [48.2, 16.4, "Europe", "Austria", "AUT"], [50.1, 14.4, "Europe", "Czechia", "CZE"], [44.8, 20.5, "Europe", "Serbia", "SRB"], [45.4, 11.9, "Europe", "Italy", "ITA"],
  [51.5, -0.1, "Europe", "United Kingdom", "GBR"], [43.6, 3.9, "Europe", "France", "FRA"], [52.2, 21.0, "Europe", "Poland", "POL"], [45.8, 24.1, "Europe", "Romania", "ROU"],
  [37.9, -1.1, "Europe", "Spain", "ESP"], [39.6, 22.4, "Europe", "Greece", "GRC"],
  [33.3, 44.4, "Middle East & North Africa", "Iraq", "IRQ"], [36.3, 59.6, "Middle East & North Africa", "Iran", "IRN"], [15.4, 44.2, "Middle East & North Africa", "Yemen", "YEM"],
  [30.0, 31.2, "Middle East & North Africa", "Egypt", "EGY"], [33.6, -7.6, "Middle East & North Africa", "Morocco", "MAR"], [36.8, 3.1, "Middle East & North Africa", "Algeria", "DZA"],
  [41.0, 29.0, "Middle East & North Africa", "Türkiye", "TUR"],
  [-27.5, 153.0, "Australia & Pacific", "Australia", "AUS"], [-33.9, 151.2, "Australia & Pacific", "Australia", "AUS"], [-19.3, 146.8, "Australia & Pacific", "Australia", "AUS"],
  [-18.1, 178.4, "Australia & Pacific", "Fiji", "FJI"], [-41.3, 174.8, "Australia & Pacific", "New Zealand", "NZL"],
  [55.0, 82.9, "Russia & Central Asia", "Russia", "RUS"], [52.3, 104.3, "Russia & Central Asia", "Russia", "RUS"], [45.0, 38.97, "Russia & Central Asia", "Russia", "RUS"],
  [43.2, 76.9, "Russia & Central Asia", "Kazakhstan", "KAZ"], [41.3, 69.3, "Russia & Central Asia", "Uzbekistan", "UZB"], [38.6, 68.8, "Russia & Central Asia", "Tajikistan", "TJK"],
  [35.7, 139.7, "Japan & Korea", "Japan", "JPN"], [34.4, 132.5, "Japan & Korea", "Japan", "JPN"], [33.6, 130.4, "Japan & Korea", "Japan", "JPN"],
  [37.6, 127.0, "Japan & Korea", "Republic of Korea", "KOR"], [39.0, 125.75, "Japan & Korea", "DPR Korea", "PRK"],
];

function mulberry32(a: number) {
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function causeFor(region: string, r: number): CauseId {
  if (/South Asia|Pakistan|Southeast|China/.test(region)) return r < 0.5 ? "monsoon" : r < 0.72 ? "heavy-rain" : r < 0.86 ? "cyclone" : r < 0.96 ? "flash" : "dam-failure";
  if (/Philippines|Japan|Mexico|Southern Africa|Australia/.test(region)) return r < 0.42 ? "cyclone" : r < 0.75 ? "heavy-rain" : r < 0.9 ? "flash" : "storm-surge";
  if (/Europe|Russia|Canada/.test(region)) return r < 0.45 ? "heavy-rain" : r < 0.7 ? "snowmelt" : r < 0.9 ? "flash" : r < 0.96 ? "storm-surge" : "dam-failure";
  return r < 0.55 ? "heavy-rain" : r < 0.78 ? "flash" : r < 0.9 ? "monsoon" : r < 0.96 ? "cyclone" : "dam-failure";
}

let cache: FloodEvent[] | null = null;

export function sampleEvents(): FloodEvent[] {
  if (cache) return cache;
  const out: FloodEvent[] = [];

  LANDMARKS.forEach((r, i) => {
    const [year, month, lat, lon, region, cause, deaths, affected, damageUsdM, areaKm2, durationDays, name, country, iso3] = r;
    out.push({
      id: `lm-${year}-${iso3.toLowerCase()}-${i}`,
      name, country, iso3, region, lat, lon,
      start: `${year}-${pad(month + 1)}-${pad(Math.min(28, 5 + ((i * 7) % 20)))}`,
      year, month, durationDays, cause, deaths, affected, damageUsdM, areaKm2,
      landmark: true, provenance: "sample-landmark", sources: [{ source: "sample" }],
    });
  });

  const rng = mulberry32(20261203);
  const N = 2400;
  for (let i = 0; i < N; i++) {
    const a = ANCHORS[Math.floor(rng() * ANCHORS.length)];
    // reporting bias: far more records in recent decades
    const year = Math.min(2025, Math.floor(1900 + 126 * Math.pow(rng(), 0.42)));
    const month = Math.floor(rng() * 12);
    const lat = a[0] + (rng() - 0.5) * 2.4;
    const lon = a[1] + (rng() - 0.5) * 2.8;
    const cause = causeFor(a[2], rng());
    const satelliteEra = year >= 1985;
    const detectedOnly = satelliteEra && rng() < 0.16;
    const sev = Math.pow(rng(), 2.8);
    const oldRecord = year < 1960;
    const deaths = detectedOnly ? null : Math.round(sev * 450 + rng() * 18);
    const affected = detectedOnly ? null : Math.round(sev * 1_800_000 + rng() * 12_000);
    const damageUsdM = detectedOnly || (oldRecord && rng() < 0.7) ? null : Math.round((sev * 1800 + rng() * 15) * 10) / 10;
    const areaKm2 = satelliteEra || rng() < 0.3 ? Math.round(250 + Math.pow(rng(), 2.2) * 85000) : null;
    const durationDays = Math.max(2, Math.min(120, Math.round(4 + Math.pow(rng(), 1.8) * 65)));
    out.push({
      id: `syn-${String(i).padStart(4, "0")}`,
      name: "", country: a[3], iso3: a[4], region: a[2], lat, lon,
      start: `${year}-${pad(month + 1)}-${pad(1 + Math.floor(rng() * 27))}`,
      year, month, durationDays, cause, deaths, affected, damageUsdM, areaKm2,
      magnitude: areaKm2 ? Math.round(Math.log10(durationDays * (1 + sev * 2) * areaKm2) * 10) / 10 : null,
      detectedOnly, provenance: "synthetic", sources: [{ source: "sample" }],
    });
  }
  cache = out;
  return out;
}
