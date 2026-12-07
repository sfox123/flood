// Core domain types shared by the API, the adapters and the UI.

export type CauseId =
  | "heavy-rain"
  | "monsoon"
  | "cyclone"
  | "snowmelt"
  | "dam-failure"
  | "flash"
  | "storm-surge";

export type SourceId =
  | "sample"
  | "emdat"
  | "desinventar"
  | "delta"
  | "dfo"
  | "gfd"
  | "gfm"
  | "glofas";

/** Where a number came from. Shown in the UI so nobody mistakes demo data for records. */
export type Provenance = "observed" | "sample-landmark" | "synthetic";

export interface SourceRef {
  source: SourceId;
  recordId?: string;
  url?: string;
  /** Year of this source's own record (merged events take one year for the group). */
  year?: number;
}

/**
 * How precisely an event's map position is known: its own coordinates, or the centre of
 * an area (district, mapped flood extent, province, country), best first.
 */
export type GeoPrecision = "point" | "adm2" | "extent" | "adm1" | "country";

export interface FloodEvent {
  id: string;
  name: string;
  country: string;
  iso3?: string;
  region: string;
  lat: number;
  lon: number;
  /** Absent means "point". */
  geo?: GeoPrecision;
  /** Free-text location from the source record. */
  location?: string;
  /** Data-quality note shown in the dossier (e.g. a figure held back for review). */
  note?: string;
  /** ISO date (YYYY-MM-DD) of onset. */
  start: string;
  year: number;
  /** 0-11 */
  month: number;
  durationDays: number;
  cause: CauseId;
  deaths: number | null;
  affected: number | null;
  /** Economic damage, million USD (nominal). */
  damageUsdM: number | null;
  areaKm2: number | null;
  /** DFO-style magnitude (log of duration x severity x area), when known. */
  magnitude?: number | null;
  /** Detected by satellite or a model but with no impact record in any database. */
  detectedOnly?: boolean;
  landmark?: boolean;
  provenance: Provenance;
  /** Every database that "witnessed" this event after merging. */
  sources: SourceRef[];
}

export type Metric = "count" | "deaths" | "affected" | "damage" | "detected";

export interface SourceStatus {
  id: SourceId;
  name: string;
  kind: "impact" | "observed-extent" | "model" | "demo";
  coverage: string;
  licence: string;
  url: string;
  configured: boolean;
  /** Human-readable state shown in the Sources tab. */
  status: string;
  count: number;
}

export interface EventsResponse {
  events: FloodEvent[];
  sources: SourceStatus[];
  generatedAt: string;
}
