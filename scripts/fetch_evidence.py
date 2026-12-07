"""Evidence for each flood: official reports (ReliefWeb), the Wikipedia article, and news (GDELT).

    python scripts/fetch_evidence.py reliefweb     # all ReliefWeb flood disasters and their reports
    python scripts/fetch_evidence.py wiki          # Wikidata floods with an English Wikipedia article
    python scripts/fetch_evidence.py gdelt         # news articles per flood from GDELT on BigQuery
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
                time.sleep(10 * (i + 1))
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
SELECT ?f ?article ?start ?end ?when ?iso ?deaths WHERE {
  ?f wdt:P31/wdt:P279* wd:Q8068 .
  ?article schema:about ?f ; schema:isPartOf <https://en.wikipedia.org/> .
  OPTIONAL { ?f wdt:P580 ?start . }
  OPTIONAL { ?f wdt:P582 ?end . }
  OPTIONAL { ?f wdt:P585 ?when . }
  OPTIONAL { ?f wdt:P17 ?c . ?c wdt:P298 ?iso . }
  OPTIONAL { ?f wdt:P1120 ?deaths . }
}"""


def fetch_wiki() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    url = "https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": WD_QUERY, "format": "json"})
    rows = http_json(url, headers={"accept": "application/sparql-results+json"})["results"]["bindings"]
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
def fetch_gdelt() -> None:
    sys.exit("GDELT step: not built yet (waiting on a BigQuery project and a cost dry-run)")


# ---------------------------------------------------------------- build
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
                    "glide": [g[:14] for g in (r.get("ext") or {}).get("GLIDE", [])],
                    "label": f"{r['country']} {s:%b %Y}"})
    for r in json.loads((DERIVED / "dfo_floods.json").read_text(encoding="utf-8")):
        s, e = day(r.get("start")), day(r.get("end"))
        if not s or not r.get("iso"):
            continue
        out.append({"key": f"dfo-{r['id']}", "iso": r["iso"], "start": s, "end": max(e or s, s),
                    "glide": [r["glide"][:14]] if r.get("glide") else [], "label": f"{r['country']} {s:%b %Y}"})
    return out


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
            if gap <= MATCH_DAYS and (best is None or gap < best[0]):
                best = (gap, w)
        return best[1] if best else None

    OUT.mkdir(parents=True, exist_ok=True)
    index, n_rw, n_wiki = {}, 0, 0
    for r in recs:
        ev = {"id": r["key"]}
        d, how = rw_match(r)
        if d:
            reps = reports.get(d["id"], [])
            fmts = collections.Counter(x["fmt"] or "Other" for x in reps)
            kinds = collections.Counter(x["srcType"] or "Other" for x in reps)
            per_day = collections.Counter(x["d"] for x in reps if x["d"])
            top = sorted(reps, key=lambda x: (FORMAT_RANK.get(x["fmt"], 9), x["d"]))[:MAX_REPORTS]
            top.sort(key=lambda x: x["d"])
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
        w = wiki_match(r)
        if w:
            ev["wikipedia"] = {k: w.get(k) for k in ("title", "url", "extract", "thumb", "start", "end", "qid") if w.get(k)}
            n_wiki += 1
        if len(ev) > 1:
            (OUT / f"{r['key']}.json").write_text(json.dumps(ev, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            index[r["key"]] = {"rw": ev.get("reliefweb", {}).get("total", 0) if "reliefweb" in ev else None,
                               "wiki": "wikipedia" in ev}
    if not ids:
        (DERIVED / "evidence_index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    print(f"{len(recs)} floods: {n_rw} with a ReliefWeb disaster, {n_wiki} with a Wikipedia article, "
          f"{len(index)} files -> {OUT.relative_to(ROOT)}")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["reliefweb", "wiki", "gdelt", "build", "all"])
    ap.add_argument("--ids", default="", help="build only these records, e.g. emdat-2018-0295-IND,dfo-4676")
    a = ap.parse_args()
    if a.step in ("reliefweb", "all"):
        fetch_reliefweb()
    if a.step in ("wiki", "all"):
        fetch_wiki()
    if a.step in ("gdelt",):
        fetch_gdelt()
    if a.step in ("build", "all"):
        build(set(filter(None, a.ids.split(","))) or None)


if __name__ == "__main__":
    main()
