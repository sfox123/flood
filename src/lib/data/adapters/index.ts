import type { FloodSourceAdapter } from "./types";
import { sampleAdapter } from "./sample";
import { emdatAdapter } from "./emdat";
import { dfoAdapter } from "./dfo";
import { gfdAdapter } from "./gfd";
import { desinventarAdapter, deltaAdapter } from "./delta";
import { gfmAdapter, glofasAdapter } from "./copernicus";

/** Order matters for merging: earlier impact sources win on people/damage figures. */
export const ADAPTERS: FloodSourceAdapter[] = [
  emdatAdapter,
  deltaAdapter,
  desinventarAdapter,
  dfoAdapter,
  gfdAdapter,
  gfmAdapter,
  glofasAdapter,
  sampleAdapter,
];
