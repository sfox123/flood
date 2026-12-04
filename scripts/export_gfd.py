"""Export Global Flood Database footprints from Google Earth Engine.

    python scripts/export_gfd.py [--project flood-intelligence-516705] [--workers 8]

Needs a Cloud project registered for Earth Engine and `earthengine authenticate` run once.
For each of the 913 floods in GLOBAL_FLOOD_DB/MODIS_EVENTS/V1 (Tellman et al. 2021, MODIS,
2000-2018) it writes data/raw/gfd/footprints/<dfo_id>.json with:
  - the event's metadata (DFO id, dates, countries, cause, deaths, displaced, severity)
  - flooded area in km² at the native 250 m, excluding permanent water (JRC)
  - a simplified footprint: 1 km cells at least 20% flooded, joined into polygons
    (specks under 2 km² dropped), retried at 2 km / 4 km for very large floods
Finished events are skipped, so the script can be re-run after an interruption.
Then it combines everything into data/raw/gfd/gfd_footprints.geojson.
Licence: CC BY-NC 4.0 (cite Tellman et al. 2021, Nature 596, 80-86).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import ee

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "raw" / "gfd"
PARTS = OUT / "footprints"
COLLECTION = "GLOBAL_FLOOD_DB/MODIS_EVENTS/V1"
SCALES = (1000, 2000, 4000)  # footprint resolution, finest first
MIN_FRACTION = 0.2           # share of a cell that must be flooded
MIN_POLY_M2 = 2e6            # drop specks smaller than 2 km²


def event_table(col: ee.ImageCollection) -> list[dict]:
    def to_feature(img):
        return ee.Feature(None, img.toDictionary()).set({
            "index": img.get("system:index"),
            "time_start": img.get("system:time_start"), "time_end": img.get("system:time_end"),
        })
    return [f["properties"] for f in ee.FeatureCollection(col.map(to_feature)).getInfo()["features"]]


def footprint(col: ee.ImageCollection, index: str, scale: int) -> dict:
    img = ee.Image(col.filter(ee.Filter.eq("system:index", index)).first())
    region = img.geometry()
    water = img.select("flooded").eq(1).And(img.select("jrc_perm_water").neq(1))
    area = water.multiply(ee.Image.pixelArea()).reduceRegion(
        reducer=ee.Reducer.sum(), geometry=region, scale=250, maxPixels=1e11, bestEffort=True).get("flooded")
    frac = (water.unmask(0)
            .reduceResolution(reducer=ee.Reducer.mean(), maxPixels=4096)
            .reproject(crs="EPSG:4326", scale=scale))
    vec = frac.gt(MIN_FRACTION).selfMask().reduceToVectors(
        geometry=region, scale=scale, geometryType="polygon", eightConnected=True,
        maxPixels=1e10, bestEffort=True, labelProperty="v")
    vec = vec.map(lambda f: f.set("a", f.geometry().area(maxError=scale))).filter(ee.Filter.gte("a", MIN_POLY_M2))
    geom = vec.geometry(maxError=scale / 2).simplify(maxError=scale)
    return ee.Dictionary({"area_m2": area, "geometry": geom, "polygons": vec.size()}).getInfo()


def run_one(col, props: dict) -> tuple[str, str]:
    dfo = str(props.get("id"))
    dest = PARTS / f"{dfo}.json"
    if dest.exists():
        return dfo, "skipped"
    last_err = ""
    for scale in SCALES:
        for attempt in range(2):
            try:
                res = footprint(col, props["index"], scale)
                rec = {
                    "type": "Feature",
                    "properties": {
                        "dfo_id": dfo, "index": props["index"],
                        "start": time.strftime("%Y-%m-%d", time.gmtime(props["time_start"] / 1000)),
                        "end": time.strftime("%Y-%m-%d", time.gmtime(props["time_end"] / 1000)),
                        "countries": props.get("countries"), "cc": props.get("cc"),
                        "cause": props.get("dfo_main_cause"), "dead": props.get("dfo_dead"),
                        "displaced": props.get("dfo_displaced"), "severity": props.get("dfo_severity"),
                        "glide": None if props.get("glide_index") in (None, "NA") else props.get("glide_index"),
                        "dfo_x": props.get("dfo_centroid_x"), "dfo_y": props.get("dfo_centroid_y"),
                        "flooded_km2": round((res["area_m2"] or 0) / 1e6, 1),
                        "footprint_scale_m": scale, "polygons": res["polygons"],
                    },
                    "geometry": res["geometry"],
                }
                dest.write_text(json.dumps(rec, separators=(",", ":")), encoding="utf-8")
                return dfo, f"ok @ {scale} m, {res['polygons']} polygons, {rec['properties']['flooded_km2']} km²"
            except Exception as e:  # computation timed out / too large / transient
                last_err = str(e)[:160]
                time.sleep(3 * (attempt + 1))
    return dfo, f"FAILED: {last_err}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default="flood-intelligence-516705")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0, help="only the first N events (testing)")
    args = ap.parse_args()

    ee.Initialize(project=args.project)
    PARTS.mkdir(parents=True, exist_ok=True)
    col = ee.ImageCollection(COLLECTION)
    print("reading event table…", flush=True)
    events = event_table(col)
    if args.limit:
        events = events[: args.limit]
    done = sum(1 for e in events if (PARTS / f"{e['id']}.json").exists())
    print(f"{len(events)} events, {done} already done", flush=True)

    failed = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(run_one, col, e) for e in events]
        for i, fut in enumerate(as_completed(futures), 1):
            dfo, msg = fut.result()
            if msg.startswith("FAILED"):
                failed.append(dfo)
            if msg != "skipped":
                print(f"[{i}/{len(events)}] DFO {dfo}: {msg}", flush=True)

    feats = [json.loads(p.read_text(encoding="utf-8")) for p in sorted(PARTS.glob("*.json"))]
    (OUT / "gfd_footprints.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")), encoding="utf-8")
    print(f"done: {len(feats)} footprints in data/raw/gfd/gfd_footprints.geojson, {len(failed)} failed {failed[:20]}", flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
