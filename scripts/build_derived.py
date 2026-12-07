"""Build the small files the app reads (data/derived/) from the raw downloads (data/raw/).

    python scripts/build_derived.py

Inputs (the newest match of each is used; only the EM-DAT export is required):
  data/raw/public_emdat_custom_request_*.xlsx       EM-DAT public export (all natural hazards)
  data/raw/EMDAT_Global_Hazard_Frequency*.xlsx       only its Country_Frequency sheet (country centroids)
  data/raw/AFRIC*Flood_Hazard*.zip                   Africa GAUL admin-2 shapefile with flood counts
  data/raw/gadm/gadm41_<ISO>_<level>.json.zip        GADM 4.1 admin-1/2 boundaries (geodata.ucdavis.edu)
  data/raw/dfo/Global_Flood_Records.gpkg             DFO Global Flood Records (Zenodo 10.5281/zenodo.19288171)
  data/raw/naturalearth/ne_50m_admin_0_countries.zip Natural Earth countries
  data/raw/geonames/cities1000.zip                   GeoNames places with population >= 1000
  data/raw/desinventar/DI_export_<iso>.zip           DesInventar national loss databases (desinventar.net)
  data/raw/gfd/gfd_footprints.geojson                Global Flood Database footprints (scripts/export_gfd.py)
  data/raw/gfm/<dfo_id>.json                         Copernicus GFM extents of DFO floods (scripts/fetch_gfm.py)

Outputs (data/derived/, git-ignored: they inherit EM-DAT's / GADM's no-redistribution licences):
  emdat_floods.json           every EM-DAT flood, trimmed to the fields we use, with a map position
  country_stats.json          per country: hazard counts, flood impacts by year, geotag coverage
  admin_flood_frequency.csv   floods per admin unit (GAUL + GADM, admin-1 + admin-2), by decade
  africa_adm2.geojson         simplified Africa districts; flood counts recomputed from EM-DAT
  admin_units.json            GADM admin-1/2 centroids {gid: [lon, lat, name]}
  dfo_floods.json             DFO large floods with position, country and links to EM-DAT
  dfo_extents.geojson         simplified DFO affected-area polygons
  countries.geojson           simplified country outlines with ISO3
  places.json                 populated places [name, lon, lat, population, ISO3], largest first
  desinventar_floods.json     DesInventar flood records grouped into events (country, <=2-day gaps)
  desinventar_admin_frequency.csv  DesInventar flood records per admin unit, by decade
  gfd_events.json             Global Flood Database floods: DFO id, dates, flooded area, position
  gfd_footprints/<dfo_id>.json  each flood's satellite-observed footprint (1 km, simplified),
                              one file per flood so the replay loads only the one it shows
  gfm_events.json             DFO floods since 2015 with a Copernicus GFM (Sentinel-1) extent
  gfm_footprints/<dfo_id>.json  each one's maximum observed extent (~100 m, simplified)
  manifest.json               inputs (with checksums), outputs and build statistics

Map positions, best first: the record's own coordinates; the mean centroid of the admin-2 units it
lists (GADM, then GAUL); of its admin-1 units (GADM, then GAUL); the country centroid.
"""
from __future__ import annotations

import calendar
import collections
import csv
import datetime as dt
import hashlib
import json
import math
import re
import sqlite3
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

import openpyxl
import shapefile  # pyshp
from shapely import wkb
from shapely.geometry import Point, mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "derived"

# historical states in EM-DAT -> the present-day country whose centroid we use
SUCCESSOR = {"SUN": "RUS", "YUG": "SRB", "SCG": "SRB", "CSK": "CZE", "DDR": "DEU", "DFR": "DEU", "YMD": "YEM", "YMN": "YEM", "ANT": "CUW", "AZO": "PRT"}
SIMPLIFY_DEG = 0.01  # ~1 km: plenty for a globe, keeps the GeoJSON small
DECADES = ["pre1990", "1990s", "2000s", "2010s", "2020s"]


# ---------------------------------------------------------------- helpers
def newest(pattern: str, required: bool = True) -> Path | None:
    found = sorted(RAW.glob(pattern), key=lambda p: p.stat().st_mtime)
    if not found:
        if required:
            sys.exit(f"Missing input: data/raw/{pattern}")
        print(f"  (optional input not found: data/raw/{pattern})")
        return None
    return found[-1]


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sheet_rows(path: Path, sheet: str | int = 0):
    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb.worksheets[sheet] if isinstance(sheet, int) else wb[sheet]
    ws.reset_dimensions()  # EM-DAT exports declare a wrong sheet size
    it = ws.iter_rows(values_only=True)
    hdr = [str(h).strip() if h is not None else "" for h in next(it)]
    for r in it:
        if r and r[0] not in (None, ""):
            yield dict(zip(hdr, r))


def blank(v) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def num(v):
    if blank(v):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f.is_integer() else round(f, 4)


def yes(v) -> bool:
    return str(v).strip().lower() == "yes"


def vmean(points: list[tuple[float, float]]) -> tuple[float, float]:
    """Mean position on the sphere (safe across the dateline)."""
    x = y = z = 0.0
    for lon, lat in points:
        lo, la = math.radians(lon), math.radians(lat)
        x += math.cos(la) * math.cos(lo)
        y += math.cos(la) * math.sin(lo)
        z += math.sin(la)
    n = len(points)
    x, y, z = x / n, y / n, z / n
    return round(math.degrees(math.atan2(y, x)), 4), round(math.degrees(math.atan2(z, math.hypot(x, y))), 4)


def inside_point(g) -> tuple[float, float]:
    p = g.centroid
    if not g.contains(p):
        p = g.representative_point()
    return round(p.x, 4), round(p.y, 4)


def round_geom(geo: dict, nd: int = 4) -> dict:
    def r(c):
        return [round(c[0], nd), round(c[1], nd)] if isinstance(c[0], (int, float)) else [r(x) for x in c]
    return {"type": geo["type"], "coordinates": r(geo["coordinates"])}


def decade(year: int) -> str:
    return "pre1990" if year < 1990 else f"{year // 10 * 10}s"


# ---------------------------------------------------------------- optional sources
def load_natural_earth(path: Path | None):
    """Country polygons keyed by ISO3, a spatial index for point-in-country, ISO2 -> ISO3."""
    if not path:
        return [], None, {}
    sf = shapefile.Reader(str(path))
    names = [f[0] for f in sf.fields[1:]]
    feats, iso2 = [], {}
    for sr in sf.iterShapeRecords():
        r = dict(zip(names, sr.record))
        iso = r["ISO_A3"] if r["ISO_A3"] not in ("-99", "", None) else r["ADM0_A3"]
        g = shape(sr.shape.__geo_interface__)
        if not g.is_valid:
            g = g.buffer(0)
        feats.append({"iso": iso, "name": r["NAME"], "geom": g, "label": (round(float(r["LABEL_X"]), 3), round(float(r["LABEL_Y"]), 3))})
        if r.get("ISO_A2") not in ("-99", "", None):
            iso2[r["ISO_A2"]] = iso
    return feats, STRtree([f["geom"] for f in feats]), iso2


def country_at(ne_feats, tree, lon: float, lat: float) -> str | None:
    if tree is None:
        return None
    p = Point(lon, lat)
    for i in tree.query(p):
        if ne_feats[i]["geom"].covers(p):
            return ne_feats[i]["iso"]
    # coastal points just offshore: nearest country within ~50 km
    i = tree.nearest(p)
    return ne_feats[i]["iso"] if ne_feats[i]["geom"].distance(p) < 0.5 else None


def load_gadm(folder: Path) -> tuple[dict, int, int]:
    """GID -> (lon, lat, name) for every GADM admin-1/2 unit downloaded."""
    units, files, size = {}, 0, 0
    for z in sorted(folder.glob("gadm41_*_[12].json.zip")):
        files += 1
        size += z.stat().st_size
        level = z.name.rsplit("_", 1)[1][0]
        with zipfile.ZipFile(z) as zf:
            data = json.loads(zf.read(zf.namelist()[0]))
        for f in data["features"]:
            pr = f["properties"]
            try:
                g = shape(f["geometry"])
                if not g.is_valid:
                    g = g.buffer(0)
                lon, lat = inside_point(g)
            except Exception:
                continue
            units[pr[f"GID_{level}"]] = (lon, lat, pr.get(f"NAME_{level}"))
    return units, files, size


def gpkg_geom(blob: bytes):
    """Decode a GeoPackage geometry blob (GP header + WKB)."""
    flags = blob[3]
    env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(flags >> 1) & 7]
    return wkb.loads(blob[8 + env:])


def load_dfo(path: Path | None, ne_feats, tree, emdat_links: dict[str, list[str]], name_to_iso: dict[str, str]):
    if not path:
        return [], []
    con = sqlite3.connect(path)
    cols = [r[1] for r in con.execute('pragma table_info("combined_floods")')]
    records, extents = [], []
    for row in con.execute('select * from "combined_floods"'):
        r = dict(zip(cols, row))
        if not r["geom"] or not r["BeginDate"]:
            continue
        g = gpkg_geom(r["geom"])
        if not g.is_valid:
            g = g.buffer(0)
        lon, lat = inside_point(g)
        rid = str(r["ReportNumber"]).strip()
        country = (r["Country"] or "").strip()
        iso = country_at(ne_feats, tree, lon, lat) or name_to_iso.get(country.lower())
        rec = {
            "id": rid, "glide": r["GlideNumber"] or None,
            "start": r["BeginDate"][:10], "end": (r["EndDate"] or r["BeginDate"])[:10],
            "country": country, "iso": iso, "subdivision": r["SubdivisionName"] or None,
            "lat": lat, "lon": lon,
            "areaKm2": num(r["Area"]), "deaths": num(r["NumberOfFatalities"]), "displaced": num(r["NumberOfDisplaced"]),
            "cause": r["MainCause"] or None, "severity": num(r["Severity"]), "impactIndex": num(r["FloodImpactIndex"]),
            "source": r["Source"] or None, "notes": (r["Notes"] or None),
            "emdat": emdat_links.get(rid),
        }
        records.append({k: v for k, v in rec.items() if v is not None})
        geom = g.simplify(0.02, preserve_topology=True)
        if not geom.is_empty:
            extents.append({"type": "Feature", "properties": {"id": rid, "start": rec["start"], "areaKm2": rec.get("areaKm2")},
                            "geometry": round_geom(mapping(geom), 3)})
    records.sort(key=lambda x: (x["start"], int(x["id"]) if x["id"].isdigit() else 0))
    return records, extents


def load_places(path: Path | None, iso2_to_3: dict[str, str]) -> list:
    if not path:
        return []
    out = []
    with zipfile.ZipFile(path) as zf:
        with zf.open(zf.namelist()[0]) as f:
            for line in f:
                c = line.decode("utf-8").rstrip("\n").split("\t")
                if len(c) < 15 or c[6] != "P":  # populated places only
                    continue
                pop = int(c[14] or 0)
                if pop < 1000:
                    continue
                out.append([c[1], round(float(c[5]), 4), round(float(c[4]), 4), pop, iso2_to_3.get(c[8], c[8])])
    out.sort(key=lambda x: -x[3])
    return out


def load_gfd(path: Path | None, ne_feats, tree):
    """Global Flood Database footprints exported by scripts/export_gfd.py."""
    if not path:
        return [], []
    data = json.loads(path.read_text(encoding="utf-8"))
    events, extents = [], []
    for f in data["features"]:
        pr, geo = f["properties"], f.get("geometry")
        g, bbox = None, None
        if geo and geo.get("coordinates"):
            try:
                g = shape(geo)
                if not g.is_valid:
                    g = g.buffer(0)
            except Exception:
                g = None
        if g is not None and not g.is_empty:
            lon, lat = inside_point(g)
            extents.append({"type": "Feature", "properties": {"id": pr["dfo_id"], "start": pr["start"], "km2": pr["flooded_km2"]},
                            "geometry": round_geom(mapping(g), 3)})
            bbox = [round(v, 3) for v in g.bounds]
        elif pr.get("dfo_x") is not None:
            lon, lat = round(pr["dfo_x"], 4), round(pr["dfo_y"], 4)
        else:
            continue
        iso = country_at(ne_feats, tree, lon, lat) or pr.get("cc")
        ev = {
            "id": pr["dfo_id"], "start": pr["start"], "end": pr["end"], "countries": pr.get("countries"), "iso": iso,
            "cause": pr.get("cause"), "deaths": pr.get("dead"), "displaced": pr.get("displaced"), "severity": pr.get("severity"),
            "glide": pr.get("glide"), "floodedKm2": pr.get("flooded_km2"), "lat": lat, "lon": lon,
            "footprint": g is not None and not g.is_empty, "bbox": bbox,
        }
        events.append({k: v for k, v in ev.items() if v is not None})
    events.sort(key=lambda e: (e["start"], int(e["id"]) if str(e["id"]).isdigit() else 0))
    return events, extents


def load_gfm(folder: Path, dfo_by_id: dict):
    """Copernicus GFM (Sentinel-1) extents of DFO floods, fetched by scripts/fetch_gfm.py."""
    events, extents = [], []
    for p in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        f = json.loads(p.read_text(encoding="utf-8"))
        pr, geo = f["properties"], f.get("geometry")
        if pr.get("status") != "ok" or not geo:
            continue
        d = dfo_by_id.get(str(pr["dfo_id"])) or {}
        g = shape(geo)
        lon, lat = (d["lon"], d["lat"]) if d.get("lon") is not None else inside_point(g)
        extents.append({"type": "Feature", "properties": {"id": pr["dfo_id"], "start": pr["start"], "km2": pr["floodedKm2"],
                                                          "scenes": pr["scenes"], "source": "Copernicus GFM",
                                                          "dates": [pr["sceneDates"][0], pr["sceneDates"][-1]] if pr.get("sceneDates") else None,
                                                          "sceneDates": pr.get("sceneDates")},
                         "geometry": geo})
        events.append({k: v for k, v in {
            "id": pr["dfo_id"], "start": pr["start"], "end": pr["end"], "country": d.get("country") or pr.get("country"),
            "iso": d.get("iso") or pr.get("iso"), "cause": d.get("cause"), "deaths": d.get("deaths"), "displaced": d.get("displaced"),
            "floodedKm2": pr["floodedKm2"], "scenes": pr["scenes"], "sceneDates": pr["sceneDates"], "seenPct": pr["seenPct"],
            "resM": pr["resM"], "lat": lat, "lon": lon, "bbox": [round(v, 3) for v in g.bounds],
        }.items() if v is not None})
    events.sort(key=lambda e: (e["start"], int(e["id"]) if str(e["id"]).isdigit() else 0))
    return events, extents


# ---------------------------------------------------------------- DesInventar
# Event names that mean flooding, across the languages national teams use:
#   English/Spanish/French/Portuguese, Indonesian (banjir), Vietnamese (lũ, lụt, ngập), Khmer (ទឹកជំនន់)
DI_FLOOD = re.compile(r"FLOOD|INUNDA|INOND|CHEIA|GLOF|CRUE|CRECIDA|SURGE|AVENIDA|ALUVI|BANJIR|^LŨ|LỤT|NGẬP|ទឹកជំនន់", re.I)
DI_GAP_DAYS, DI_MAX_SPAN = 2, 15
SURROGATES = re.compile(r"[\ud800-\udfff]")


def di_text(v) -> str:
    """Strip broken characters (lone surrogates) some national exports contain."""
    return SURROGATES.sub("", v or "").strip()


def di_rows(path: Path):
    """Stream (section, row dict) from a DesInventar XML export inside its zip."""
    with zipfile.ZipFile(path) as zf:
        name = next(n for n in zf.namelist() if n.lower().endswith(".xml"))
        with zf.open(name) as f:
            depth, section = 0, None
            for ev, el in ET.iterparse(f, events=("start", "end")):
                if ev == "start":
                    depth += 1
                    if depth == 2:
                        section = el.tag
                else:
                    if depth == 3 and el.tag == "TR":
                        if section in ("regiones", "fichas"):
                            yield section, {c.tag: di_text(c.text) for c in el}
                        el.clear()
                    elif depth == 2 and section == "fichas":
                        return  # everything we need comes before the extension tables
                    depth -= 1


def di_int(v) -> int:
    try:
        return max(0, int(float(v)))
    except (TypeError, ValueError):
        return 0


def load_desinventar(folder: Path, ne_feats, tree, country_point, country_name) -> tuple[list, list, dict]:
    """Flood records from every DI_export_<iso>.zip, grouped into events; plus per-unit counts."""
    events, unit_rows, stats = [], [], {}
    for z in sorted(folder.glob("DI_export_*.zip")):
        iso = z.stem.split("_")[-1].upper()
        regions: dict[str, tuple[float, float, str, int]] = {}
        cards, rejected_pts = [], 0
        for section, r in di_rows(z):
            if section == "regiones":
                try:
                    x, y = float(r.get("x") or 0), float(r.get("y") or 0)
                except ValueError:
                    continue
                if not (x or y) or abs(x) > 180 or abs(y) > 90:
                    continue
                # some national teams store projected or swapped coordinates: keep only points in the country
                if tree is not None and country_at(ne_feats, tree, x, y) != iso:
                    rejected_pts += 1
                    continue
                regions[r["codregion"]] = (round(x, 4), round(y, 4), r.get("nombre") or "", di_int(r.get("nivel")))
                continue
            ev_name = (r.get("evento") or "").strip()
            year = di_int(r.get("fechano"))
            if not DI_FLOOD.search(ev_name) or year < 1900:
                continue
            month, day = di_int(r.get("fechames")), di_int(r.get("fechadia"))
            if month > 12:
                month = 0
            # finest admin unit with a usable centre
            code, level, pt = None, None, None
            for lv in ("2", "1", "0"):
                c = r.get(f"level{lv}") or ""
                if c and c in regions:
                    code, level, pt = c, int(lv), regions[c][:2]
                    break
            try:
                la, lo = float(r.get("latitude") or 0), float(r.get("longitude") or 0)
            except ValueError:
                la = lo = 0
            geo = "adm2" if level in (1, 2) else "adm1" if level == 0 else None
            if (la or lo) and abs(la) <= 90 and abs(lo) <= 180 and (tree is None or country_at(ne_feats, tree, lo, la) == iso):
                pt, geo = (round(lo, 4), round(la, 4)), "point"
            if pt is None:
                cp = country_point(iso)
                if not cp:
                    continue
                pt, geo = cp, "country"
            names = [r.get(f"name{lv}") for lv in ("2", "1", "0") if r.get(f"name{lv}")]
            cards.append({
                "serial": r.get("serial"), "event": ev_name, "year": year, "month": month, "day": day,
                "date": dt.date(year, min(max(month, 1), 12), min(max(day, 1), 28)),
                "code": code or r.get("level0") or iso, "level": level, "pt": pt, "geo": geo,
                "district": r.get("name1") or r.get("name0") or "", "place": names[0] if names else "",
                "deaths": di_int(r.get("muertos")), "missing": di_int(r.get("desaparece")), "injured": di_int(r.get("heridos")),
                "affected": di_int(r.get("afectados")) + di_int(r.get("damnificados")),
                "evacuated": di_int(r.get("evacuados")), "housesDestroyed": di_int(r.get("vivdest")), "housesDamaged": di_int(r.get("vivafec")),
                "lossUsd": di_int(r.get("valorus")), "glide": r.get("glide") or None,
            })

        # group cards into events: same country, gaps <= DI_GAP_DAYS, span <= DI_MAX_SPAN.
        # Cards without a day go into one group per month.
        dated = sorted((c for c in cards if c["day"] and c["month"]), key=lambda c: c["date"])
        groups: list[list] = []
        for c in dated:
            g = groups[-1] if groups else None
            if g and (c["date"] - g[-1]["date"]).days <= DI_GAP_DAYS and (c["date"] - g[0]["date"]).days <= DI_MAX_SPAN:
                g.append(c)
            else:
                groups.append([c])
        by_month = collections.defaultdict(list)
        for c in cards:
            if not (c["day"] and c["month"]):
                by_month[(c["year"], c["month"])].append(c)
        groups += list(by_month.values())

        order = ["point", "adm2", "adm1", "country"]
        for g in groups:
            first = g[0]
            units = {c["code"] for c in g}
            pts = [c["pt"] for c in g]
            lon, lat = vmean(pts) if len(set(pts)) > 1 else pts[0]
            if len(units) == 1:
                geo = min((c["geo"] for c in g), key=order.index)
            elif all(c["geo"] in ("point", "adm2") for c in g):
                geo = "adm2"
            elif all(c["geo"] != "country" for c in g):
                geo = "adm1"
            else:
                geo = "country"
            districts = [d for d, _ in collections.Counter(c["district"] for c in g if c["district"]).most_common(4)]
            dated_g = bool(first["day"] and first["month"])
            if dated_g:
                end = max(c["date"] for c in g).isoformat()
            elif first["month"]:  # records without a day cover their whole month
                end = dt.date(first["year"], first["month"], calendar.monthrange(first["year"], first["month"])[1]).isoformat()
            else:  # nor a month: the whole year
                end = dt.date(first["year"], 12, 31).isoformat()
            ev = {
                "id": f"{iso}-{first['date'].isoformat()}-{first['serial']}",
                "iso": iso, "country": country_name(iso), "year": first["year"],
                "month": first["month"] or None, "day": first["day"] if dated_g else None, "end": end,
                "types": sorted({c["event"] for c in g}), "districts": districts, "records": len(g), "units": len(units),
                "lat": lat, "lon": lon, "geo": geo,
                **{k: sum(c[k] for c in g) for k in ("deaths", "missing", "injured", "affected", "evacuated", "housesDestroyed", "housesDamaged", "lossUsd")},
                "glide": next((c["glide"] for c in g if c["glide"]), None),
            }
            events.append({k: v for k, v in ev.items() if v not in (None, 0, [])} | {"deaths": ev["deaths"]})

        # flood records per admin unit (DesInventar's own geography), by decade
        per_unit: dict[str, list] = collections.defaultdict(list)
        for c in cards:
            per_unit[c["code"]].append(c)
        for code, cs in per_unit.items():
            reg = regions.get(code)
            years = [c["year"] for c in cs]
            dc = collections.Counter(decade(y) for y in years)
            unit_rows.append({
                "iso": iso, "code": code, "level": cs[0]["level"] if cs[0]["level"] is not None else "",
                "name": (reg[2] if reg else "") or cs[0]["place"], "district": cs[0]["district"],
                "records": len(cs), "deaths": sum(c["deaths"] for c in cs), "affected": sum(c["affected"] for c in cs),
                "housesDestroyed": sum(c["housesDestroyed"] for c in cs), "first": min(years), "last": max(years),
                **{d: dc.get(d, 0) for d in DECADES},
                "lon": reg[0] if reg else "", "lat": reg[1] if reg else "",
            })
        n_ev = sum(1 for e in events if e["iso"] == iso)
        stats[iso] = {"file": z.name, "floodRecords": len(cards), "events": n_ev, "unitsWithCentre": len(regions),
                      "centresRejected": rejected_pts, "located": dict(collections.Counter(c["geo"] for c in cards)),
                      "years": [min((c["year"] for c in cards), default=None), max((c["year"] for c in cards), default=None)],
                      "eventsWithDeathsOver3000": [e["id"] for e in events if e["iso"] == iso and e["deaths"] >= 3000]}
        print(f"  DesInventar {iso}: {len(cards)} flood records -> {n_ev} events ({rejected_pts} unit centres outside the country ignored)")
    events.sort(key=lambda e: (e["year"], e.get("month") or 0, e.get("day") or 0, e["id"]))
    return events, unit_rows, stats


# ---------------------------------------------------------------- build
def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    export, freq, africa = newest("public_emdat_custom_request_*.xlsx"), newest("EMDAT_Global_Hazard_Frequency*.xlsx"), newest("AFRIC*Flood_Hazard*.zip")
    dfo_path = newest("dfo/Global_Flood_Records.gpkg", False)
    ne_path = newest("naturalearth/ne_50m_admin_0_countries.zip", False)
    places_path = newest("geonames/cities*.zip", False)
    gfd_path = newest("gfd/gfd_footprints.geojson", False)
    print("inputs:", export.name, freq.name, africa.name, sep="\n  ")

    print("reading Natural Earth and GADM…")
    ne_feats, ne_tree, iso2_to_3 = load_natural_earth(ne_path)
    ne_label = {f["iso"]: f["label"] for f in ne_feats}  # fallback country point (e.g. Oceania, missing from the workbook)
    ne_name = {f["iso"]: f["name"] for f in ne_feats}
    gadm_pts, gadm_files, gadm_bytes = load_gadm(RAW / "gadm")
    print(f"  {len(ne_feats)} countries, {len(gadm_pts)} GADM units from {gadm_files} files")

    # ------------------------------------------------------------ country centroids
    countries: dict[str, dict] = {}
    for r in sheet_rows(freq, "Country_Frequency"):
        countries[r["ISO"]] = {
            "name": r["Country"], "region": r["Region"], "subregion": r["Subregion"],
            "lat": num(r["Latitude"]), "lon": num(r["Longitude"]), "centroidSource": r["Coordinate source"],
        }

    def country_point(iso: str):
        c = countries.get(iso)
        if not c or c.get("lat") is None:  # historical states have no centroid of their own
            c = countries.get(SUCCESSOR.get(iso, ""))
        if c and c.get("lat") is not None:
            return (c["lon"], c["lat"])
        return ne_label.get(iso) or ne_label.get(SUCCESSOR.get(iso, ""))

    # ------------------------------------------------------------ Africa GAUL admin units
    print("reading Africa shapefile…")
    sf = shapefile.Reader(str(africa))
    fields = [f[0] for f in sf.fields[1:]]
    adm2: dict[int, dict] = {}
    adm1_geoms: dict[int, list] = collections.defaultdict(list)
    adm1_meta: dict[int, dict] = {}
    region_votes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for sr in sf.iterShapeRecords():
        rec = dict(zip(fields, sr.record))
        g = shape(sr.shape.__geo_interface__)
        if not g.is_valid:
            g = g.buffer(0)
        code = int(rec["ADM2_CODE"])
        region = (rec.get("Region") or "").strip("\x00 ").strip()
        if region:
            region_votes[rec["ADM0_NAME"]][region] += 1
        lon, lat = inside_point(g)
        adm2[code] = {"rec": rec, "geom": g, "lon": lon, "lat": lat, "region": region}
        a1 = int(rec["ADM1_CODE"])
        adm1_geoms[a1].append(g.simplify(0.005))
        adm1_meta[a1] = {"name": rec["ADM1_NAME"], "country": rec["ADM0_NAME"]}
    adm1_pt = {c: inside_point(unary_union(gs)) for c, gs in adm1_geoms.items()}
    adm2_pt = {c: (v["lon"], v["lat"]) for c, v in adm2.items()}
    print(f"  {len(adm2)} admin-2 units, {len(adm1_pt)} admin-1 units")

    # ------------------------------------------------------------ EM-DAT records
    print("reading EM-DAT export…")
    floods: list[dict] = []
    hazard_counts: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    geo_stats = collections.Counter()
    unplaced: list[str] = []
    unit_events: dict[tuple, dict] = {}  # (source, level, code) -> info + events

    def link(source: str, level: str, code, name, iso: str, country: str, dis: str, year: int, parent=None):
        key = (source, level, str(code))
        u = unit_events.setdefault(key, {"iso": iso, "country": country, "name": name, "parent": parent, "events": {}})
        if name and not u["name"]:
            u["name"] = name
        u["events"][dis] = year

    total = 0
    for r in sheet_rows(export):
        total += 1
        iso = r["ISO"]
        hazard_counts[iso][r["Disaster Type"]] += 1
        if r["Disaster Type"] != "Flood":
            continue
        dis, year = r["DisNo."], int(r["Start Year"])
        gaul = json.loads(r["Admin Units"]) if not blank(r["Admin Units"]) else []
        gadm = json.loads(r["GADM Admin Units"]) if not blank(r["GADM Admin Units"]) else []
        g_adm2 = [u["adm2_code"] for u in gaul if "adm2_code" in u]
        g_adm1 = [u["adm1_code"] for u in gaul if "adm1_code" in u]
        d_adm2 = [u["gid_2"] for u in gadm if "gid_2" in u]
        d_adm1 = [u["gid_1"] for u in gadm if "gid_1" in u]

        # admin-unit frequency links (each event counted once per unit)
        for u in gaul:
            if "adm2_code" in u:
                c = u["adm2_code"]
                parent = int(adm2[c]["rec"]["ADM1_CODE"]) if c in adm2 else None
                link("GAUL", "adm2", c, u.get("adm2_name"), iso, r["Country"], dis, year, parent)
                if parent is not None:
                    link("GAUL", "adm1", parent, adm1_meta[parent]["name"], iso, r["Country"], dis, year)
            elif "adm1_code" in u:
                link("GAUL", "adm1", u["adm1_code"], u.get("adm1_name"), iso, r["Country"], dis, year)
        for u in gadm:
            if "gid_2" in u:
                gid = u["gid_2"]  # "FRA.13.2_1" -> parent "FRA.13_1" (some codes lack the _version suffix)
                base, _, ver = gid.rpartition("_") if "_" in gid else (gid, "", "")
                parent = base.rsplit(".", 1)[0] + (f"_{ver}" if ver else "")
                link("GADM", "adm2", gid, u.get("name_2"), iso, r["Country"], dis, year, parent)
                link("GADM", "adm1", parent, None, iso, r["Country"], dis, year)
            elif "gid_1" in u:
                link("GADM", "adm1", u["gid_1"], u.get("name_1"), iso, r["Country"], dis, year)

        # map position
        lat, lon = num(r["Latitude"]), num(r["Longitude"])
        geo = None
        if lat is not None and lon is not None and abs(lat) <= 90 and abs(lon) <= 180 and (lat, lon) != (0, 0):
            geo = "point"
        else:
            # admin-2 (districts) first, GADM then GAUL; then admin-1 (provinces)
            pts2 = [gadm_pts[c][:2] for c in d_adm2 if c in gadm_pts] or [adm2_pt[c] for c in g_adm2 if c in adm2_pt]
            pts1 = [gadm_pts[c][:2] for c in d_adm1 if c in gadm_pts] or [adm1_pt[c] for c in g_adm1 if c in adm1_pt]
            if pts2:
                (lon, lat), geo = vmean(pts2), "adm2"
            elif pts1:
                (lon, lat), geo = vmean(pts1), "adm1"
            else:
                cp = country_point(iso)
                if cp:
                    (lon, lat), geo = cp, "country"
        if geo is None:
            unplaced.append(f"{dis} {r['Country']}")
            continue
        geo_stats[geo] += 1

        ext: dict[str, list[str]] = collections.defaultdict(list)
        for part in str(r["External IDs"] or "").split("|"):
            if ":" in part:
                k, v = part.split(":", 1)
                ext[k.strip()].append(v.strip())

        rec = {
            "id": dis, "year": year, "month": num(r["Start Month"]), "day": num(r["Start Day"]),
            "endYear": num(r["End Year"]), "endMonth": num(r["End Month"]), "endDay": num(r["End Day"]),
            "subtype": r["Disaster Subtype"], "iso": iso, "country": r["Country"],
            "subregion": r["Subregion"], "region": r["Region"],
            "name": r["Event Name"] or None, "location": (r["Location"] or None),
            "origin": r["Origin"] or None, "associated": r["Associated Types"] or None, "river": r["River Basin"] or None,
            "lat": lat, "lon": lon, "geo": geo, "units": len(g_adm2) or len(g_adm1) or len(d_adm2) or len(d_adm1) or None,
            "deaths": num(r["Total Deaths"]), "injured": num(r["No. Injured"]), "affected": num(r["Total Affected"]),
            "homeless": num(r["No. Homeless"]),
            "damageK": num(r["Total Damage ('000 US$)"]), "damageAdjK": num(r["Total Damage, Adjusted ('000 US$)"]),
            "insuredAdjK": num(r["Insured Damage, Adjusted ('000 US$)"]), "aidK": num(r["AID Contribution ('000 US$)"]),
            "areaKm2": num(r["Magnitude"]),
            "ofda": yes(r["OFDA/BHA Response"]) or None, "appeal": yes(r["Appeal"]) or None, "declaration": yes(r["Declaration"]) or None,
            "historic": yes(r["Historic"]) or None,
            "ext": dict(ext) or None,
            "gaul": {k: v for k, v in (("adm1", g_adm1), ("adm2", g_adm2)) if v} or None,
            "gadm": {k: v for k, v in (("adm1", d_adm1), ("adm2", d_adm2)) if v} or None,
            "updated": str(r["Last Update"])[:10] if r["Last Update"] else None,
        }
        floods.append({k: v for k, v in rec.items() if v is not None})

    floods.sort(key=lambda f: (f["year"], f.get("month") or 0, f.get("day") or 0, f["id"]))
    print(f"  {total} records, {len(floods)} floods placed ({dict(geo_stats)}), {len(unplaced)} unplaced")

    # ------------------------------------------------------------ country stats
    stats = {}
    for iso, hc in sorted(hazard_counts.items()):
        fl = [f for f in floods if f["iso"] == iso]
        by_year: dict[int, list] = {}
        for f in fl:
            y = by_year.setdefault(f["year"], [0, 0, 0, 0])
            y[0] += 1
            y[1] += f.get("deaths", 0)
            y[2] += f.get("affected", 0)
            y[3] += f.get("damageAdjK", 0)
        c = countries.get(iso) or countries.get(SUCCESSOR.get(iso, "")) or {}
        lab = ne_label.get(iso)
        stats[iso] = {
            "name": c.get("name") if iso in countries else (fl[0]["country"] if fl else iso),
            "region": c.get("region") or (fl[0]["region"] if fl else None), "subregion": c.get("subregion") or (fl[0]["subregion"] if fl else None),
            "lat": c.get("lat") if c.get("lat") is not None else (lab[1] if lab else None),
            "lon": c.get("lon") if c.get("lon") is not None else (lab[0] if lab else None),
            "hazards": dict(hc.most_common()),
            "floods": {
                "events": len(fl),
                "deaths": sum(f.get("deaths", 0) for f in fl), "affected": sum(f.get("affected", 0) for f in fl),
                "damageAdjK": sum(f.get("damageAdjK", 0) for f in fl),
                "first": min((f["year"] for f in fl), default=None), "last": max((f["year"] for f in fl), default=None),
                "located": dict(collections.Counter(f["geo"] for f in fl)),
                "byYear": {str(k): v for k, v in sorted(by_year.items())},
            },
        }

    # ------------------------------------------------------------ admin frequency
    admin_rows = []
    for (source, level, code), u in sorted(unit_events.items()):
        years = list(u["events"].values())
        dc = collections.Counter(decade(y) for y in years)
        pt = None
        if source == "GAUL":
            ci = int(code)
            pt = adm2_pt.get(ci) if level == "adm2" else adm1_pt.get(ci)
        elif code in gadm_pts:
            pt = gadm_pts[code][:2]
            u["name"] = u["name"] or gadm_pts[code][2]
        admin_rows.append({
            "source": source, "level": level, "code": code, "name": u["name"] or "", "parent": u["parent"] or "",
            "iso": u["iso"], "country": u["country"], "floods": len(years), "first": min(years), "last": max(years),
            **{d: dc.get(d, 0) for d in DECADES},
            "lon": pt[0] if pt else "", "lat": pt[1] if pt else "",
        })

    # ------------------------------------------------------------ Africa districts
    gaul2 = {int(k[2]): u for k, u in unit_events.items() if k[0] == "GAUL" and k[1] == "adm2"}
    features, agree = [], 0
    for code, a in adm2.items():
        rec, u = a["rec"], gaul2.get(code)
        years = list(u["events"].values()) if u else []
        dc = collections.Counter(decade(y) for y in years)
        orig_em = int(rec["EMSUM"] or 0)
        recomputed_9020 = sum(1 for y in years if 1990 <= y < 2020)
        agree += recomputed_9020 == orig_em
        country = rec["ADM0_NAME"]
        region = a["region"] or (region_votes[country].most_common(1)[0][0] if region_votes[country] else None)
        geom = a["geom"].simplify(SIMPLIFY_DEG, preserve_topology=True)
        if geom.is_empty:
            geom = a["geom"].envelope
        features.append({
            "type": "Feature",
            "properties": {
                "adm2_code": code, "adm2": rec["ADM2_NAME"], "adm1_code": int(rec["ADM1_CODE"]), "adm1": rec["ADM1_NAME"],
                "adm0_code": int(rec["ADM0_CODE"]), "country": country, "region": region,
                "lon": a["lon"], "lat": a["lat"],
                # recomputed from the EM-DAT export (replaces the corrupted EM2000s/EM2010s columns)
                "floods": len(years), **{f"floods_{d}": dc.get(d, 0) for d in DECADES},
                "first": min(years) if years else None, "last": max(years) if years else None,
                # kept from the 2021 layer
                "orig_emdat_1990_2020": orig_em,
                "orig_fl_2000s": int(rec["FL20002010"] or 0), "orig_fl_2010s": int(rec["FL20102020"] or 0),
                "orig_fl_total": int(rec["FLSUM"] or 0),
            },
            "geometry": round_geom(mapping(geom)),
        })

    # ------------------------------------------------------------ DFO, places, countries, DesInventar
    emdat_links: dict[str, list[str]] = collections.defaultdict(list)
    for f in floods:
        for rid in (f.get("ext") or {}).get("DFO", []):
            emdat_links[rid.strip()].append(f["id"])
    name_to_iso = {v["name"].lower(): k for k, v in countries.items() if v.get("name")}
    name_to_iso.update({f["name"].lower(): f["iso"] for f in ne_feats})
    print("reading DFO, places and DesInventar…")
    dfo, dfo_ext = load_dfo(dfo_path, ne_feats, ne_tree, emdat_links, name_to_iso)
    places = load_places(places_path, iso2_to_3)
    di_events, di_units, di_stats = load_desinventar(RAW / "desinventar", ne_feats, ne_tree, country_point,
                                                     lambda iso: (countries.get(iso) or {}).get("name") or ne_name.get(iso, iso))
    gfd, gfd_ext = load_gfd(gfd_path, ne_feats, ne_tree)
    dfo_ids = {d["id"] for d in dfo}
    gfm, gfm_ext = load_gfm(RAW / "gfm", {d["id"]: d for d in dfo})
    gfm_files = sorted((RAW / "gfm").glob("*.json")) if (RAW / "gfm").is_dir() else []
    print(f"  {len(dfo)} DFO floods ({sum(1 for d in dfo if d.get('emdat'))} linked to EM-DAT), {len(places)} places, {len(di_events)} DesInventar events")
    print(f"  {len(gfd)} GFD floods, {len(gfd_ext)} with footprints, {sum(1 for e in gfd if e['id'] in dfo_ids)} matching a DFO record")
    print(f"  {len(gfm)} GFM extents from {len(gfm_files)} DFO floods fetched")
    country_feats = [{"type": "Feature", "properties": {"iso": c["iso"], "name": c["name"]},
                      "geometry": round_geom(mapping(c["geom"].simplify(0.05, preserve_topology=True)), 3)} for c in ne_feats]
    referenced = {g for f in floods for lv in (f.get("gadm") or {}).values() for g in lv}

    # ------------------------------------------------------------ write
    def write_json(name: str, obj, records: int):
        p = OUT / name
        p.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return {"file": f"data/derived/{name}", "bytes": p.stat().st_size, "records": records}

    def write_csv(name: str, rows: list[dict]):
        p = OUT / name
        with p.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)
        return {"file": f"data/derived/{name}", "bytes": p.stat().st_size, "records": len(rows)}

    outputs = [
        write_json("emdat_floods.json", floods, len(floods)),
        write_json("country_stats.json", stats, len(stats)),
        write_json("africa_adm2.geojson", {"type": "FeatureCollection", "features": features}, len(features)),
    ]
    if gadm_pts:
        outputs.append(write_json("admin_units.json", {k: list(v) for k, v in gadm_pts.items()}, len(gadm_pts)))
    if dfo:
        outputs.append(write_json("dfo_floods.json", dfo, len(dfo)))
        outputs.append(write_json("dfo_extents.geojson", {"type": "FeatureCollection", "features": dfo_ext}, len(dfo_ext)))
    if country_feats:
        outputs.append(write_json("countries.geojson", {"type": "FeatureCollection", "features": country_feats}, len(country_feats)))
    if places:
        outputs.append(write_json("places.json", places, len(places)))
    if di_events:
        outputs.append(write_json("desinventar_floods.json", di_events, len(di_events)))
        outputs.append(write_csv("desinventar_admin_frequency.csv", di_units))
    if gfd:
        outputs.append(write_json("gfd_events.json", gfd, len(gfd)))
        fp_dir = OUT / "gfd_footprints"
        fp_dir.mkdir(exist_ok=True)
        for old in fp_dir.glob("*.json"):
            old.unlink()
        for feat in gfd_ext:
            (fp_dir / f"{feat['properties']['id']}.json").write_text(json.dumps(feat, separators=(",", ":")), encoding="utf-8")
        (OUT / "gfd_extents.geojson").unlink(missing_ok=True)  # replaced by the per-flood files
        outputs.append({"file": "data/derived/gfd_footprints/", "bytes": sum(x.stat().st_size for x in fp_dir.glob("*.json")),
                        "records": len(gfd_ext)})
    if gfm:
        outputs.append(write_json("gfm_events.json", gfm, len(gfm)))
        fp_dir = OUT / "gfm_footprints"
        fp_dir.mkdir(exist_ok=True)
        for old in fp_dir.glob("*.json"):
            old.unlink()
        for feat in gfm_ext:
            (fp_dir / f"{feat['properties']['id']}.json").write_text(json.dumps(feat, separators=(",", ":")), encoding="utf-8")
        outputs.append({"file": "data/derived/gfm_footprints/", "bytes": sum(x.stat().st_size for x in fp_dir.glob("*.json")),
                        "records": len(gfm_ext)})
    outputs.append(write_csv("admin_flood_frequency.csv", admin_rows))

    di_zips = sorted((RAW / "desinventar").glob("DI_export_*.zip"))
    manifest = {
        "builtAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "script": "scripts/build_derived.py",
        "inputs": [{"file": str(x.relative_to(ROOT)).replace("\\", "/"), "bytes": x.stat().st_size, "sha256": sha256(x)}
                   for x in (export, freq, africa, dfo_path, ne_path, places_path, gfd_path, *di_zips) if x]
                  + ([{"file": "data/raw/gadm/", "files": gadm_files, "bytes": gadm_bytes}] if gadm_files else [])
                  + ([{"file": "data/raw/gfm/", "files": len(gfm_files), "bytes": sum(x.stat().st_size for x in gfm_files)}] if gfm_files else []),
        "outputs": outputs,
        "stats": {
            "emdatRecords": total, "floods": len(floods), "located": dict(geo_stats), "unplaced": unplaced,
            "regions": dict(collections.Counter(f["region"] for f in floods)),
            "africaDistricts": len(features),
            "africaDistrictsMatchingOriginalEmdatCount": agree,
            "gadmUnitsReferenced": len(referenced), "gadmUnitsFound": sum(1 for g in referenced if g in gadm_pts),
            "dfoFloods": len(dfo), "dfoLinkedToEmdat": sum(1 for d in dfo if d.get("emdat")),
            "dfoWithoutCountry": sum(1 for d in dfo if not d.get("iso")),
            "desinventar": di_stats,
            "gfdFloods": len(gfd), "gfdWithFootprint": len(gfd_ext), "gfdMatchingDfo": sum(1 for e in gfd if e["id"] in dfo_ids),
            "gfmFetched": len(gfm_files), "gfmWithExtent": len(gfm),
            "gfmStatus": dict(collections.Counter(json.loads(x.read_text(encoding="utf-8"))["properties"].get("status") for x in gfm_files)),
        },
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    for o in outputs:
        print(f"  {o['file']:46} {o['bytes'] / 1e6:6.2f} MB  {o['records']:>6} records")
    print(f"  Africa districts whose recomputed 1990-2019 count matches the old EMSUM: {agree}/{len(features)}")


if __name__ == "__main__":
    main()
