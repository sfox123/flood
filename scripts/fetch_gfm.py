"""Fetch Copernicus Global Flood Monitoring (GFM) flood extents for the DFO floods since 2015.

    python scripts/fetch_gfm.py [--workers 3] [--since 2015] [--ids 4870,4871] [--limit N]

Needs a GFM account (https://portal.gfm.eodc.eu) in .env.local as GFM_API_USER / GFM_API_PASSWORD,
and data/derived/dfo_floods.json + dfo_extents.geojson (python scripts/build_derived.py).

For each DFO flood it:
  1. registers the flood's area (the convex hull of DFO's affected-area polygon, split into pieces
     when it exceeds GFM's 1,000,000 km² limit) as a temporary area of interest;
  2. lists the Sentinel-1 scenes GFM processed there between a day before the flood began and five
     days after it ended (at most 60 days);
  3. downloads each scene's observed-flood layer (GFM ensemble, 20 m; permanent and seasonal
     water already removed) and keeps, per cell of a ~100 m grid, the largest flooded share seen;
  4. writes data/raw/gfm/<dfo_id>.json: cells at least 20% flooded, joined into polygons and clipped
     to the area, plus the flooded area (20 m pixels, every scene), the scene dates and the share of
     the area any scene saw. Floods with no scene or no flood water get a file with no geometry,
     so a re-run skips them; failures write nothing and are retried next time.
  5. deletes the area of interest again.
Then python scripts/build_derived.py writes data/derived/gfm_events.json and gfm_footprints/.
Licence: Copernicus EMS, free and open; credit "Copernicus Emergency Management Service (GFM)".
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import math
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Geod
from rasterio import features
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from shapely.geometry import box, mapping, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "raw" / "gfm"
API = "https://api.gfm.eodc.eu/v2"
FLOOD_LAYER = 1          # GFM layer id of the observed flood extent (ensemble)
MAX_AOI_KM2 = 900_000    # GFM refuses areas over 1,000,000 km²
MIN_RES = 0.0009         # grid cell in degrees (~100 m); coarser for big areas
MAX_CELLS = 3000         # grid cells along the longer side
MIN_FRACTION = 0.2       # share of a cell that must be flooded to be drawn
BEFORE, AFTER, MAX_DAYS = 1, 5, 60
MAX_BYTES = 2_500_000    # simplify harder until the footprint file is below this
SCENE_WORKERS = 3        # parallel scene downloads per flood (the run is network-bound)
GEOD = Geod(ellps="WGS84")


def km2(g) -> float:
    return abs(GEOD.geometry_area_perimeter(g)[0]) / 1e6


# ---------------------------------------------------------------- API
class Gfm:
    """Minimal GFM client. Never prints response bodies: error replies echo the login payload."""

    def __init__(self, user: str, password: str):
        self._cred = {"email": user, "password": password}
        self._lock = threading.Lock()
        self.token = self.uid = None
        self.login()

    def login(self) -> None:
        with self._lock:
            st, r = self._raw("POST", "/auth/login", self._cred)
            if st != 200:
                sys.exit(f"GFM login failed ({st}): {r}")
            self.token, self.uid = r["access_token"], r["client_id"]

    def _raw(self, method: str, path: str, body=None, token=None):
        h = {"Content-Type": "application/json"}
        if token:
            h["Authorization"] = "Bearer " + token
        req = urllib.request.Request(API + path, data=None if body is None else json.dumps(body).encode(), headers=h, method=method)
        try:
            with urllib.request.urlopen(req, timeout=180) as f:
                raw = f.read()
                return f.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            try:
                m = json.loads(e.read()).get("message", {})
                m = m.get("error_definition", {}).get("message") if isinstance(m, dict) else m
            except Exception:
                m = None
            return e.code, str(m or e.reason)[:200]

    def call(self, method: str, path: str, body=None):
        for attempt in range(5):
            try:
                st, r = self._raw(method, path, body, self.token)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                st, r = 0, str(e)
            if st == 401:
                self.login()
                continue
            if st in (0, 429, 500, 502, 503, 504):
                time.sleep(5 * 2 ** attempt)
                continue
            return st, r
        return st, r


def fetch(url: str) -> bytes:
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=600) as f:
                return f.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 4:
                raise
            time.sleep(5 * 2 ** attempt)
    raise RuntimeError("unreachable")


# ---------------------------------------------------------------- geometry
def pieces(area) -> list:
    """The area itself, or grid pieces of it each under MAX_AOI_KM2."""
    if km2(area) <= MAX_AOI_KM2:
        return [area]
    w, s, e, n = area.bounds
    for k in range(2, 8):
        parts = []
        for i in range(k):
            for j in range(k):
                c = area.intersection(box(w + (e - w) * i / k, s + (n - s) * j / k, w + (e - w) * (i + 1) / k, s + (n - s) * (j + 1) / k))
                if not c.is_empty and c.area > 0:
                    parts.append(c.convex_hull if c.geom_type != "Polygon" else c)
        if all(km2(p) <= MAX_AOI_KM2 for p in parts):
            return parts
    raise ValueError("area too large to split")


def footprint_geom(mask: np.ndarray, transform, clip, res: float):
    polys = [shape(g) for g, v in features.shapes(mask.astype(np.uint8), mask=mask, transform=transform, connectivity=8) if v == 1]
    if not polys:
        return None
    g = unary_union(polys).intersection(clip)
    min_area = 2 * res * res
    for tol in (res * 0.75, res * 1.5, res * 3, res * 6):
        s = g.simplify(tol, preserve_topology=True)
        s = unary_union([p for p in getattr(s, "geoms", [s]) if p.geom_type == "Polygon" and p.area >= min_area])
        if s.is_empty:
            return None
        geo = round_geom(mapping(s), 4 if res < 0.002 else 3)
        if len(json.dumps(geo, separators=(",", ":"))) <= MAX_BYTES:
            return geo
    return geo


def round_geom(geo: dict, nd: int) -> dict:
    def r(c):
        return [round(c[0], nd), round(c[1], nd)] if isinstance(c[0], (int, float)) else [r(x) for x in c]
    return {"type": geo["type"], "coordinates": r(geo["coordinates"])}


# ---------------------------------------------------------------- one flood
def process(gfm: Gfm, ev: dict, extent) -> str:
    start = dt.date.fromisoformat(ev["start"])
    end = dt.date.fromisoformat(ev.get("end") or ev["start"])
    t0 = start - dt.timedelta(days=BEFORE)
    t1 = min(max(end, start) + dt.timedelta(days=AFTER), t0 + dt.timedelta(days=MAX_DAYS))
    area = extent.convex_hull.buffer(0)
    props = {"dfo_id": ev["id"], "start": ev["start"], "end": ev.get("end") or ev["start"], "iso": ev.get("iso"),
             "country": ev.get("country"), "window": [t0.isoformat(), t1.isoformat()], "areaKm2": round(km2(area))}

    w, s, e, n = area.bounds
    res = max(MIN_RES, max(e - w, n - s) / MAX_CELLS)
    res = math.ceil(res / 0.0001) * 0.0001
    W, H = max(1, math.ceil((e - w) / res)), max(1, math.ceil((n - s) / res))
    T = from_origin(w, n, res, res)
    frac = np.zeros((H, W), np.float32)
    seen = np.zeros((H, W), bool)
    inside = features.geometry_mask([mapping(area)], (H, W), T, invert=True)

    def add(blob: bytes) -> None:
        """Fold one scene's flood tiles into the grid: largest flooded share per cell."""
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            for name in z.namelist():
                if not name.endswith(".tif"):
                    continue
                with MemoryFile(z.read(name)) as m, m.open() as src:
                    tb = src.bounds
                    if tb.right < w or tb.left > e or tb.top < s or tb.bottom > n:
                        continue
                    tmp = np.full((H, W), np.nan, np.float32)
                    reproject(rasterio.band(src, 1), tmp, src_nodata=255, dst_nodata=np.nan, dst_transform=T,
                              dst_crs="EPSG:4326", resampling=Resampling.average)
                    v = ~np.isnan(tmp)
                    np.maximum(frac, np.where(v, tmp, 0), out=frac)
                    seen[:] |= v

    scenes: dict[str, str] = {}
    missing: list[str] = []
    for k, piece in enumerate(pieces(area)):
        st, r = gfm.call("POST", "/aoi/create", {"aoi_name": f"iwmi-dfo-{ev['id']}-{k}", "description": "IWMI flood replay (temporary)",
                                                  "user_id": gfm.uid, "geoJSON": mapping(piece)})
        if st != 201:
            raise RuntimeError(f"aoi create {st}: {r}")
        aoi = r["aoi_id"]
        try:
            st, r = gfm.call("GET", f"/aoi/{aoi}/products?time=range&from={t0}T00:00:00&to={t1}T23:59:59")
            if st != 200:
                raise RuntimeError(f"products {st}: {r}")
            new = {}
            for p in r.get("products") or []:
                if p["cell_code"] not in scenes:
                    new[p["cell_code"]] = scenes[p["cell_code"]] = p["product_time"][:10]

            def download(sc: str) -> bytes | None:
                # under load GFM sometimes answers 400 or serves a broken zip: retry, then skip the scene
                for attempt in range(4):
                    st, d = gfm.call("GET", f"/download/scene-file/{sc}/{aoi}/{FLOOD_LAYER}")
                    if st == 200:
                        try:
                            blob = fetch(d["download_link"])
                            if zipfile.is_zipfile(io.BytesIO(blob)):
                                return blob
                        except Exception:
                            pass
                    time.sleep(10 * (attempt + 1))
                return None

            with ThreadPoolExecutor(max_workers=SCENE_WORKERS) as dl:
                futs = {dl.submit(download, sc): sc for sc in new}
                for f in as_completed(futs):
                    blob = f.result()
                    if blob is None:
                        missing.append(futs[f])
                    else:
                        add(blob)
        finally:
            gfm.call("DELETE", f"/aoi/delete/id/{aoi}")

    if scenes and len(missing) == len(scenes):
        raise RuntimeError(f"all {len(scenes)} scene downloads failed")
    for sc in missing:
        scenes.pop(sc)
    rows = n - (np.arange(H) + 0.5) * res
    cell_km2 = ((res * 111.32) ** 2 * np.cos(np.radians(rows)))[:, None]
    flooded = float((frac * inside * cell_km2).sum())
    seen_pct = float((seen & inside).sum() / max(1, inside.sum()) * 100)
    props.update({"scenes": len(scenes), "sceneDates": sorted(set(scenes.values())), "resM": round(res * 111_320),
                  "seenPct": round(seen_pct, 1), "floodedKm2": round(flooded, 1),
                  "scenesFailed": len(missing)})
    geo = None
    if scenes:
        geo = footprint_geom((frac >= MIN_FRACTION) & inside, T, area, res)
    props["status"] = "no-scenes" if not scenes else ("ok" if geo else "no-flood")
    (OUT / f"{ev['id']}.json").write_text(json.dumps({"type": "Feature", "properties": props, "geometry": geo}, separators=(",", ":")), encoding="utf-8")
    return f"{props['status']}, {len(scenes)} scenes{f' ({len(missing)} failed)' if missing else ''}, {flooded:,.0f} km² flooded, {seen_pct:.0f}% seen"


# ---------------------------------------------------------------- main
def read_env() -> dict:
    env = {}
    for name in (".env.local", ".env"):
        p = ROOT / name
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    return env


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--since", type=int, default=2015)
    ap.add_argument("--ids", default="", help="comma-separated DFO ids (testing)")
    ap.add_argument("--limit", type=int, default=0, help="only the first N floods (testing)")
    ap.add_argument("--redo", action="store_true", help="fetch again even if a file exists")
    args = ap.parse_args()

    env = read_env()
    if not env.get("GFM_API_USER") or not env.get("GFM_API_PASSWORD"):
        sys.exit("Set GFM_API_USER and GFM_API_PASSWORD in .env.local")
    OUT.mkdir(parents=True, exist_ok=True)
    der = ROOT / "data" / "derived"
    events = {e["id"]: e for e in json.loads((der / "dfo_floods.json").read_text(encoding="utf-8"))}
    extents = {str(f["properties"]["id"]): shape(f["geometry"]) for f in json.loads((der / "dfo_extents.geojson").read_text(encoding="utf-8"))["features"] if f["geometry"]}
    ids = args.ids.split(",") if args.ids else sorted((i for i, e in events.items() if int(e["start"][:4]) >= args.since and i in extents), key=lambda i: events[i]["start"])
    todo = [i for i in ids if args.redo or not (OUT / f"{i}.json").exists()]
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(ids)} DFO floods since {args.since}, {len(ids) - len(todo)} already fetched, {len(todo)} to go", flush=True)

    gfm = Gfm(env["GFM_API_USER"], env["GFM_API_PASSWORD"])
    st, r = gfm.call("GET", f"/aoi/user/{gfm.uid}")  # clear areas left over from an interrupted run
    for a in (r or {}).get("aois", []) if st == 200 else []:
        if str(a.get("aoi_name", "")).startswith("iwmi-"):
            gfm.call("DELETE", f"/aoi/delete/id/{a['aoi_id']}")

    failed = []
    t = time.time()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(process, gfm, events[i], extents[i]): i for i in todo}
        for k, f in enumerate(as_completed(futs), 1):
            i = futs[f]
            try:
                msg = f.result()
            except Exception as e:
                failed.append(i)
                msg = f"FAILED {type(e).__name__}: {str(e)[:160]}"
            el = time.time() - t
            print(f"[{k}/{len(todo)}] DFO {i} {events[i]['start']} {events[i].get('country') or ''}: {msg}  ({el / k * (len(todo) - k) / 60:.0f} min left)", flush=True)
    print(f"done: {len(todo) - len(failed)} fetched, {len(failed)} failed {failed[:30]}", flush=True)


if __name__ == "__main__":
    main()
