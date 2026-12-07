"""River basins for the world map: HydroBASINS level 4, simplified (data/derived/basins.json).

    python scripts/build_basins.py

Input:  data/raw/hydrobasins/hybas_<region>_lev04_v1c.zip   (data.hydrosheds.org, HydroBASINS standard, 9 regions)
        data/raw/naturalearth/ne_50m_admin_0_countries.zip  (to name each basin by the countries it covers)
        data/raw/naturalearth/ne_50m_rivers_lake_centerlines.zip  (major rivers, public domain)
        data/raw/naturalearth/ne_50m_coastline.zip               (coastline, public domain)
Output: data/derived/basins.json   {"type": "FeatureCollection", "features": [...], "coast": [...], "borders": [...],
                                    "rivers": [...]}, one feature per basin:
          id        HYBAS_ID
          main      MAIN_BAS (the river system it drains into)
          km2       SUB_AREA
          countries up to three country names, largest share first
        coast / borders / rivers are lists of lines ([[lon, lat], ...]): Natural Earth's coastline,
        the edges between basins (each drawn once), and Natural Earth's major rivers.
        The basins are simplified together as a coverage (~4 km), so neighbours keep sharing their
        edges with no gaps, then rounded to 0.01 degrees: enough for a world map.

HydroBASINS (Lehner & Grill 2013, Hydrological Processes 27(15)) is free for non-commercial and commercial use
with attribution: "HydroBASINS, WWF / HydroSHEDS (www.hydrosheds.org)".
"""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import shapefile  # pyshp
import shapely
from shapely.geometry import LineString, MultiLineString, Polygon, shape
from shapely.ops import linemerge
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "derived" / "basins.json"
REGIONS = ["af", "ar", "as", "au", "eu", "gr", "na", "sa", "si"]
SIMPLIFY = 0.06  # coverage simplification tolerance, degrees (~6 km)
MIN_PART = 0.01  # drop islands smaller than this (degrees², ~100 km²) unless they are the whole basin
RIVER_RANK = 6  # Natural Earth scalerank: smaller = more important


def reader(zpath: Path) -> shapefile.Reader:
    z = zipfile.ZipFile(zpath)
    stem = zpath.stem
    return shapefile.Reader(shp=io.BytesIO(z.read(f"{stem}.shp")), shx=io.BytesIO(z.read(f"{stem}.shx")),
                            dbf=io.BytesIO(z.read(f"{stem}.dbf")))


def rounded(g):
    def ring(cs):
        out = []
        for x, y in cs:
            p = (round(x, 2), round(y, 2))
            if not out or out[-1] != p:
                out.append(p)
        return out if len(out) >= 4 else None

    polys = [g] if isinstance(g, Polygon) else list(g.geoms)
    if len(polys) > 1:
        big = [p for p in polys if p.area >= MIN_PART]
        polys = big or [max(polys, key=lambda p: p.area)]
    res = []
    for p in polys:
        ext = ring(p.exterior.coords)
        if not ext:
            continue
        holes = [h for h in (ring(i.coords) for i in p.interiors) if h]
        res.append([ext, *holes])
    if not res:
        return None
    return {"type": "Polygon", "coordinates": res[0]} if len(res) == 1 else {"type": "MultiPolygon", "coordinates": res}


def lines_of(g) -> list[list[tuple[float, float]]]:
    parts = [g] if isinstance(g, LineString) else list(getattr(g, "geoms", []))
    return [[(round(x, 2), round(y, 2)) for x, y in ln.coords] for ln in parts if len(ln.coords) >= 2]


def main() -> None:
    ne = shapefile.Reader(str(RAW / "naturalearth" / "ne_50m_admin_0_countries.zip"))
    nf = [f[0] for f in ne.fields[1:]]
    countries = []
    for sr in ne.iterShapeRecords():
        g = shape(sr.shape.__geo_interface__)
        countries.append((dict(zip(nf, sr.record))["NAME"], g if g.is_valid else g.buffer(0)))
    tree = STRtree([g for _, g in countries])

    recs, geoms, raw_pts = [], [], 0
    for r in REGIONS:
        zp = RAW / "hydrobasins" / f"hybas_{r}_lev04_v1c.zip"
        if not zp.exists():
            raise SystemExit(f"missing {zp}: download it from data.hydrosheds.org (HydroBASINS standard, level 4)")
        sf = reader(zp)
        names = [f[0] for f in sf.fields[1:]]
        for sr in sf.iterShapeRecords():
            g = shape(sr.shape.__geo_interface__)
            recs.append(dict(zip(names, sr.record)))
            geoms.append(g if g.is_valid else g.buffer(0))
            raw_pts += len(sr.shape.points)
        print(f"  {r}: {len(recs)} basins so far")

    print("simplifying as one coverage…")
    simple = shapely.coverage_simplify(geoms, SIMPLIFY)

    feats, seg_count, kept_pts = [], {}, 0
    for rec, g, s_ in zip(recs, geoms, simple):
        if s_ is None or s_.is_empty:
            s_ = g
        share = []
        for i in tree.query(g):
            name, cg = countries[int(i)]
            a = cg.intersection(g).area
            if a > 0:
                share.append((a, name))
        share.sort(reverse=True)
        tot = sum(a for a, _ in share) or 1
        geo = rounded(s_)
        if not geo:
            continue
        polys = [geo["coordinates"]] if geo["type"] == "Polygon" else geo["coordinates"]
        for poly in polys:
            for ring in poly:
                kept_pts += len(ring)
                for a, b in zip(ring, ring[1:]):
                    k = (a, b) if a < b else (b, a)
                    seg_count[k] = seg_count.get(k, 0) + 1
        feats.append({"type": "Feature", "geometry": geo, "properties": {
            "id": int(rec["HYBAS_ID"]), "main": int(rec["MAIN_BAS"]), "km2": round(float(rec["SUB_AREA"])),
            "countries": [n for a, n in share[:3] if a / tot >= 0.05] or [n for _, n in share[:1]],
        }})

    # an edge used by two basins is a border between them; used once, it is coast
    inner = linemerge(MultiLineString([k for k, n in seg_count.items() if n >= 2]))
    # the coast is only drawn, never filled: Natural Earth's cartographic line is smoother than the
    # basins' own edge; islets that would read as specks at world scale are left out
    cz = shapefile.Reader(str(RAW / "naturalearth" / "ne_50m_coastline.zip"))
    coast_lines = []
    for shp in cz.iterShapes():
        if not shp.points:
            continue
        ln = shape(shp.__geo_interface__)
        for part in getattr(ln, "geoms", [ln]):
            if part.length >= 1.0:
                coast_lines.append(part.simplify(0.02))
    coast = MultiLineString(coast_lines)

    rv = shapefile.Reader(str(RAW / "naturalearth" / "ne_50m_rivers_lake_centerlines.zip"))
    rf = [f[0] for f in rv.fields[1:]]
    rivers = []
    for sr in rv.iterShapeRecords():
        rec = dict(zip(rf, sr.record))
        if (rec.get("scalerank") or 99) > RIVER_RANK or rec.get("featurecla", "").startswith("Lake") or not sr.shape.points:
            continue
        rivers += lines_of(shape(sr.shape.__geo_interface__).simplify(0.02))

    sizes = {k: len(json.dumps(v, separators=(",", ":"))) for k, v in
             (("features", feats), ("coast", lines_of(coast)), ("borders", lines_of(inner)), ("rivers", rivers))}
    print("  bytes:", sizes)
    out = {"type": "FeatureCollection", "features": feats,
           "coast": lines_of(coast), "borders": lines_of(inner), "rivers": rivers}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"{len(feats)} basins, {raw_pts:,} -> {kept_pts:,} points; {len(out['coast'])} coast, "
          f"{len(out['borders'])} border, {len(rivers)} river lines; {OUT.stat().st_size / 1e6:.2f} MB -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
