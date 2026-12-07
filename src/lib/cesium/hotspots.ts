// Draws the aggregated flood hotspots in one of several visual styles:
//   beams  – thin light pillars rising from a heat glow (default)
//   glow   – heat glow on its own: a flat, clean density surface
//   dots   – soft glowing markers, the biggest hotspots pulse
//   hex    – the original extruded hexagon columns
//   cells  – flat hexagon cells on the dark globe (default)
import type { Viewer, Primitive, BillboardCollection, Billboard, ImageryLayer, GroundPolylinePrimitive } from "cesium";
import { latLngToCell } from "h3-js";
import type { CesiumNS } from "./loader";
import type { FloodEvent, Metric } from "../types";
import { CELL_RAMP, HEX_MAX_HEIGHT, metricValue, ramp, rampOf, type HexCell } from "./hex";
import { createHeatProvider, type HeatPoint } from "./heat";

export type VizStyle = "cells" | "beams" | "glow" | "dots" | "hex";

type RGB = [number, number, number];
const PULSE_COUNT = 6;
const PULSE_PERIOD = 2.6; // seconds
/** Heat kernel radius (degrees) for each hotspot resolution, i.e. camera height band. */
const HEAT_RADIUS: Record<number, number> = { 1: 4.2, 2: 2.2, 3: 1.0, 4: 0.45 };

export class HotspotLayer {
  private C: CesiumNS;
  private viewer: Viewer;
  private onImagery: () => void;
  private style: VizStyle = "cells";
  private visible = true;
  /** Faded back while single-flood pins are drawn on top, so the two don't fight. */
  private dim = false;

  private events: FloodEvent[] = [];
  private metric: Metric = "count";
  private cells: HexCell[] = [];
  private res = 1;
  private selected: string | null = null;

  private prim: Primitive | null = null;
  private dots: BillboardCollection;
  private pulses: { b: Billboard; phase: number; scale: number; rgb: RGB }[] = [];
  private outline: GroundPolylinePrimitive | null = null;
  private heat: ImageryLayer | null = null;
  private retiring: ImageryLayer[] = [];
  private heatDirty = true;
  private heatRes = -1;
  private heatTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOcc = 0;
  private sprites: { glow: string; core: string; ring: string };

  /** @param onImagery called after the heat layer is added, so labels can be raised back on top */
  constructor(C: CesiumNS, viewer: Viewer, onImagery: () => void) {
    this.C = C;
    this.viewer = viewer;
    this.onImagery = onImagery;
    this.dots = viewer.scene.primitives.add(new C.BillboardCollection({ scene: viewer.scene })) as BillboardCollection;
    this.sprites = makeSprites();
  }

  get currentStyle() { return this.style; }

  setStyle(s: VizStyle) {
    if (s === this.style) return;
    this.style = s;
    this.render();
  }

  setVisible(v: boolean) {
    this.visible = v;
    this.applyVisibility();
  }

  /** Fade the cells (or columns, or glow) to a quiet backdrop: the single-flood pins then carry the map. */
  setDim(d: boolean) {
    if (d === this.dim) return;
    this.dim = d;
    if (this.style === "cells" || this.style === "hex") this.render();
    else if (this.heat) this.heat.alpha = this.heatAlpha();
  }

  private heatAlpha() { return (this.style === "beams" ? 0.7 : 1) * (this.dim ? 0.35 : 1); }

  /** @param dataChanged the events or metric changed (not just the zoom level or selection) */
  update(events: FloodEvent[], metric: Metric, cells: HexCell[], res: number, selected: string | null, dataChanged: boolean) {
    this.events = events;
    this.metric = metric;
    this.cells = cells;
    this.res = res;
    this.selected = selected;
    if (dataChanged || res !== this.heatRes) this.heatDirty = true;
    this.render();
  }

  /** Are pulse rings on screen (the map then keeps drawing, at a low rate)? */
  get animating() { return this.dots.show && this.dots.length > 0 && this.pulses.length > 0; }

  /** Per-frame work: pulse rings and hiding markers on the far side of the globe. */
  tick(t: number) {
    if (!this.dots.show || !this.dots.length) return;
    const C = this.C;
    for (const p of this.pulses) {
      const k = (t / PULSE_PERIOD + p.phase) % 1;
      p.b.scale = p.scale * (0.5 + 1.1 * k);
      p.b.color = new C.Color(p.rgb[0], p.rgb[1], p.rgb[2], 0.85 * Math.pow(1 - k, 1.6));
    }
    const now = performance.now();
    if (now - this.lastOcc < 120) return;
    this.lastOcc = now;
    const occ = new C.EllipsoidalOccluder(C.Ellipsoid.WGS84, this.viewer.camera.positionWC);
    for (let i = 0; i < this.dots.length; i++) {
      const b = this.dots.get(i);
      b.show = occ.isPointVisible(b.position);
    }
  }

  destroy() {
    if (this.heatTimer) clearTimeout(this.heatTimer);
    const P = this.viewer.scene.primitives, L = this.viewer.imageryLayers;
    if (this.prim) P.remove(this.prim);
    if (this.outline) P.remove(this.outline);
    P.remove(this.dots);
    if (this.heat) L.remove(this.heat, true);
    this.retiring.forEach((l) => L.remove(l, true));
  }

  // ---------------------------------------------------------------- rendering
  private render() {
    const s = this.style;
    this.swapPrim(s === "hex" ? this.buildColumns() : s === "beams" ? this.buildBeams() : s === "cells" ? this.buildCells() : null);
    this.buildDots(s === "dots");
    this.buildOutline(s !== "hex");
    if (s === "beams" || s === "glow") {
      if (this.heatDirty || !this.heat) this.scheduleHeat();
      if (this.heat) this.heat.alpha = this.heatAlpha();
    } else this.dropHeat();
    this.applyVisibility();
  }

  private applyVisibility() {
    const v = this.visible;
    if (this.prim) this.prim.show = v;
    if (this.outline) this.outline.show = v;
    this.dots.show = v && this.style === "dots";
    if (this.heat) this.heat.show = v;
  }

  private colour(norm: number): RGB {
    if (this.style === "cells") return rampOf(CELL_RAMP, norm);
    return this.metric === "detected" ? [0.66 + 0.3 * norm, 0.33 + 0.2 * norm, 0.97] : ramp(norm);
  }

  /** Replace the beams/columns primitive once the new one is ready, so there is no blank frame. */
  private swapPrim(np: Primitive | null) {
    const P = this.viewer.scene.primitives, old = this.prim;
    this.prim = np ? (P.add(np) as Primitive) : null;
    if (!old) return;
    if (!np) { P.remove(old); return; }
    const off = this.viewer.scene.postRender.addEventListener(() => {
      if (!np.ready && !np.isDestroyed()) return;
      off();
      if (!old.isDestroyed()) P.remove(old);
    });
  }

  private buildColumns(): Primitive | null {
    const C = this.C;
    if (!this.cells.length) return null;
    const maxH = HEX_MAX_HEIGHT[this.res];
    const instances = this.cells.map((c) => {
      const [r, g, b] = this.colour(c.norm);
      const sel = c.cell === this.selected;
      return new C.GeometryInstance({
        id: "hex:" + c.cell,
        geometry: new C.PolygonGeometry({
          polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(c.boundary.flat())),
          height: 0,
          extrudedHeight: maxH * (0.04 + 0.96 * c.norm),
          vertexFormat: C.PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(sel ? new C.Color(1, 1, 1, this.dim ? 0.45 : 0.95) : new C.Color(r, g, b, this.dim ? 0.25 : 0.82)) },
      });
    });
    return new C.Primitive({
      geometryInstances: instances,
      appearance: new C.PerInstanceColorAppearance({ translucent: true, closed: true }),
      asynchronous: true,
    });
  }

  /** Flat hexagons lying on the globe, a mosaic coloured low (slate) to high (red). */
  private buildCells(): Primitive | null {
    const C = this.C;
    if (!this.cells.length) return null;
    const instances = this.cells.map((c) => {
      const [r, g, b] = this.colour(c.norm);
      const sel = c.cell === this.selected;
      return new C.GeometryInstance({
        id: "hex:" + c.cell,
        geometry: new C.PolygonGeometry({
          polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(c.boundary.flat())),
          height: 2500,
          vertexFormat: C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
        }),
        attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(sel ? new C.Color(1, 1, 1, this.dim ? 0.4 : 0.95) : new C.Color(r, g, b, this.dim ? 0.3 : 0.9)) },
      });
    });
    return new C.Primitive({
      geometryInstances: instances,
      appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: true }),
      asynchronous: true,
    });
  }

  private buildBeams(): Primitive | null {
    const C = this.C;
    if (!this.cells.length) return null;
    const maxH = HEX_MAX_HEIGHT[this.res] * (this.res >= 3 ? 1.1 : 1.6);
    const instances = [];
    for (const c of this.cells) {
      const sel = c.cell === this.selected;
      const [r, g, b] = sel ? [1, 1, 1] : this.colour(c.norm);
      const top = maxH * (0.05 + 0.95 * c.norm);
      const positions = C.Cartesian3.fromDegreesArrayHeights([c.lon, c.lat, 0, c.lon, c.lat, top]);
      // soft halo around the beam
      instances.push(new C.GeometryInstance({
        id: "hex:" + c.cell,
        geometry: new C.PolylineGeometry({
          positions,
          width: 7 + 9 * c.norm,
          colors: [new C.Color(r, g, b, 0.3 + 0.2 * c.norm), new C.Color(r, g, b, 0)],
          colorsPerVertex: true,
          arcType: C.ArcType.NONE,
          vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
        }),
      }));
      // bright core, whiter at the base, fading out towards the top
      const w = 0.45;
      instances.push(new C.GeometryInstance({
        id: "hex:" + c.cell,
        geometry: new C.PolylineGeometry({
          positions,
          width: sel ? 3.5 : 1.6 + 1.6 * c.norm,
          colors: [new C.Color(r + (1 - r) * w, g + (1 - g) * w, b + (1 - b) * w, 1), new C.Color(r, g, b, 0.05)],
          colorsPerVertex: true,
          arcType: C.ArcType.NONE,
          vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
        }),
      }));
    }
    return new C.Primitive({
      geometryInstances: instances,
      appearance: new C.PolylineColorAppearance({
        translucent: true,
        renderState: { blending: C.BlendingState.ADDITIVE_BLEND, depthMask: false, depthTest: { enabled: true } },
      }),
      asynchronous: true,
    });
  }

  private buildDots(on: boolean) {
    const C = this.C, D = this.dots;
    D.removeAll();
    this.pulses = [];
    if (!on || !this.cells.length) return;
    const glowPx = this.res >= 3 ? 72 : 60;
    const sorted = [...this.cells].sort((a, b) => a.norm - b.norm); // hottest drawn last, on top
    const hot = new Set([...this.cells].sort((a, b) => b.value - a.value).slice(0, PULSE_COUNT).map((c) => c.cell));
    if (this.selected) hot.add(this.selected);
    for (const c of sorted) {
      const sel = c.cell === this.selected;
      const rgb: RGB = sel ? [1, 1, 1] : this.colour(c.norm);
      const position = C.Cartesian3.fromDegrees(c.lon, c.lat, 0);
      const size = 16 + glowPx * Math.sqrt(c.norm);
      const id = "hex:" + c.cell;
      const common = { id, position, disableDepthTestDistance: Number.POSITIVE_INFINITY };
      if (hot.has(c.cell)) {
        const scale = (size * 1.1) / 128;
        const b = D.add({ ...common, image: this.sprites.ring, scale, color: new C.Color(rgb[0], rgb[1], rgb[2], 0) });
        this.pulses.push({ b, phase: Math.random(), scale, rgb });
      }
      D.add({ ...common, image: this.sprites.glow, scale: size / 128, color: new C.Color(rgb[0], rgb[1], rgb[2], 0.75 + 0.25 * c.norm) });
      const w = 0.55;
      D.add({ ...common, image: this.sprites.core, scale: (4 + 6 * c.norm) / 32, color: new C.Color(rgb[0] + (1 - rgb[0]) * w, rgb[1] + (1 - rgb[1]) * w, rgb[2] + (1 - rgb[2]) * w, 1) });
    }
    this.lastOcc = 0;
  }

  /** Thin white outline of the selected cell, draped on the terrain. */
  private buildOutline(on: boolean) {
    const C = this.C, P = this.viewer.scene.primitives;
    if (this.outline) { P.remove(this.outline); this.outline = null; }
    const c = on && this.selected ? this.cells.find((x) => x.cell === this.selected) : undefined;
    if (!c) return;
    this.outline = P.add(new C.GroundPolylinePrimitive({
      geometryInstances: new C.GeometryInstance({
        geometry: new C.GroundPolylineGeometry({ positions: C.Cartesian3.fromDegreesArray(c.boundary.flat()), width: 2.5, loop: true }),
        attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(new C.Color(1, 1, 1, 0.9)) },
      }),
      appearance: new C.PolylineColorAppearance(),
      asynchronous: true,
    })) as GroundPolylinePrimitive;
  }

  // ---------------------------------------------------------------- heat glow
  /** Debounced so dragging the timeline does not rebuild the layer on every frame. */
  private scheduleHeat() {
    if (this.heatTimer) clearTimeout(this.heatTimer);
    this.heatTimer = setTimeout(() => { this.heatTimer = null; this.buildHeat(); }, this.heat ? 140 : 0);
  }

  private buildHeat() {
    const C = this.C, L = this.viewer.imageryLayers;
    this.heatDirty = false;
    this.heatRes = this.res;
    const pts = heatPoints(this.events, this.metric);
    const purple = this.metric === "detected";
    const provider = createHeatProvider(C, pts, purple, HEAT_RADIUS[this.res] ?? 1, heatGain(pts, this.res));
    const layer = new C.ImageryLayer(provider, { alpha: this.heatAlpha() });
    const old = this.heat;
    // slot the new layer under the old one, and drop the old once the new tiles are in
    L.add(layer, old ? L.indexOf(old) : undefined);
    this.heat = layer;
    if (old) {
      this.retiring.push(old);
      const started = performance.now();
      const off = this.viewer.scene.postRender.addEventListener(() => {
        if (!this.viewer.scene.globe.tilesLoaded && performance.now() - started < 1500) return;
        off();
        const retired = this.retiring;
        this.retiring = [];
        retired.forEach((l) => L.remove(l, true));
      });
    }
    this.onImagery();
    this.applyVisibility();
  }

  private dropHeat() {
    if (this.heatTimer) { clearTimeout(this.heatTimer); this.heatTimer = null; }
    const L = this.viewer.imageryLayers;
    if (this.heat) L.remove(this.heat, true);
    this.retiring.forEach((l) => L.remove(l, true));
    this.heat = null;
    this.retiring = [];
    this.heatDirty = true;
  }
}

// ---------------------------------------------------------------- helpers
function heatPoints(events: FloodEvent[], metric: Metric): HeatPoint[] {
  const log = metric === "deaths" || metric === "affected" || metric === "damage";
  let max = 0;
  for (const e of events) max = Math.max(max, metricValue(e, metric));
  const out: HeatPoint[] = [];
  for (const e of events) {
    const v = metricValue(e, metric);
    if (v <= 0) continue;
    const w = metric === "count" || metric === "detected" ? 1 : log ? Math.log1p(v) / Math.log1p(max) : v / max;
    out.push({ lon: e.lon, lat: e.lat, w });
  }
  return out;
}

/** Scale opacity to the data, so the densest region just saturates whatever the dataset size. */
function heatGain(pts: HeatPoint[], res: number): number {
  const m = new Map<string, number>();
  let peak = 0;
  for (const p of pts) {
    const c = latLngToCell(p.lat, p.lon, res);
    const v = (m.get(c) ?? 0) + p.w;
    m.set(c, v);
    if (v > peak) peak = v;
  }
  return peak > 0 ? Math.min(0.8, Math.max(0.01, 6 / peak)) : 0.3;
}

function makeSprites() {
  const mk = (size: number, draw: (g: CanvasRenderingContext2D, s: number) => void) => {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    draw(c.getContext("2d")!, size);
    return c.toDataURL();
  };
  return {
    glow: mk(128, (g, s) => {
      const h = s / 2, grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.3, "rgba(255,255,255,0.55)");
      grad.addColorStop(0.62, "rgba(255,255,255,0.16)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, s, s);
    }),
    core: mk(32, (g, s) => {
      const h = s / 2, grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.6, "rgba(255,255,255,1)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, s, s);
    }),
    ring: mk(128, (g, s) => {
      g.strokeStyle = "rgba(255,255,255,1)";
      g.lineWidth = 3.5;
      g.shadowColor = "rgba(255,255,255,0.9)";
      g.shadowBlur = 6;
      g.beginPath();
      g.arc(s / 2, s / 2, s / 2 - 12, 0, Math.PI * 2);
      g.stroke();
    }),
  };
}
