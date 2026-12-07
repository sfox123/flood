"""Evidence for each flood: official reports (ReliefWeb), the Wikipedia article, and news (GDELT).

    python scripts/fetch_evidence.py reliefweb     # all ReliefWeb flood disasters and their reports
    python scripts/fetch_evidence.py wiki          # Wikidata floods with an English Wikipedia article
    python scripts/fetch_evidence.py gdelt [--years 2019-2026]   # news per flood, GDELT on BigQuery
    python scripts/fetch_evidence.py build [--ids emdat-2018-0295-IND,dfo-4676]
    python scripts/fetch_evidence.py all

Each fetch step is resumable and keeps its raw downloads in data/raw/evidence/. `build` matches them
to the floods in data/derived/emdat_floods.json and dfo_floods.json and writes
data/derived/evidence/<record>.json (one per EM-DAT or DFO record with any evidence, keyed
"emdat-<DisNo>" / "dfo-<id>") plus data/derived/evidence_index.json.

Only metadata is kept: title, publisher, date, type, language and the link. Article and report text
is never copied; the app links out to it.

Sources
  ReliefWeb (UN OCHA) API v2: needs RELIEFWEB_APPNAME in .env.local (an approved app name, from
    apidoc.reliefweb.int). A flood is matched to a ReliefWeb disaster by GLIDE number, otherwise by
    country and a start date within MATCH_DAYS.
  Wikidata / Wikipedia: floods that are Wikidata items (instance of flood, or a subclass) with an
    English article, matched by country and dates. The article's lead (CC BY-SA) is shown with a link.
  GDELT 2.0 Global Knowledge Graph on Google BigQuery (2015-): articles tagged as about a flood that
    name a place near the flood, during it. Needs a Google Cloud project (the free BigQuery sandbox is
    enough) and `gcloud auth application-default login`; GDELT_BQ_PROJECT in .env.local.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "evidence"
DERIVED = ROOT / "data" / "derived"
OUT = DERIVED / "evidence"
UA = "iwmi-flood-app/0.1 (flood research; scripts/fetch_evidence.py)"
RW_API = "https://api.reliefweb.int/v2"
FLOOD_TYPES = ["Flood", "Flash Flood"]
MATCH_DAYS = 20          # ReliefWeb disaster / Wikipedia article start within this many days of the flood's
WIKI_UNPLACED_DAYS = 3  # a Wikipedia flood without coordinates must start within this many days
WIKI_KM = 500           # a located Wikipedia flood must lie this close to a located record
MAX_REPORTS = 60         # reports kept per flood (the rest are counted)
FORMAT_RANK = {"Situation Report": 0, "Map": 1, "Appeal": 2, "Assessment": 3, "Analysis": 4,
               "News and Press Release": 5, "Infographic": 6, "Evaluation and Lessons Learned": 7}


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


def http_json(url: str, body: dict | None = None, tries: int = 4, headers: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    h = {"user-agent": UA, "accept": "application/json", **(headers or {})}
    if data:
        h["content-type"] = "application/json"
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and i < tries - 1:
                # some services (Wikidata during outages) allow one request a minute: wait it out
                time.sleep(max(65, 10 * (i + 1)) if e.code == 429 else 10 * (i + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if i < tries - 1:
                time.sleep(10 * (i + 1))
                continue
            raise


# ---------------------------------------------------------------- ReliefWeb
def fetch_reliefweb() -> None:
    app = read_env().get("RELIEFWEB_APPNAME")
    if not app:
        sys.exit("Set RELIEFWEB_APPNAME in .env.local (an approved app name from apidoc.reliefweb.int)")
    RAW.mkdir(parents=True, exist_ok=True)
    q = "?appname=" + urllib.parse.quote(app)
    typ = {"field": "type.name", "value": FLOOD_TYPES, "operator": "OR"}

    dis, off = [], 0
    while True:
        r = http_json(f"{RW_API}/disasters{q}", {"filter": typ, "limit": 1000, "offset": off, "sort": ["id:asc"],
                      "fields": {"include": ["name", "glide", "date.event", "primary_country.iso3", "country.iso3",
                                             "type.name", "url_alias", "url"]}})
        dis += [{"id": int(x["id"]), **x["fields"]} for x in r["data"]]
        off += len(r["data"])
        if not r["data"] or off >= r["totalCount"]:
            break
    (RAW / "reliefweb_disasters.json").write_text(json.dumps(dis), encoding="utf-8")
    print(f"ReliefWeb: {len(dis)} flood disasters")

    # every report tagged with a flood disaster type, paged by id so a re-run resumes
    path = RAW / "reliefweb_reports.jsonl"
    last = 0
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                last = max(last, json.loads(line)["id"])
    total = None
    with path.open("a", encoding="utf-8") as f:
        while True:
            body = {"filter": {"operator": "AND", "conditions": [
                        {"field": "disaster_type.name", "value": FLOOD_TYPES, "operator": "OR"},
                        {"field": "id", "value": {"from": last + 1}}]},
                    "limit": 1000, "sort": ["id:asc"],
                    "fields": {"include": ["title", "date.original", "source.shortname", "source.name",
                                           "source.type.name", "format.name", "url_alias", "origin",
                                           "language.code", "disaster.id", "primary_country.iso3"]}}
            r = http_json(f"{RW_API}/reports{q}", body)
            if total is None:
                total = r["totalCount"]
                print(f"  {total:,} flood reports still to fetch (from id {last + 1})")
            for x in r["data"]:
                fl = x["fields"]
                src = (fl.get("source") or [{}])[0]
                f.write(json.dumps({
                    "id": int(x["id"]), "t": fl.get("title"), "d": (fl.get("date") or {}).get("original", "")[:10],
                    "src": src.get("shortname") or src.get("name"), "srcType": (src.get("type") or {}).get("name"),
                    "fmt": (fl.get("format") or [{}])[0].get("name"), "url": fl.get("url_alias"),
                    "origin": fl.get("origin"), "lang": (fl.get("language") or [{}])[0].get("code"),
                    "dis": [int(d["id"]) for d in fl.get("disaster") or []],
                    "iso": (fl.get("primary_country") or {}).get("iso3"),
                }, ensure_ascii=False) + "\n")
                last = max(last, int(x["id"]))
            f.flush()
            if len(r["data"]) < 1000:
                break
            print(f"  … up to report {last}")
            time.sleep(1)
    print("ReliefWeb reports done")


# ---------------------------------------------------------------- Wikidata / Wikipedia
WD_QUERY = """
SELECT ?f ?article ?start ?end ?when ?iso ?deaths ?coord ?lcoord WHERE {
  ?f wdt:P31/wdt:P279* wd:Q8068 .
  ?article schema:about ?f ; schema:isPartOf <https://en.wikipedia.org/> .
  OPTIONAL { ?f wdt:P580 ?start . }
  OPTIONAL { ?f wdt:P582 ?end . }
  OPTIONAL { ?f wdt:P585 ?when . }
  OPTIONAL { ?f wdt:P17 ?c . ?c wdt:P298 ?iso . }
  OPTIONAL { ?f wdt:P1120 ?deaths . }
  OPTIONAL { ?f wdt:P625 ?coord . }
  OPTIONAL { ?f wdt:P276/wdt:P625 ?lcoord . }
}"""


def fetch_wiki() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    url = "https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": WD_QUERY, "format": "json"})
    rows = http_json(url, headers={"accept": "application/sparql-results+json"}, tries=7)["results"]["bindings"]
    items: dict[str, dict] = {}
    for b in rows:
        qid = b["f"]["value"].rsplit("/", 1)[1]
        it = items.setdefault(qid, {"qid": qid, "url": b["article"]["value"], "iso": set()})
        for k in ("start", "end", "when"):
            if k in b and k not in it:
                it[k] = b[k]["value"][:10]
        if "iso" in b:
            it["iso"].add(b["iso"]["value"])
        if "deaths" in b:
            it["deaths"] = b["deaths"]["value"]
        # its own coordinates, else those of its location (a region's centre: matched more loosely)
        for k, approx in (("coord", False), ("lcoord", True)):
            m = re.match(r"Point\(([-\d.]+) ([-\d.]+)\)", b.get(k, {}).get("value", ""))
            if m and ("lon" not in it or (it.get("approx") and not approx)):
                it["lon"], it["lat"], it["approx"] = float(m.group(1)), float(m.group(2)), approx
    keep = [it for it in items.values() if (it.get("start") or it.get("when")) and it["iso"]]
    print(f"Wikidata: {len(items)} floods with an English article, {len(keep)} with a date and a country")

    cache_p = RAW / "wikipedia_summaries.json"
    cache = json.loads(cache_p.read_text(encoding="utf-8")) if cache_p.exists() else {}
    for i, it in enumerate(keep):
        it["iso"] = sorted(it["iso"])
        title = urllib.parse.unquote(it["url"].rsplit("/wiki/", 1)[1])
        it["title"] = title.replace("_", " ")
        if title not in cache:
            try:
                s = http_json("https://en.wikipedia.org/api/rest_v1/page/summary/" + urllib.parse.quote(title, safe=""))
                cache[title] = {"extract": s.get("extract"), "thumb": (s.get("thumbnail") or {}).get("source")}
            except urllib.error.HTTPError as e:
                cache[title] = {"error": e.code}
            time.sleep(0.2)
            if i % 50 == 0:
                cache_p.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
                print(f"  {i}/{len(keep)} summaries")
        it.update({k: v for k, v in cache[title].items() if k != "error"})
    cache_p.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    (RAW / "wikidata_floods.json").write_text(json.dumps(keep, ensure_ascii=False), encoding="utf-8")
    print("Wikipedia done")


# ---------------------------------------------------------------- GDELT (BigQuery)
GKG = "`gdelt-bq.gdeltv2.gkg_partitioned`"
DATASET = "flood_evidence"
FREE_TB = 0.95           # never let this month's BigQuery scans pass this (the free tier is 1 TiB)
NEWS_KM = 250            # a place the article names must lie this close to the flood…
LOOSE_GEO = {"country", "adm1"}  # …unless the flood is only placed at a country or province centre
NEWS_BEFORE, NEWS_AFTER, NEWS_MAX_DAYS = 1, 14, 150
TOP_ARTICLES = 60


def news_floods() -> list[dict]:
    """Floods since 2015 with the country's FIPS code (GDELT's country codes) and a news window."""
    import shapefile
    ne = shapefile.Reader(str(ROOT / "data" / "raw" / "naturalearth" / "ne_50m_admin_0_countries.zip"))
    names = [f[0] for f in ne.fields[1:]]
    fips = {}
    for rec in ne.iterRecords():
        r = dict(zip(names, rec))
        if r["FIPS_10"] not in ("-99", "", None):
            for k in ("ISO_A3", "ADM0_A3", "ISO_A3_EH"):
                fips.setdefault(r[k], r["FIPS_10"])
    out = []
    em = {f"emdat-{r['id']}": r for r in json.loads((DERIVED / "emdat_floods.json").read_text(encoding="utf-8"))}
    dfo = {f"dfo-{r['id']}": r for r in json.loads((DERIVED / "dfo_floods.json").read_text(encoding="utf-8"))}
    for f in floods():
        if f["start"].year < 2015 or f["iso"] not in fips:
            continue
        src = em.get(f["key"]) or dfo.get(f["key"]) or {}
        if src.get("lat") is None:
            continue
        d1 = min(f["end"] + dt.timedelta(days=NEWS_AFTER), f["start"] + dt.timedelta(days=NEWS_MAX_DAYS))
        out.append({"key": f["key"], "fips": fips[f["iso"]], "lat": src["lat"], "lon": src["lon"],
                    "loose": (src.get("geo") or "point") in LOOSE_GEO,
                    "d0": str(f["start"] - dt.timedelta(days=NEWS_BEFORE)), "d1": str(d1)})
    return out


def fetch_gdelt(years: list[int]) -> None:
    from google.cloud import bigquery
    project = read_env().get("GDELT_BQ_PROJECT")
    if not project:
        sys.exit("Set GDELT_BQ_PROJECT in .env.local (a Google Cloud project; the free BigQuery sandbox is enough)")
    c = bigquery.Client(project=project)
    c.create_dataset(f"{project}.{DATASET}", exists_ok=True)
    ds = f"`{project}.{DATASET}`"

    evs = news_floods()
    job = c.load_table_from_json(evs, f"{project}.{DATASET}.events", job_config=bigquery.LoadJobConfig(
        write_disposition="WRITE_TRUNCATE", schema=[
            bigquery.SchemaField("key", "STRING"), bigquery.SchemaField("fips", "STRING"),
            bigquery.SchemaField("lat", "FLOAT"), bigquery.SchemaField("lon", "FLOAT"),
            bigquery.SchemaField("loose", "BOOL"), bigquery.SchemaField("d0", "DATE"), bigquery.SchemaField("d1", "DATE")]))
    job.result()
    print(f"GDELT: {len(evs)} floods since 2015 loaded into BigQuery")

    RAW.mkdir(parents=True, exist_ok=True)
    for y in years:
        dest = RAW / f"gdelt_{y}.json"
        if dest.exists():
            print(f"  {y}: already fetched")
            continue
        # one scan of GDELT per year: flood-tagged articles naming a place near a flood, during it
        scan = f"""
            CREATE OR REPLACE TABLE {ds}.matches_{y} AS
            WITH art AS (
              SELECT PARSE_DATE('%Y%m%d', SUBSTR(CAST(DATE AS STRING), 1, 8)) AS d, SourceCommonName AS src,
                     DocumentIdentifier AS url, Locations
              FROM {GKG}
              WHERE _PARTITIONTIME >= '{y}-01-01' AND _PARTITIONTIME < '{y + 1}-01-01'
                AND Themes LIKE '%NATURAL_DISASTER_FLOOD%' AND Locations IS NOT NULL),
            loc AS (
              SELECT d, src, url, SPLIT(l, '#') AS p FROM art, UNNEST(SPLIT(Locations, ';')) AS l WHERE l != ''),
            locs AS (
              SELECT d, src, url, SAFE_CAST(p[SAFE_OFFSET(0)] AS INT64) AS typ, p[SAFE_OFFSET(1)] AS name,
                     p[SAFE_OFFSET(2)] AS cc, SAFE_CAST(p[SAFE_OFFSET(4)] AS FLOAT64) AS lat,
                     SAFE_CAST(p[SAFE_OFFSET(5)] AS FLOAT64) AS lon FROM loc)
            SELECT e.key, l.d, ANY_VALUE(l.src) AS src, l.url,
                   MIN(IF(l.typ != 1 AND l.lat IS NOT NULL,
                          ST_DISTANCE(ST_GEOGPOINT(l.lon, l.lat), ST_GEOGPOINT(e.lon, e.lat)) / 1000, NULL)) AS km,
                   ARRAY_AGG(IF(l.typ != 1, l.name, NULL) IGNORE NULLS
                             ORDER BY ST_DISTANCE(ST_GEOGPOINT(l.lon, l.lat), ST_GEOGPOINT(e.lon, e.lat)) LIMIT 1)[SAFE_OFFSET(0)] AS place,
                   ANY_VALUE(e.loose) AS loose
            FROM locs l JOIN {ds}.events e ON l.cc = e.fips AND l.d BETWEEN e.d0 AND e.d1
            GROUP BY e.key, l.d, l.url
            HAVING km <= {NEWS_KM} OR loose"""
        est = c.query(scan, job_config=bigquery.QueryJobConfig(dry_run=True, use_query_cache=False)).total_bytes_processed
        used = list(c.query("SELECT IFNULL(SUM(total_bytes_billed), 0) AS b FROM `region-us`.INFORMATION_SCHEMA.JOBS_BY_USER "
                            "WHERE creation_time >= TIMESTAMP_TRUNC(CURRENT_TIMESTAMP(), MONTH)").result())[0].b
        if (used + est) / 1e12 > FREE_TB:
            print(f"  {y}: needs {est / 1e12:.3f} TB, {used / 1e12:.3f} TB already used this month: wait for next month")
            continue
        print(f"  {y}: scanning {est / 1e12:.3f} TB…", flush=True)
        c.query(scan, job_config=bigquery.QueryJobConfig(maximum_bytes_billed=int(est * 1.05) + 10**9)).result()

        # from the (small) matches table: articles per day, and the top articles (one per outlet first)
        daily = c.query(f"SELECT key, d, COUNT(DISTINCT url) AS n FROM {ds}.matches_{y} GROUP BY key, d").result()
        top = c.query(f"""
            SELECT key, d, src, url, km, place FROM (
              SELECT *, ROW_NUMBER() OVER (PARTITION BY key, src ORDER BY IFNULL(km, 9999), d) AS per_src
              FROM {ds}.matches_{y})
            QUALIFY ROW_NUMBER() OVER (PARTITION BY key ORDER BY per_src, IFNULL(km, 9999), d) <= {TOP_ARTICLES}""").result()
        out: dict[str, dict] = {}
        for r in daily:
            o = out.setdefault(r.key, {"perDay": {}, "articles": []})
            o["perDay"][str(r.d)] = r.n
        for r in top:
            out.setdefault(r.key, {"perDay": {}, "articles": []})["articles"].append(
                {"d": str(r.d), "src": r.src, "url": r.url, "km": round(r.km) if r.km is not None else None, "place": r.place})
        dest.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        print(f"  {y}: {len(out)} floods with news, {sum(sum(o['perDay'].values()) for o in out.values()):,} articles")


# ---------------------------------------------------------------- build
def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = math.pi / 180
    h = math.sin((lat2 - lat1) * r / 2) ** 2 + math.cos(lat1 * r) * math.cos(lat2 * r) * math.sin((lon2 - lon1) * r / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def is_id(w: str) -> bool:
    """URL tokens that are ids, not words: long numbers, or long mixes of letters and digits."""
    return bool(re.fullmatch(r"[\d.,]{5,}", w) or (len(w) >= 7 and re.search(r"\d", w) and re.search(r"[a-z]", w, re.I)))


def slug_title(url: str) -> str | None:
    """A readable headline from the article's URL ("/pakistan-floods-death-toll-rises-1234.html"), when it has one."""
    path = urllib.parse.unquote(urllib.parse.urlsplit(url).path)
    best = None
    for part in path.split("/"):
        part = re.sub(r"\.(s?html?|php|aspx?|cms)$", "", part, flags=re.I)
        words = [w for w in re.split(r"[-_+]+", part) if w and not is_id(w)]
        if len(words) >= 3 and (best is None or len(words) > len(best)):
            best = words
    if not best:
        return None
    t = " ".join(best)
    return t[:1].upper() + t[1:]


def day(s: str | None) -> dt.date | None:
    try:
        return dt.date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


def floods() -> list[dict]:
    """EM-DAT and DFO records as {key, iso, start, end, glide, label}."""
    out = []
    for r in json.loads((DERIVED / "emdat_floods.json").read_text(encoding="utf-8")):
        if not r.get("month"):
            continue
        s = dt.date(r["year"], r["month"], r.get("day") or 1)
        try:
            e = dt.date(r.get("endYear") or r["year"], r.get("endMonth") or r["month"], r.get("endDay") or 28)
        except ValueError:
            e = s
        out.append({"key": f"emdat-{r['id']}", "iso": r["iso"], "start": s, "end": max(e, s),
                    "lat": r.get("lat"), "lon": r.get("lon"), "loose": (r.get("geo") or "point") in ("country", "adm1"),
                    "glide": [g[:14] for g in (r.get("ext") or {}).get("GLIDE", [])],
                    "label": f"{r['country']} {s:%b %Y}"})
    for r in json.loads((DERIVED / "dfo_floods.json").read_text(encoding="utf-8")):
        s, e = day(r.get("start")), day(r.get("end"))
        if not s or not r.get("iso"):
            continue
        out.append({"key": f"dfo-{r['id']}", "iso": r["iso"], "start": s, "end": max(e or s, s),
                    "lat": r.get("lat"), "lon": r.get("lon"), "loose": False,
                    "glide": [r["glide"][:14]] if r.get("glide") else [], "label": f"{r['country']} {s:%b %Y}"})
    return out


def key_reports(reps: list[dict]) -> list[dict]:
    """Up to MAX_REPORTS, mixing the formats (situation reports, maps, appeals…) and spreading each across
    the disaster's timeline, so a flood with 600 daily situation reports still shows its maps and appeals."""
    groups = collections.defaultdict(list)
    for x in reps:
        groups[x["fmt"] or "Other"].append(x)
    picks = {}
    for f, g in groups.items():
        g.sort(key=lambda x: x["d"])
        n = min(len(g), MAX_REPORTS)
        # evenly spaced through time, first and last included
        picks[f] = [g[round(i * (len(g) - 1) / max(1, n - 1))] for i in range(n)] if n > 1 else g[:1]
    order = sorted(picks, key=lambda f: FORMAT_RANK.get(f, 9))
    out, i = [], 0
    while len(out) < MAX_REPORTS and any(i < len(picks[f]) for f in order):
        for f in order:
            if i < len(picks[f]) and len(out) < MAX_REPORTS:
                out.append(picks[f][i])
        i += 1
    seen, uniq = set(), []
    for x in out:
        if id(x) not in seen:
            seen.add(id(x)); uniq.append(x)
    return sorted(uniq, key=lambda x: x["d"])


def build(ids: set[str] | None) -> None:
    recs = floods()
    if ids:
        recs = [r for r in recs if r["key"] in ids]

    # ReliefWeb disasters, by GLIDE (without its country suffix) and by country
    dis_p, rep_p = RAW / "reliefweb_disasters.json", RAW / "reliefweb_reports.jsonl"
    dis = json.loads(dis_p.read_text(encoding="utf-8")) if dis_p.exists() else []
    by_glide, by_iso = collections.defaultdict(list), collections.defaultdict(list)
    for d in dis:
        d["_date"] = day((d.get("date") or {}).get("event"))
        isos = {c.get("iso3") for c in d.get("country") or []} | {(d.get("primary_country") or {}).get("iso3")}
        d["_iso"] = {i.upper() for i in isos if i}
        if d.get("glide"):
            by_glide[d["glide"][:14]].append(d)
        for i in d["_iso"]:
            by_iso[i].append(d)
    reports = collections.defaultdict(list)
    if rep_p.exists():
        for line in rep_p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                x = json.loads(line)
                for did in x.pop("dis"):
                    reports[did].append(x)

    wiki_p = RAW / "wikidata_floods.json"
    wiki = json.loads(wiki_p.read_text(encoding="utf-8")) if wiki_p.exists() else []
    wiki_by_iso = collections.defaultdict(list)
    for w in wiki:
        w["_s"] = day(w.get("start") or w.get("when"))
        w["_e"] = day(w.get("end")) or w["_s"]
        for i in w["iso"]:
            wiki_by_iso[i].append(w)

    def rw_match(r):
        for g in r["glide"]:
            hit = [d for d in by_glide.get(g, []) if r["iso"] in d["_iso"]] or by_glide.get(g, [])
            if hit:
                return hit[0], "glide"
        near = [(abs((d["_date"] - r["start"]).days), d) for d in by_iso.get(r["iso"], []) if d["_date"]]
        near = [x for x in near if x[0] <= MATCH_DAYS]
        return (min(near, key=lambda x: x[0])[1], "date") if near else (None, None)

    def wiki_match(r):
        best = None
        for w in wiki_by_iso.get(r["iso"], []):
            if not w["_s"]:
                continue
            gap = 0 if w["_s"] <= r["end"] and w["_e"] >= r["start"] else min(
                abs((w["_s"] - r["start"]).days), abs((w["_e"] - r["end"]).days))
            # when both are located, they must be near each other (a big country has many floods at once)
            if (w.get("lat") is not None and r.get("lat") is not None and not r["loose"]
                    and km_between(w["lat"], w["lon"], r["lat"], r["lon"]) > WIKI_KM * (2 if w.get("approx") else 1)):
                continue
            # an article we can't place must match the dates closely
            if gap > (MATCH_DAYS if w.get("lat") is not None else WIKI_UNPLACED_DAYS):
                continue
            if best is None or gap < best[0]:
                best = (gap, w)
        return best[1] if best else None

    news: dict[str, dict] = {}
    for p in sorted(RAW.glob("gdelt_*.json")):
        for k, v in json.loads(p.read_text(encoding="utf-8")).items():
            o = news.setdefault(k, {"perDay": {}, "articles": []})
            o["perDay"].update(v["perDay"])
            o["articles"] += v["articles"]

    OUT.mkdir(parents=True, exist_ok=True)
    index, n_rw, n_wiki, n_news = {}, 0, 0, 0
    for r in recs:
        ev = {"id": r["key"]}
        d, how = rw_match(r)
        if d:
            reps = reports.get(d["id"], [])
            fmts = collections.Counter(x["fmt"] or "Other" for x in reps)
            kinds = collections.Counter(x["srcType"] or "Other" for x in reps)
            per_day = collections.Counter(x["d"] for x in reps if x["d"])
            top = key_reports(reps)
            ev["reliefweb"] = {
                "disaster": {"id": d["id"], "name": d.get("name"), "glide": d.get("glide"),
                             "date": str(d["_date"]) if d["_date"] else None, "url": d.get("url_alias") or d.get("url"),
                             "matchedBy": how},
                "total": len(reps), "formats": dict(fmts.most_common()), "publishers": dict(kinds.most_common()),
                "perDay": sorted(per_day.items()),
                "reports": [{k: x[k] for k in ("d", "t", "src", "srcType", "fmt", "url", "origin", "lang") if x.get(k)}
                            for x in top],
            }
            n_rw += 1
        n = news.get(r["key"])
        if n and n["articles"]:
            arts = sorted(n["articles"], key=lambda a: a["d"])
            ev["news"] = {"total": sum(n["perDay"].values()), "perDay": sorted(n["perDay"].items()),
                          "articles": [{"d": a["d"], "t": slug_title(a["url"]), "url": a["url"], "domain": a["src"],
                                        **({"place": a["place"]} if a.get("place") else {})} for a in arts]}
            n_news += 1
        w = wiki_match(r)
        if w:
            ev["wikipedia"] = {k: w.get(k) for k in ("title", "url", "extract", "thumb", "start", "end", "qid") if w.get(k)}
            n_wiki += 1
        if len(ev) > 1:
            (OUT / f"{r['key']}.json").write_text(json.dumps(ev, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            index[r["key"]] = {"rw": ev["reliefweb"]["total"] if "reliefweb" in ev else None,
                               "news": ev["news"]["total"] if "news" in ev else None, "wiki": "wikipedia" in ev}
    if not ids:
        # a full build replaces the set: drop files of floods that no longer have evidence
        stale = [p for p in OUT.glob("*.json") if p.stem not in index]
        for p in stale:
            p.unlink()
        if stale:
            print(f"  removed {len(stale)} stale files")
        (DERIVED / "evidence_index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    print(f"{len(recs)} floods: {n_rw} with a ReliefWeb disaster, {n_news} with news, {n_wiki} with a Wikipedia article, "
          f"{len(index)} files -> {OUT.relative_to(ROOT)}")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["reliefweb", "wiki", "gdelt", "build", "all"])
    ap.add_argument("--ids", default="", help="build only these records, e.g. emdat-2018-0295-IND,dfo-4676")
    ap.add_argument("--years", default="2019-2026", help="GDELT years to scan, e.g. 2015-2018 (about 0.1-0.2 TB each)")
    a = ap.parse_args()
    y0, _, y1 = a.years.partition("-")
    years = list(range(int(y0), int(y1 or y0) + 1))
    if a.step in ("reliefweb", "all"):
        fetch_reliefweb()
    if a.step in ("wiki", "all"):
        fetch_wiki()
    if a.step in ("gdelt",):
        fetch_gdelt(years)
    if a.step in ("build", "all"):
        build(set(filter(None, a.ids.split(","))) or None)


if __name__ == "__main__":
    main()
