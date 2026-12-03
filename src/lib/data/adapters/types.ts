import type { FloodEvent, SourceId, SourceStatus } from "../../types";

export interface LoadQuery {
  yearMin?: number;
  yearMax?: number;
}

/**
 * Every data source implements this. An adapter turns one external dataset
 * into the shared FloodEvent schema; merging and de-duplication across sources
 * happens later in merge.ts, so adapters stay small and independent.
 */
export interface FloodSourceAdapter {
  id: SourceId;
  name: string;
  kind: SourceStatus["kind"];
  coverage: string;
  licence: string;
  url: string;
  /** True when the env vars / files this adapter needs are present. */
  isConfigured(): boolean;
  /** Shown in the Sources tab when not configured. */
  setupHint: string;
  load(q: LoadQuery): Promise<FloodEvent[]>;
}
