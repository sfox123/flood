"""
Fetch a GloFAS v4 historical discharge series for one flood event and save it
as data/hydrographs/<event_id>.json for the 3D replay.

Requires an EWDS account and ~/.cdsapirc (url: https://ewds.climate.copernicus.eu/api, key: <your key>)
    pip install cdsapi xarray cfgrib numpy
    python scripts/fetch_glofas.py --id lm-2017-lka-8 --lat 6.68 --lon 80.40 --start 2017-05-20 --days 14

The water level shown in the replay is a simple rating-curve transform of
discharge (level ~ a * Q^b, normalised to the event's peak rise). Replace it
with a real rating curve or a hydraulic model output when you have one.
"""
import argparse, json, datetime as dt, pathlib
import cdsapi, xarray as xr, numpy as np

ap = argparse.ArgumentParser()
ap.add_argument("--id", required=True); ap.add_argument("--lat", type=float, required=True); ap.add_argument("--lon", type=float, required=True)
ap.add_argument("--start", required=True); ap.add_argument("--days", type=int, default=14); ap.add_argument("--peak-rise", type=float, default=8.0)
a = ap.parse_args()

start = dt.date.fromisoformat(a.start) - dt.timedelta(days=2)
dates = [start + dt.timedelta(days=i) for i in range(a.days + 4)]
pad = 0.1
target = pathlib.Path("data/hydrographs/_tmp.grib")
cdsapi.Client().retrieve("cems-glofas-historical", {
    "system_version": "version_4_0", "hydrological_model": "lisflood", "product_type": "consolidated",
    "variable": "river_discharge_in_the_last_24_hours",
    "hyear": sorted({str(d.year) for d in dates}), "hmonth": sorted({f"{d.month:02d}" for d in dates}), "hday": sorted({f"{d.day:02d}" for d in dates}),
    "area": [a.lat + pad, a.lon - pad, a.lat - pad, a.lon + pad], "data_format": "grib2",
}, str(target))

ds = xr.open_dataset(target, engine="cfgrib")
q = ds["dis24"].max(dim=["latitude", "longitude"]).values  # the highest-flow cell = main channel
q = np.asarray(q, dtype=float)
level = a.peak_rise * ((q - q.min()) / max(q.max() - q.min(), 1e-6)) ** 0.6
out = {"source": "glofas", "station": f"GloFAS v4 cell near {a.lat},{a.lon}", "days": list(range(len(q))),
       "discharge": [round(float(v), 1) for v in q], "level": [round(float(v), 2) for v in level]}
pathlib.Path(f"data/hydrographs/{a.id}.json").write_text(json.dumps(out))
target.unlink(missing_ok=True)
print("wrote", f"data/hydrographs/{a.id}.json")
