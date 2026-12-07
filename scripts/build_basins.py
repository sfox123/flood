"""River basins for the world map: HydroBASINS level 4, simplified (data/derived/basins.json).

    python scripts/build_basins.py

Input:  data/raw/hydrobasins/hybas_<region>_lev04_v1c.zip   (data.hydrosheds.org, HydroBASINS standard, 9 regions)
        data/raw/naturalearth/ne_50m_admin_0_countries.zip  (to name each basin by the countries it covers)
Output: data/derived/basins.json   {"type": "FeatureCollection", "features": [...]}, one feature per basin:
          id        HYBAS_ID
          main      MAIN_BAS (the river system it drains into)
          km2       SUB_AREA
          countries up to three country names, largest share first
        Geometry is simplified to ~5 km and rounded to 0.01 degrees: enough for a world map.

HydroBASINS (Lehner & Grill 2013, Hydrological Processes 27(15)) is free for non-commercial and commercial use
with attribution: "HydroBASINS, WWF / HydroSHEDS (www.hydrosheds.org)".
"""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import shapefile  # pyshp
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "derived" / "basins.json"
REGIONS = ["af", "ar", "as", "au", "eu", "gr", "na", "sa", "si"]
SIMPLIFY = 0.05  # degrees, ~5 km
MIN_KM2 = 0  # keep every basin: small coastal ones still hold floods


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


def main() -> None:
    ne = shapefile.Reader(str(RAW / "naturalearth" / "ne_50m_admin_0_countries.zip"))
    nf = [f[0] for f in ne.fields[1:]]
    countries = []
    for sr in ne.iterShapeRecords():
        g = shape(sr.shape.__geo_interface__)
        countries.append((dict(zip(nf, sr.record))["NAME"], g if g.is_valid else g.buffer(0)))
    tree = STRtree([g for _, g in countries])

    feats, raw_pts, kept_pts = [], 0, 0
    for r in REGIONS:
        zp = RAW / "hydrobasins" / f"hybas_{r}_lev04_v1c.zip"
        if not zp.exists():
            raise SystemExit(f"missing {zp}: download it from data.hydrosheds.org (HydroBASINS standard, level 4)")
        sf = reader(zp)
        names = [f[0] for f in sf.fields[1:]]
        for sr in sf.iterShapeRecords():
            rec = dict(zip(names, sr.record))
            g = shape(sr.shape.__geo_interface__)
            if not g.is_valid:
                g = g.buffer(0)
            if rec["SUB_AREA"] < MIN_KM2:
                continue
            raw_pts += len(sr.shape.points)
            s = g.simplify(SIMPLIFY, preserve_topology=True)
            if s.is_empty:
                s = g
            share = []
            for i in tree.query(g):
                name, cg = countries[int(i)]
                a = cg.intersection(g).area
                if a > 0:
                    share.append((a, name))
            share.sort(reverse=True)
            tot = sum(a for a, _ in share) or 1
            geo = rounded(s)
            if not geo:
                continue
            kept_pts += sum(len(rg) for poly in ([geo["coordinates"]] if geo["type"] == "Polygon" else geo["coordinates"]) for rg in poly)
            feats.append({"type": "Feature", "geometry": geo, "properties": {
                "id": int(rec["HYBAS_ID"]), "main": int(rec["MAIN_BAS"]), "km2": round(float(rec["SUB_AREA"])),
                "countries": [n for a, n in share[:3] if a / tot >= 0.05] or [n for _, n in share[:1]],
            }})
        print(f"  {r}: {len(feats)} basins so far")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")), encoding="utf-8")
    print(f"{len(feats)} basins, {raw_pts:,} -> {kept_pts:,} points, {OUT.stat().st_size / 1e6:.2f} MB -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
