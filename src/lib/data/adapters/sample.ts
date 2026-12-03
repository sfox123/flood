import type { FloodSourceAdapter } from "./types";
import { sampleEvents } from "../sample";

export const sampleAdapter: FloodSourceAdapter = {
  id: "sample",
  name: "IWMI demo sample",
  kind: "demo",
  coverage: "Global, 1900–2025 (26 landmark floods with approximate public figures + 2,400 synthetic events)",
  licence: "Demo only. Not real records.",
  url: "",
  setupHint: "Always available. Turn off with INCLUDE_SAMPLE=0 once real sources are configured.",
  isConfigured: () => true,
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    return sampleEvents().filter((e) => e.year >= yearMin && e.year <= yearMax);
  },
};
