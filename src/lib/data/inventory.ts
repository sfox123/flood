// Server side: checks which catalog datasets are actually on disk or configured.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CATALOG, PHASES, type Availability, type DatasetSpec } from "./catalog";
import { resolveDataPath } from "./adapters/util";
import { listRemote, remoteBucket } from "./remote";

const DEFAULT_DIRS = ["data", "data/raw", "data/derived", "public"];

export interface FoundFile { path: string; bytes: number; modified: string }

export interface DatasetStatus extends DatasetSpec {
  status: Availability;
  files: FoundFile[];
  configured: string[];
  warnings: string[];
}

export interface InventoryResponse {
  datasets: DatasetStatus[];
  phases: typeof PHASES;
  checkedAt: string;
  /** Where the derived data was found: on this machine, or in the private data bucket (production). */
  storage: { kind: "local" | "bucket"; bucket?: string; error?: string };
}

function listDir(rel: string): FoundFile[] {
  const abs = join(/*turbopackIgnore: true*/ process.cwd(), rel);
  if (!existsSync(abs)) return [];
  const out: FoundFile[] = [];
  for (const name of readdirSync(abs)) {
    try {
      const st = statSync(join(abs, name));
      if (st.isFile()) out.push({ path: `${rel}/${name}`, bytes: st.size, modified: st.mtime.toISOString() });
    } catch { /* unreadable entry */ }
  }
  return out;
}

export async function checkInventory(): Promise<InventoryResponse> {
  const cache = new Map<string, FoundFile[]>();
  // without local derived files (production), list the data bucket in their place
  let storage: InventoryResponse["storage"] = { kind: "local" };
  if (!listDir("data/derived").length && remoteBucket()) {
    storage = { kind: "bucket", bucket: remoteBucket()! };
    try {
      const objs = (await listRemote()) ?? [];
      cache.set("data/derived", objs.map((o) => ({ path: `s3://${storage.bucket}/derived/${o.name}`, bytes: o.bytes, modified: o.modified })));
    } catch (e) {
      storage.error = (e as Error).message;
    }
  }
  const ls = (d: string) => cache.get(d) ?? (cache.set(d, listDir(d)), cache.get(d)!);

  // each download source gets its own folder under data/raw/ (gadm/, dfo/, …)
  const rawAbs = join(/*turbopackIgnore: true*/ process.cwd(), "data/raw");
  const rawSubdirs = existsSync(rawAbs)
    ? readdirSync(rawAbs).filter((n) => { try { return statSync(join(rawAbs, n)).isDirectory(); } catch { return false; } }).map((n) => `data/raw/${n}`)
    : [];
  const defaults = [...DEFAULT_DIRS, ...rawSubdirs];

  const datasets = CATALOG.map((spec): DatasetStatus => {
    const d = spec.detect ?? {};
    const res = (d.files ?? []).map((f) => new RegExp(f, "i"));
    const files = res.length
      ? (d.dirs ?? defaults).flatMap(ls).filter((f) => {
          const name = f.path.slice(f.path.lastIndexOf("/") + 1);
          return name !== ".gitkeep" && res.some((re) => re.test(name));
        })
      : [];
    for (const k of d.envPaths ?? []) {
      const p = resolveDataPath(process.env[k]);
      if (p && !files.some((f) => join(/*turbopackIgnore: true*/ process.cwd(), f.path) === p)) {
        const st = statSync(p);
        files.push({ path: process.env[k]!, bytes: st.size, modified: st.mtime.toISOString() });
      }
    }
    const configured = (d.envKeys ?? []).filter((k) => !!process.env[k]);
    const present = files.length > 0 || configured.length > 0;

    const status: Availability = spec.live ? "live" : present ? (spec.gaps?.length ? "partial" : "have") : spec.simulatedNow ? "simulated" : "missing";

    const warnings: string[] = [];
    if (spec.restricted) {
      const pub = files.filter((f) => f.path.startsWith("public/"));
      for (const f of pub) warnings.push(`${f.path.slice(7)} is in public/, so anyone can download it from the site. Its licence forbids redistribution: move it to data/raw/.`);
    }
    return { ...spec, status, files, configured, warnings };
  });

  return { datasets, phases: PHASES, checkedAt: new Date().toISOString(), storage };
}
