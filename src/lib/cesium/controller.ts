// Owns the Cesium viewer. React components talk to the globe only through
// this class, which keeps the imperative 3D code out of the render cycle.
import type { Viewer, ImageryLayer, PointPrimitiveCollection, LabelCollection, BillboardCollection, ScreenSpaceEventHandler, Cartesian3, Matrix4, TerrainProvider } from "cesium";
import { latLngToCell } from "h3-js";
import type { CesiumNS } from "./loader";
import type { FloodEvent, Metric } from "../types";
import type { BasemapId } from "../constants";
import { CAUSES } from "../constants";
import { basemapProvider, gibsDate, gibsProvider, labelsProvider } from "./imagery";
import { makeFreeTerrain } from "./terrain";
import { aggregateHex, cellResForHeight, resForHeight, type HexCell } from "./hex";
import { BasinLayer, type MapView } from "./basinLayer";
import { aggregateBasins, assignBasins, basinAt, basinName, loadBasinData, type BasinAgg } from "../basins";
import { HotspotLayer, type VizStyle } from "./hotspots";
import { FloodReplay } from "./floodReplay";
import type { Footprint } from "../footprint";
import type { SceneConfig } from "./scenes";

export interface GlobeHandlers {
  /** A hotspot cell ("<h3 index>") or basin ("b:<index>") was clicked. */
  onPickHex(cell: string, ids: string[], label?: string): void;
  onPickEvent(id: string): void;
  onPickNothing(): void;
  onHover(info: { x: number; y: number; html: string } | null): void;
  onStatus(msg: string): void;
  /** Screen insets (px) covered by UI panels, so the globe can be centred in the clear area. */
  safeArea?(): { top: number; right: number; bottom: number; left: number };
}

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const HOME = { lon: 35, lat: 12 };
const R_EARTH = 6378137;
/** Below this height, zooming out leaves the camera tilt alone. */
const LEVEL_FROM = 1.5e6;
/** Metres per degree of longitude in Cesium's 2D (geographic) projection. */
const M_PER_DEG = (Math.PI * R_EARTH) / 180;
/** The world map's frame: all land from Tierra del Fuego to the Arctic coast. */
const WORLD = { w: -180, e: 180, s: -57, n: 83 };
/** Pins closer than this on screen (px) merge into one bubble with a count. */
const CLUSTER_PX = 44;
/** At most this many flood names on the map at once. */
const MAX_LABELS = 5;
/** Where a flood's name may go around its pin: [right (1) or left (-1), above (-1) or below (1)]. */
const LABEL_SPOTS = [[1, -1], [1, 1], [-1, -1], [-1, 1]] as const;
const LOOK = {
  flat: { ocean: "#eef2f6", space: "#eef2f6" },
  globe: { ocean: "#0e1622", space: "#060b13" },
};

export class GlobeController {
  readonly C: CesiumNS;
  readonly viewer: Viewer;
  private h: GlobeHandlers;
  private base: ImageryLayer;
  private labels: ImageryLayer | null = null;
  private compare: ImageryLayer | null = null;
  private compareDate = "";
  private spots: HotspotLayer;
  private basins: BasinLayer;
  private basinAgg = new Map<number, BasinAgg>();
  private mapView: MapView = "flat";
  private vizStyle: string = "cells";
  private labelsKind: "esri" | "light" | "dark" | null = null;
  private labelsOn = false;
  private ionTerrain: TerrainProvider | null = null;
  private freeTerrain: TerrainProvider;
  private flatTerrain: TerrainProvider;
  private morphing: Promise<void> | null = null;
  private hexCells = new Map<string, HexCell>();
  private hexRes = -1;
  private pins: PointPrimitiveCollection;
  private pinLabels: LabelCollection;
  /** Count bubbles standing in for pins that would overlap. */
  private clusters: BillboardCollection;
  private clusterIds = new Map<string, string[]>();
  private bubbles = new Map<string, { key: string; canvas: HTMLCanvasElement; size: number }>();
  private clusterView: Matrix4;
  private clusterZoom = 0;
  private lastCluster = 0;
  private clusterDirty = true;
  /** Event index (into events / pins) of each landmark label. */
  private labelOf: number[] = [];
  private eventIndex = new Map<string, number>();
  private selectedEvent: string | null = null;
  private handler: ScreenSpaceEventHandler;
  private events: FloodEvent[] = [];
  private byId = new Map<string, FloodEvent>();
  private metric: Metric = "count";
  private selectedCell: string | null = null;
  private show = { hex: true, pins: true };
  private worldMode = true;
  private terrainFailed = false;
  private flying = false;
  private prevHeight = 0;
  replay: FloodReplay | null = null;

  constructor(C: CesiumNS, container: HTMLElement, handlers: GlobeHandlers, ionToken?: string) {
    this.C = C;
    this.h = handlers;
    C.Ion.defaultAccessToken = ionToken || "";
    this.base = new C.ImageryLayer(basemapProvider(C, "esri"));
    this.freeTerrain = makeFreeTerrain(C, () => this.terrainError());
    this.flatTerrain = new C.EllipsoidTerrainProvider();
    this.viewer = new C.Viewer(container, {
      baseLayer: this.base,
      terrainProvider: this.flatTerrain, // the world map needs no relief; the replay switches to real terrain
      mapMode2D: C.MapMode2D.INFINITE_SCROLL,
      animation: false, timeline: false, geocoder: false, homeButton: false, sceneModePicker: false,
      baseLayerPicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false,
      // draw only when something changed (see keepRendering): an idle map costs nothing, so the
      // panels, scrolling and clicks stay smooth
      selectionIndicator: false, requestRenderMode: true, maximumRenderTimeChange: Infinity,
    });
    const v = this.viewer, scene = v.scene;
    // crisp edges: draw at the screen's pixel density, up to 1.5x (4x the pixels at 2x costs too much), and anti-alias
    v.useBrowserRecommendedResolution = false;
    v.resolutionScale = Math.min(1, 1.5 / (window.devicePixelRatio || 1));
    if (scene.msaaSupported) scene.msaaSamples = 4;
    else scene.postProcessStages.fxaa.enabled = true;
    scene.postRender.addEventListener(() => this.keepRendering());
    window.addEventListener("resize", this.onResize);
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.showGroundAtmosphere = true;
    scene.globe.enableLighting = false;
    scene.fog.enabled = true;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    scene.backgroundColor = C.Color.fromCssColorString("#060b13");
    v.creditDisplay.addStaticCredit(new C.Credit("Terrain: AWS Terrain Tiles (Mapzen)"));
    v.creditDisplay.addStaticCredit(new C.Credit("Basins: HydroBASINS, WWF / HydroSHEDS"));
    this.watchImagery(this.base);

    this.pins = scene.primitives.add(new C.PointPrimitiveCollection()) as PointPrimitiveCollection;
    this.clusters = scene.primitives.add(new C.BillboardCollection({ scene })) as BillboardCollection;
    this.pinLabels = scene.primitives.add(new C.LabelCollection()) as LabelCollection;
    this.clusterView = new C.Matrix4();

    this.basins = new BasinLayer(C, v);
    this.spots = new HotspotLayer(C, v, () => { if (this.labels) v.imageryLayers.raiseToTop(this.labels); });
    void loadBasinData().then(({ basins: b, lines }) => {
      if (this.viewer.isDestroyed() || !b.length) return;
      this.basins.setBasins(b, lines);
      this.basins.setView(this.mapView);
      this.refreshBasins();
    });
    this.applyLook();
    this.exactOrientationGetters();

    const home = this.homeView();
    v.camera.setView({ destination: home.destination, orientation: home.orientation });
    this.prevHeight = this.camHeight();
    scene.screenSpaceCameraController.maximumZoomDistance = 4e7;
    // as the user zooms back out, ease the camera upright and centred so the globe never drifts off screen
    scene.preRender.addEventListener(() => this.levelOnZoomOut());
    v.camera.percentageChanged = 0.15;
    v.camera.changed.addEventListener(() => this.onCamera());
    // re-group pins and pick labels as the view changes: a few times a second while moving, once when it stops
    scene.preRender.addEventListener(() => {
      if (!this.pins.show && !this.pinLabels.show) return;
      if (performance.now() - this.lastCluster < 180) return;
      const z = this.zoomHeight();
      if (!this.clusterDirty && C.Matrix4.equalsEpsilon(v.camera.viewMatrix, this.clusterView, 1e-6) && Math.abs(z - this.clusterZoom) <= z * 1e-3) return;
      this.recluster();
    });
    v.camera.moveEnd.addEventListener(() => { this.recluster(); this.wake(250); });

    this.handler = new C.ScreenSpaceEventHandler(scene.canvas);
    this.handler.setInputAction((e: { position: InstanceType<CesiumNS["Cartesian2"]> }) => this.click(e.position), C.ScreenSpaceEventType.LEFT_CLICK);
    // hover when the mouse pauses, not on every move: looking up what is under the cursor costs a frame
    let hoverTimer = 0;
    this.handler.setInputAction((e: { endPosition: InstanceType<CesiumNS["Cartesian2"]> }) => {
      const pos = C.Cartesian2.clone(e.endPosition);
      clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(() => { if (!this.viewer.isDestroyed()) this.hover(pos); }, 70);
    }, C.ScreenSpaceEventType.MOUSE_MOVE);

    if (ionToken) void this.setTerrain(ionToken);
  }

  // ---------------------------------------------------------------- world map: flat or globe
  private get is2D() { return this.viewer.scene.mode === this.C.SceneMode.SCENE2D; }

  /** Switch the world map between the flat basin map and the globe of cells (animated morph). */
  async setMapView(v: MapView, animate = true) {
    const changed = v !== this.mapView;
    this.mapView = v;
    this.basins.setView(v);
    this.applyLook();
    this.refreshBasins();
    if (v === "globe") this.buildHex(true, true);
    this.applyVisibility();
    if (!this.worldMode) return;
    await this.morphTo(v === "flat" ? "2d" : "3d", animate && changed ? 1.6 : 0);
    if (this.worldMode && this.mapView === v) this.flyHome(animate && changed ? 1.0 : 0);
  }

  /** Resolves when the scene is in 2D / 3D. */
  private morphTo(to: "2d" | "3d", seconds: number): Promise<void> {
    const C = this.C, scene = this.viewer.scene;
    const target = to === "2d" ? C.SceneMode.SCENE2D : C.SceneMode.SCENE3D;
    const run = async () => {
      if (scene.mode === target) return;
      if (scene.mode === C.SceneMode.MORPHING) scene.completeMorph();
      if (scene.mode === target) return;
      await new Promise<void>((res) => {
        const off = scene.morphComplete.addEventListener(() => { off(); res(); });
        if (to === "2d") scene.morphTo2D(seconds); else scene.morphTo3D(seconds);
      });
    };
    const p = (this.morphing ?? Promise.resolve()).then(run);
    this.morphing = p.finally(() => { if (this.morphing === p) this.morphing = null; });
    return p;
  }

  /** Colours, imagery and atmosphere for the current mode and map view. */
  private applyLook() {
    const C = this.C, scene = this.viewer.scene, g = scene.globe;
    const world = this.worldMode, look = LOOK[this.mapView];
    this.base.show = !world;
    g.baseColor = C.Color.fromCssColorString(world ? look.ocean : "#0b1a2e");
    scene.backgroundColor = C.Color.fromCssColorString(world ? look.space : "#060b13");
    g.showGroundAtmosphere = !world;
    g.depthTestAgainstTerrain = !world || this.mapView === "globe";
    scene.fog.enabled = !world;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = !world;
    if (scene.sun) scene.sun.show = !world;
    if (scene.moon) scene.moon.show = !world;
    if (scene.skyBox) scene.skyBox.show = !world;
    this.viewer.terrainProvider = world ? this.flatTerrain : this.ionTerrain ?? this.freeTerrain;
    this.syncLabels();
  }

  private syncLabels() {
    const layers = this.viewer.imageryLayers;
    const kind = !this.labelsOn ? null : !this.worldMode ? "esri" : this.mapView === "flat" ? "light" : "dark";
    if (kind === this.labelsKind) { if (this.labels) layers.raiseToTop(this.labels); return; }
    if (this.labels) { layers.remove(this.labels, true); this.labels = null; }
    this.labelsKind = kind;
    if (kind) this.labels = layers.addImageryProvider(labelsProvider(this.C, kind));
  }

  /** Recolour the basins for the current floods and measure. */
  private refreshBasins() {
    if (!this.basins.loaded) return;
    const assign = assignBasins(this.events, this.basins.all);
    this.basinAgg = aggregateBasins(this.events, this.metric, assign);
    const sel = this.selectedCell?.startsWith("b:") ? Number(this.selectedCell.slice(2)) : -1;
    this.basins.update(this.basinAgg, sel);
  }

  // ---------------------------------------------------------------- imagery
  private watchImagery(layer: ImageryLayer) {
    let warned = false;
    layer.imageryProvider?.errorEvent?.addEventListener(() => {
      if (warned) return;
      warned = true;
      this.h.onStatus("Some satellite tiles could not be loaded. Check your internet connection (the map needs to reach the tile servers).");
    });
  }

  setBasemap(id: BasemapId, date?: string | null) {
    const C = this.C, layers = this.viewer.imageryLayers;
    const nl = new C.ImageryLayer(basemapProvider(C, id, date));
    layers.add(nl, 0);
    layers.remove(this.base, true);
    this.base = nl;
    this.watchImagery(nl);
  }

  setLabels(on: boolean) {
    this.labelsOn = on;
    this.syncLabels();
  }

  /** Before/after swipe: MODIS 7-2-1 false colour (water = dark blue) on the right of the split. */
  setCompare(on: boolean, date: string | null, split = 0.5) {
    const C = this.C, layers = this.viewer.imageryLayers;
    const d = gibsDate(date);
    if (!on) {
      if (this.compare) { layers.remove(this.compare, true); this.compare = null; }
      return;
    }
    if (!this.compare || this.compareDate !== d) {
      if (this.compare) layers.remove(this.compare, true);
      this.compare = layers.addImageryProvider(gibsProvider(C, d, "721"));
      this.compare.splitDirection = C.SplitDirection.RIGHT;
      this.compareDate = d;
      if (this.labels) layers.raiseToTop(this.labels);
    }
    this.viewer.scene.splitPosition = split;
  }

  // ---------------------------------------------------------------- terrain
  private terrainError() {
    if (this.terrainFailed) return;
    this.terrainFailed = true;
    this.h.onStatus("Terrain tiles could not be reached, so the 3D relief may be flat. The app needs internet access to AWS terrain tiles.");
  }

  /** Relief for the replay: Cesium World Terrain with an ion token, else free AWS tiles. */
  async setTerrain(ionToken?: string): Promise<boolean> {
    const C = this.C;
    let ok = !ionToken;
    this.ionTerrain = null;
    if (ionToken) {
      try {
        C.Ion.defaultAccessToken = ionToken;
        this.ionTerrain = await C.createWorldTerrainAsync();
        ok = true;
      } catch {
        this.h.onStatus("That Cesium ion token did not work. Using the free AWS terrain instead.");
      }
    }
    if (!this.worldMode) this.viewer.terrainProvider = this.ionTerrain ?? this.freeTerrain;
    return ok;
  }

  setExaggeration(x: number) {
    this.viewer.scene.verticalExaggeration = x;
    this.replay?.setExag(x);
  }

  // ---------------------------------------------------------------- data layers
  setData(events: FloodEvent[], metric: Metric, selectedCell: string | null) {
    this.events = events;
    this.metric = metric;
    this.selectedCell = selectedCell;
    this.byId = new Map(events.map((e) => [e.id, e]));
    this.buildHex(true, true);
    this.buildPins();
    this.refreshBasins();
  }

  setLayerVisibility(v: { hex: boolean; pins: boolean }) {
    this.show = v;
    this.applyVisibility();
  }

  setVizStyle(s: VizStyle) {
    this.vizStyle = s;
    this.spots.setStyle(s);
    this.buildHex(true, false);
  }

  /** World map on/off. Leaving the replay morphs back to the flat map when that is the chosen view. */
  setWorldMode(on: boolean) {
    this.worldMode = on;
    this.applyLook();
    this.applyVisibility();
  }

  /** Back to the world map from a replay: the chosen view, then the home framing. */
  async enterWorld() {
    this.stopReplay();
    this.setWorldMode(true);
    const flat = this.mapView === "flat";
    await this.morphTo(flat ? "2d" : "3d", flat ? 1.4 : 0);
    if (this.worldMode) this.flyHome(flat ? 0.8 : 2);
  }

  private camHeight() {
    return this.viewer.camera.positionCartographic.height;
  }

  /** Comparable "height" in 2D too, where zoom is the frustum width rather than the camera height. */
  private zoomHeight() {
    if (!this.is2D) return this.camHeight();
    const f = this.viewer.camera.frustum as { right?: number; left?: number };
    return ((f.right ?? 0) - (f.left ?? 0)) / 1.15;
  }

  private hexResFor(h: number) {
    return this.vizStyle === "cells" ? cellResForHeight(h) : resForHeight(h);
  }

  private applyVisibility() {
    const h = this.zoomHeight(), globe = this.mapView === "globe";
    this.spots.setVisible(this.worldMode && globe && this.show.hex);
    this.basins.setVisible(this.worldMode);
    const was = [this.pins.show, this.pinLabels.show];
    this.pins.show = this.worldMode && this.show.pins && h < 4.5e6;
    this.pinLabels.show = this.worldMode && h < 9e6;
    this.clusters.show = this.pins.show;
    // single floods on top: the cells step back to a faint backdrop
    this.spots.setDim(this.pins.show && globe);
    if (was[0] !== this.pins.show || was[1] !== this.pinLabels.show) { this.clusterDirty = true; this.wake(); }
  }

  private onCamera() {
    const res = this.hexResFor(this.zoomHeight());
    if (res !== this.hexRes) this.buildHex(false, false);
    this.applyVisibility();
  }

  private buildHex(force: boolean, dataChanged: boolean) {
    if (this.mapView !== "globe") { this.hexRes = -1; this.hexCells.clear(); return; }
    const res = this.hexResFor(this.zoomHeight());
    if (!force && res === this.hexRes) return;
    this.hexRes = res;
    const cells = aggregateHex(this.events, this.metric, res);
    this.hexCells = new Map(cells.map((c) => [c.cell, c]));
    this.spots.update(this.events, this.metric, cells, res, this.selectedCell, dataChanged);
    this.applyVisibility();
  }

  private buildPins() {
    const C = this.C;
    this.pins.removeAll();
    this.pinLabels.removeAll();
    this.labelOf = [];
    this.eventIndex = new Map(this.events.map((e, i) => [e.id, i]));
    for (const [i, e] of this.events.entries()) {
      const size = 5 + Math.min(9, Math.log10(1 + (e.deaths ?? 0)) * 2.2);
      this.pins.add({
        id: "ev:" + e.id,
        position: C.Cartesian3.fromDegrees(e.lon, e.lat, 50),
        pixelSize: size,
        color: e.detectedOnly ? C.Color.fromCssColorString("#c084fc") : C.Color.fromCssColorString(CAUSES[e.cause].color),
        outlineColor: C.Color.fromCssColorString(this.mapView === "flat" ? "#ffffff" : "#020617"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      if (e.landmark) {
        this.labelOf.push(i);
        this.pinLabels.add({
          show: false,
          id: "ev:" + e.id,
          position: C.Cartesian3.fromDegrees(e.lon, e.lat, 50),
          text: `${e.name} · ${e.year}`,
          font: "600 12px Inter, sans-serif",
          fillColor: C.Color.WHITE,
          showBackground: true,
          backgroundColor: C.Color.fromCssColorString("rgba(6,11,19,0.78)"),
          backgroundPadding: new C.Cartesian2(7, 4),
          pixelOffset: new C.Cartesian2(10, -10),
          horizontalOrigin: C.HorizontalOrigin.LEFT,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: new C.NearFarScalar(1.5e6, 1, 9e6, 0.75),
        });
      }
    }
    this.markSelected(this.selectedEvent, true);
    this.applyVisibility();
    this.recluster();
  }

  /** The selected flood keeps its own pin (never folded into a bubble), ringed. */
  setSelectedEvent(id: string | null) {
    if (id === this.selectedEvent) return;
    this.markSelected(this.selectedEvent, false);
    this.selectedEvent = id;
    this.markSelected(id, true);
    this.clusterDirty = true;
    this.wake();
  }

  private markSelected(id: string | null, on: boolean) {
    const i = id ? this.eventIndex.get(id) : undefined;
    if (i == null || i >= this.pins.length) return;
    const p = this.pins.get(i), flat = this.mapView === "flat";
    p.outlineColor = this.C.Color.fromCssColorString(on ? (flat ? "#0f172a" : "#ffffff") : flat ? "#ffffff" : "#020617");
    p.outlineWidth = on ? 3 : 1.5;
  }

  // ---------------------------------------------------------------- pins: bubbles and labels
  /**
   * Re-group the pins for the current view. Pins closer than CLUSTER_PX on screen merge into one
   * bubble with a count, at the deadliest flood of the group; and only the deadliest landmark
   * floods whose names fit in the clear area without overlapping each other are labelled.
   */
  private recluster() {
    const C = this.C, scene = this.viewer.scene, cam = this.viewer.camera;
    this.lastCluster = performance.now();
    this.clusterDirty = false;
    C.Matrix4.clone(cam.viewMatrix, this.clusterView);
    this.clusterZoom = this.zoomHeight();
    this.clusters.removeAll();
    this.clusterIds.clear();
    const pinsOn = this.pins.show, labelsOn = this.pinLabels.show;
    for (let i = 0; i < this.pins.length; i++) this.pins.get(i).show = false;
    for (let k = 0; k < this.pinLabels.length; k++) this.pinLabels.get(k).show = false;
    if ((!pinsOn && !labelsOn) || !this.events.length) return;

    // which floods are on screen, and where (far side of the globe and off-screen ones skipped)
    const W = scene.canvas.clientWidth, H = scene.canvas.clientHeight, M = 30, n = this.events.length;
    const occ = scene.mode === C.SceneMode.SCENE3D ? new C.EllipsoidalOccluder(C.Ellipsoid.WGS84, cam.positionWC) : null;
    const rect = cam.computeViewRectangle(C.Ellipsoid.WGS84);
    const xs = new Float64Array(n).fill(NaN), ys = new Float64Array(n);
    const win = new C.Cartesian2(), vis: number[] = [];
    // what a label must not cover: bubbles and pins, as [x0, y0, x1, y1, event index]
    const marks: number[][] = [];
    const mark = (i: number, r: number) => marks.push([xs[i] - r, ys[i] - r, xs[i] + r, ys[i] + r, i]);
    for (let i = 0; i < n; i++) {
      const e = this.events[i], pos = this.pins.get(i).position;
      if (rect && !inRect(rect, e.lon, e.lat)) continue;
      if (occ && !occ.isPointVisible(pos)) continue;
      if (!scene.cartesianToCanvasCoordinates(pos, win)) continue;
      if (win.x < -M || win.y < -M || win.x > W + M || win.y > H + M) continue;
      xs[i] = win.x; ys[i] = win.y;
      vis.push(i);
    }

    if (pinsOn) {
      // greedy: deadliest first; each pin joins the nearest group seed within reach, else seeds its own
      const rank = (i: number) => (this.events[i].deaths ?? 0) + Math.log10(1 + (this.events[i].affected ?? 0)) / 10;
      const order = vis.filter((i) => this.events[i].id !== this.selectedEvent).sort((a, b) => rank(b) - rank(a));
      const R = CLUSTER_PX, grid = new Map<number, number[]>(), groups = new Map<number, number[]>();
      const key = (gx: number, gy: number) => gx * 65536 + gy;
      for (const i of order) {
        const gx = Math.floor(xs[i] / R), gy = Math.floor(ys[i] / R);
        let best = -1, bd = R * R;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const sd of grid.get(key(gx + dx, gy + dy)) ?? []) {
            const d = (xs[sd] - xs[i]) ** 2 + (ys[sd] - ys[i]) ** 2;
            if (d <= bd) { bd = d; best = sd; }
          }
        }
        if (best >= 0) { groups.get(best)!.push(i); continue; }
        const k = key(gx, gy);
        const cellSeeds = grid.get(k);
        if (cellSeeds) cellSeeds.push(i); else grid.set(k, [i]);
        groups.set(i, []);
      }
      const light = this.mapView === "flat";
      let c = 0;
      for (const [seed, rest] of groups) {
        if (!rest.length) { const pin = this.pins.get(seed); pin.show = true; mark(seed, pin.pixelSize / 2 + 1); continue; }
        const id = "cl:" + c++;
        this.clusterIds.set(id, [seed, ...rest].map((i) => this.events[i].id));
        const img = this.bubble(rest.length + 1, light);
        mark(seed, img.size / 2);
        const b = this.clusters.add({ id, position: this.pins.get(seed).position, width: img.size, height: img.size, disableDepthTestDistance: Number.POSITIVE_INFINITY });
        b.setImage(img.key, img.canvas);
      }
      const sel = this.selectedEvent != null ? this.eventIndex.get(this.selectedEvent) : undefined;
      if (sel != null && !Number.isNaN(xs[sel])) { this.pins.get(sel).show = true; mark(sel, 8); }
    }

    if (labelsOn) {
      // name only floods the map is showing (a pin, or the flood a bubble sits on); with pins off, any on screen
      const a = this.h.safeArea?.() ?? { top: 0, right: 0, bottom: 0, left: 0 };
      const shown = new Set(marks.map((m) => m[4]));
      const cand: number[] = [];
      for (let k = 0; k < this.pinLabels.length; k++) {
        const i = this.labelOf[k];
        if (!Number.isNaN(xs[i]) && (!pinsOn || shown.has(i))) cand.push(k);
      }
      const deaths = (k: number) => this.events[this.labelOf[k]].deaths ?? 0;
      cand.sort((p, q) => deaths(q) - deaths(p));
      const boxes: number[][] = [];
      const hits = (b: number[], x0: number, y0: number, x1: number, y1: number, pad: number) => x0 < b[2] + pad && x1 + pad > b[0] && y0 < b[3] + pad && y1 + pad > b[1];
      for (const k of cand) {
        if (boxes.length >= MAX_LABELS) break;
        const l = this.pinLabels.get(k), i = this.labelOf[k], tw = l.text.length * 6.9;
        // try right-above, right-below, left-above, left-below of the pin; prefer a spot clear of other bubbles too
        let pick: number[] | null = null, fallback: number[] | null = null;
        for (const [sx, sy] of LABEL_SPOTS) {
          // the label's box on screen: 12 px text 10 px off the pin, 7/4 px padding
          const x0 = sx > 0 ? xs[i] + 3 : xs[i] - 17 - tw, x1 = sx > 0 ? xs[i] + 17 + tw : xs[i] - 3;
          const y0 = sy < 0 ? ys[i] - 26 : ys[i] + 2, y1 = y0 + 24;
          if (x0 < a.left || x1 > W - a.right || y0 < a.top || y1 > H - a.bottom) continue;
          if (boxes.some((b) => hits(b, x0, y0, x1, y1, 5))) continue;
          const spot = [sx, sy, x0, y0, x1, y1];
          if (marks.some((m) => m[4] !== i && hits(m, x0, y0, x1, y1, 1))) { fallback ??= spot; continue; }
          pick = spot;
          break;
        }
        pick ??= fallback;
        if (!pick) continue;
        const [sx, sy, x0, y0, x1, y1] = pick;
        l.horizontalOrigin = sx > 0 ? C.HorizontalOrigin.LEFT : C.HorizontalOrigin.RIGHT;
        l.pixelOffset = new C.Cartesian2(sx * 10, sy < 0 ? -10 : 18);
        boxes.push([x0, y0, x1, y1]);
        l.show = true;
      }
    }
    scene.requestRender();
  }

  /** A round count badge, drawn once per count and theme. */
  private bubble(n: number, light: boolean) {
    const text = n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
    const key = `iwmi-cluster-${text}-${light ? "l" : "d"}`;
    let b = this.bubbles.get(key);
    if (b) return b;
    const size = Math.round(20 + 6 * Math.log10(n)), dpr = 2, r = size / 2;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size * dpr;
    const g = canvas.getContext("2d")!;
    g.scale(dpr, dpr);
    g.beginPath();
    g.arc(r, r, r - 1.5, 0, Math.PI * 2);
    g.fillStyle = light ? "rgba(255,255,255,0.96)" : "rgba(6,11,19,0.9)";
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = light ? "#13616f" : "#22d3ee";
    g.stroke();
    g.fillStyle = light ? "#0f3d47" : "#e6fbff";
    g.font = `700 ${size < 26 ? 11 : 12}px Inter, system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, r, r + 0.5);
    b = { key, canvas, size };
    this.bubbles.set(key, b);
    return b;
  }

  /** Clicking a bubble whose floods sit apart: zoom in until they separate. */
  private zoomInto(evs: FloodEvent[]) {
    const lons = evs.map((e) => e.lon), lats = evs.map((e) => e.lat);
    const spread = Math.max(Math.max(...lons) - Math.min(...lons), Math.max(...lats) - Math.min(...lats));
    if (spread < 0.02) return; // all at one spot (often a district's centre): zooming never splits them
    const lon = (Math.max(...lons) + Math.min(...lons)) / 2, lat = (Math.max(...lats) + Math.min(...lats)) / 2;
    if (this.is2D) {
      const widthDeg = (this.zoomHeight() * 1.15) / M_PER_DEG;
      return this.fly({ destination: this.view2D(lon, lat, Math.max(0.3, widthDeg * 0.4)), duration: 1 });
    }
    if (this.viewer.scene.mode !== this.C.SceneMode.SCENE3D) return;
    const h = Math.max(2e4, this.camHeight() * 0.4);
    this.flyToPoint(lon, lat, h / Math.sin(this.C.Math.toRadians(55)), 55, 1);
  }

  // ---------------------------------------------------------------- picking
  private pickId(pos: InstanceType<CesiumNS["Cartesian2"]>): string | null {
    const scene = this.viewer.scene;
    const p = scene.pick(pos) as { id?: unknown } | undefined;
    if (p && typeof p.id === "string") {
      if (!p.id.startsWith("basin:")) return p.id;
      // basins are clickable on the flat map; on the globe they are only the land under the cells
      if (this.mapView === "flat") return this.worldMode ? "b:" + p.id.split(":")[1] : null;
    }
    // thin beams and the heat glow are hard to hit: fall back to the hotspot cell under the cursor
    if (!this.worldMode || this.mapView !== "globe" || !this.show.hex || !this.hexCells.size) return null;
    const ray = this.viewer.camera.getPickRay(pos);
    const hit = ray && scene.globe.pick(ray, scene);
    if (!hit) return null;
    const g = this.C.Cartographic.fromCartesian(hit);
    const cell = latLngToCell(this.C.Math.toDegrees(g.latitude), this.C.Math.toDegrees(g.longitude), this.hexRes);
    return this.hexCells.has(cell) ? "hex:" + cell : null;
  }

  private click(pos: InstanceType<CesiumNS["Cartesian2"]>) {
    const id = this.pickId(pos);
    if (!id) return this.h.onPickNothing();
    if (id.startsWith("b:")) {
      const idx = Number(id.slice(2)), b = this.basins.basin(idx);
      if (b) this.h.onPickHex(id, this.basinAgg.get(idx)?.ids ?? [], basinName(b));
    } else if (id.startsWith("hex:")) {
      const c = this.hexCells.get(id.slice(4));
      if (c) { this.h.onPickHex(c.cell, c.ids); this.centreOn(c.lon, c.lat); }
    } else if (id.startsWith("cl:")) {
      const ids = this.clusterIds.get(id) ?? [];
      const evs = ids.map((i) => this.byId.get(i)!).filter(Boolean);
      if (!evs.length) return;
      this.h.onPickHex(`cl:${ids[0]}:${ids.length}`, ids);
      this.zoomInto(evs);
    } else if (id.startsWith("ev:")) this.h.onPickEvent(id.slice(3));
  }

  /** What is under the cursor, for the tooltip, found on the CPU where it can be (a GPU pick redraws the scene). */
  private hoverId(pos: InstanceType<CesiumNS["Cartesian2"]>): string | null {
    if (this.mapView !== "flat" || !this.is2D) return this.pickId(pos);
    const scene = this.viewer.scene;
    if (this.pins.show) {
      // the nearest flood dot or count bubble within a few pixels
      let best = 9, hit: string | null = null;
      const win = new this.C.Cartesian2();
      for (let i = 0; i < this.clusters.length; i++) {
        const b = this.clusters.get(i);
        if (!scene.cartesianToCanvasCoordinates(b.position, win)) continue;
        const d = Math.hypot(win.x - pos.x, win.y - pos.y) - (b.width ?? 20) / 2;
        if (d < best) { best = d; hit = b.id as string; }
      }
      for (let i = 0; i < this.pins.length; i++) {
        const p = this.pins.get(i);
        if (!p.show || !scene.cartesianToCanvasCoordinates(p.position, win)) continue;
        const d = Math.hypot(win.x - pos.x, win.y - pos.y) - p.pixelSize / 2;
        if (d < best) { best = d; hit = p.id as string; }
      }
      if (hit) return hit;
    }
    const at = this.viewer.camera.pickEllipsoid(pos);
    if (!at) return null;
    const g = this.C.Cartographic.fromCartesian(at);
    const i = basinAt(this.C.Math.toDegrees(g.longitude), this.C.Math.toDegrees(g.latitude), this.basins.all);
    return i >= 0 ? "b:" + i : null;
  }

  private hover(pos: InstanceType<CesiumNS["Cartesian2"]>) {
    if (!this.worldMode) return this.h.onHover(null);
    const id = this.hoverId(pos);
    if (!id) return this.h.onHover(null);
    if (id.startsWith("b:")) {
      const idx = Number(id.slice(2)), b = this.basins.basin(idx);
      if (!b) return this.h.onHover(null);
      const evs = (this.basinAgg.get(idx)?.ids ?? []).map((i) => this.byId.get(i)!).filter(Boolean);
      const deaths = evs.reduce((a, e) => a + (e.deaths ?? 0), 0);
      const yrs = evs.map((e) => e.year);
      this.h.onHover({
        x: pos.x, y: pos.y,
        html: `<b>${esc(basinName(b))}</b><br/>${b.km2.toLocaleString("en")} km²<br/>${evs.length ? `${evs.length} flood${evs.length === 1 ? "" : "s"} · ${Math.min(...yrs)}–${Math.max(...yrs)}<br/>${deaths.toLocaleString("en")} deaths recorded<br/><span class="mute">Click for the list</span>` : '<span class="mute">No floods in the current filters</span>'}`,
      });
    } else if (id.startsWith("hex:") || id.startsWith("cl:")) {
      const ids = id.startsWith("cl:") ? this.clusterIds.get(id) : this.hexCells.get(id.slice(4))?.ids;
      if (!ids) return this.h.onHover(null);
      const evs = ids.map((i) => this.byId.get(i)!).filter(Boolean);
      if (!evs.length) return this.h.onHover(null);
      const deaths = evs.reduce((a, e) => a + (e.deaths ?? 0), 0);
      const yrs = evs.map((e) => e.year);
      const top = [...evs].sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0))[0];
      this.h.onHover({
        x: pos.x, y: pos.y,
        html: `<b>${evs.length} flood${evs.length === 1 ? "" : "s"}</b> · ${Math.min(...yrs)}–${Math.max(...yrs)}<br/>${deaths.toLocaleString("en")} deaths recorded<br/><span class="mute">Largest: ${esc(top?.name || top?.country)} ${top?.year ?? ""}</span><br/><span class="mute">Click for the list</span>`,
      });
    } else if (id.startsWith("ev:")) {
      const e = this.byId.get(id.slice(3));
      if (!e) return this.h.onHover(null);
      this.h.onHover({
        x: pos.x, y: pos.y,
        html: `<b>${esc(e.name || `${CAUSES[e.cause].name}, ${e.country}`)}</b><br/>${esc(e.country)} · ${esc(e.start)}<br/>${e.deaths != null || e.affected != null ? `${e.deaths != null ? e.deaths.toLocaleString("en") : "?"} deaths · ${e.affected != null ? e.affected.toLocaleString("en") : "?"} affected` : "No impact figures"}${e.detectedOnly ? '<br/><span style="color:#c084fc">Not in impact databases</span>' : ""}`,
      });
    }
  }

  // ---------------------------------------------------------------- camera
  /** Height at which the whole globe fits the clear area between the panels. */
  private homeHeight() {
    const { W, H, tanY, a } = this.viewGeometry();
    const fit = 0.5 * Math.min(W - a.left - a.right, H - a.top - a.bottom) * 0.9; // globe radius on screen, px
    const t = (Math.max(120, fit) * tanY) / (H / 2);
    return Math.min(3.2e7, Math.max(8e6, R_EARTH / Math.sin(Math.atan(t)) - R_EARTH));
  }

  private viewGeometry() {
    const canvas = this.viewer.scene.canvas;
    const W = Math.max(1, canvas.clientWidth), H = Math.max(1, canvas.clientHeight);
    const fovy = (this.viewer.camera.frustum as { fovy?: number }).fovy ?? 1;
    const raw = this.h.safeArea?.() ?? { top: 0, right: 0, bottom: 0, left: 0 };
    // never let the panels squeeze the clear area to nothing
    const a = { ...raw };
    if (W - a.left - a.right < W * 0.35) a.left = a.right = 0;
    if (H - a.top - a.bottom < H * 0.35) a.top = a.bottom = 0;
    return { W, H, tanY: Math.tan(fovy / 2), a };
  }

  /**
   * North-up orientation at `pos` that puts Earth's centre in the middle of the clear
   * area (not the middle of the window, which is partly covered by the panels).
   */
  private centredOrientation(pos: Cartesian3) {
    const V = this.C.Cartesian3;
    return this.aimAt(pos, V.negate(V.normalize(pos, new V()), new V()), V.UNIT_Z);
  }

  /**
   * Orientation at `pos` that puts whatever lies along `toTarget` in the middle of the
   * clear area (between the panels and the timeline), with `upHint` pointing up on screen.
   */
  private aimAt(pos: Cartesian3, toTarget: Cartesian3, upHint: Cartesian3) {
    const C = this.C, V = C.Cartesian3;
    const { H, tanY, a } = this.viewGeometry();
    const d0 = V.normalize(toTarget, new V());
    let u0 = V.subtract(upHint, V.multiplyByScalar(d0, V.dot(upHint, d0), new V()), new V());
    if (V.magnitude(u0) < 1e-6) u0 = V.cross(d0, V.UNIT_X, new V()); // looking straight along the hint
    V.normalize(u0, u0);
    const r0 = V.cross(d0, u0, new V());
    // the screen ray through the clear area's centre, in view-plane units (x right, y up)
    const s = tanY / (H / 2);
    const x = ((a.left - a.right) / 2) * s, y = ((a.bottom - a.top) / 2) * s;
    const ray = V.normalize(V.add(V.add(V.multiplyByScalar(r0, x, new V()), V.multiplyByScalar(u0, y, new V()), new V()), d0, new V()), new V());
    // rotate the frame so that this ray points at the target
    const axis = V.cross(ray, d0, new V());
    const angle = Math.acos(Math.min(1, Math.max(-1, V.dot(ray, d0))));
    if (V.magnitude(axis) < 1e-9 || angle < 1e-9) return { direction: d0, up: u0 };
    const m = C.Matrix3.fromQuaternion(C.Quaternion.fromAxisAngle(V.normalize(axis, axis), angle));
    return { direction: C.Matrix3.multiplyByVector(m, d0, new V()), up: C.Matrix3.multiplyByVector(m, u0, new V()) };
  }

  /** Fly to look at a ground point from `range` metres away, tilted, with the point in the clear area's centre. */
  private flyToPoint(lon: number, lat: number, range: number, pitchDeg: number, duration: number) {
    const C = this.C, V = C.Cartesian3;
    const target = V.fromDegrees(lon, lat, 0);
    const p = C.Math.toRadians(-Math.abs(pitchDeg));
    // camera south of the target (north stays up), raised by the pitch angle
    const local = new V(0, -range * Math.cos(p), -range * Math.sin(p));
    const pos = C.Matrix4.multiplyByPoint(C.Transforms.eastNorthUpToFixedFrame(target), local, new V());
    const o = this.aimAt(pos, V.subtract(target, pos, new V()), V.normalize(target, new V()));
    this.fly({ destination: pos, orientation: this.toHpr(pos, o.direction, o.up), duration });
  }

  /** Bring a clicked hotspot to the centre without changing how far out the camera is. */
  private centreOn(lon: number, lat: number) {
    if (this.viewer.scene.mode !== this.C.SceneMode.SCENE3D) return;
    const h = this.camHeight();
    if (h > 3e6) {
      const pos = this.C.Cartesian3.fromDegrees(lon, lat, h);
      const o = this.centredOrientation(pos);
      this.fly({ destination: pos, orientation: this.toHpr(pos, o.direction, o.up), duration: 1.2 });
    } else this.flyToPoint(lon, lat, h / Math.sin(this.C.Math.toRadians(55)), 55, 1.2);
  }

  /**
   * Heading/pitch/roll for an exact direction+up at `pos`. Cesium's own conversion treats
   * any view within ~2.5° of straight down as exactly straight down, which loses the small
   * tilt that centres the globe, so convert via quaternions instead.
   */
  private toHpr(pos: Cartesian3, dir: Cartesian3, up: Cartesian3) {
    const C = this.C, V = C.Cartesian3;
    const inv = C.Matrix4.inverseTransformation(C.Transforms.eastNorthUpToFixedFrame(pos), new C.Matrix4());
    const d = V.normalize(C.Matrix4.multiplyByPointAsVector(inv, dir, new V()), new V());
    const u = V.normalize(C.Matrix4.multiplyByPointAsVector(inv, up, new V()), new V());
    const c1 = V.cross(u, d, new V());
    const m = new C.Matrix3(d.x, c1.x, u.x, d.y, c1.y, u.y, d.z, c1.z, u.z);
    const hpr = C.HeadingPitchRoll.fromQuaternion(C.Quaternion.fromRotationMatrix(m));
    hpr.heading += Math.PI / 2; // Camera.setView subtracts this again
    return hpr;
  }

  /**
   * Cesium's mouse zoom reads camera.heading/pitch/roll before each step and writes them
   * back after it. Near straight-down those getters are lossy (heading is taken from the
   * up vector), so every wheel step turned a small tilt into a tilt towards the top of the
   * screen and the globe slid down. Exact getters make that round trip lossless.
   */
  private exactOrientationGetters() {
    const cam = this.viewer.camera, C = this.C;
    const hpr = () => this.toHpr(cam.positionWC, cam.directionWC, cam.upWC);
    const proto = Object.getPrototypeOf(cam);
    const is3D = () => this.viewer.scene.mode === C.SceneMode.SCENE3D;
    // 2D and the morph keep Cesium's own getters, which their camera code relies on
    const def = (name: "heading" | "pitch" | "roll", f: () => number) => {
      const orig = Object.getOwnPropertyDescriptor(proto, name)!.get!;
      Object.defineProperty(cam, name, { get: () => (is3D() ? f() : orig.call(cam)), configurable: true });
    };
    def("heading", () => C.Math.zeroToTwoPi(hpr().heading));
    def("pitch", () => hpr().pitch);
    def("roll", () => hpr().roll);
  }

  /**
   * 2D: camera centre and frustum width (m) that put [lon, lat] in the middle of the clear
   * area with `widthDeg` degrees across the whole window.
   */
  private view2D(lon: number, lat: number, widthDeg: number) {
    const { W, H, a } = this.viewGeometry();
    const s = widthDeg / W; // degrees per pixel
    const dx = W / 2 - (a.left + (W - a.left - a.right) / 2), dy = H / 2 - (a.top + (H - a.top - a.bottom) / 2);
    return this.C.Cartesian3.fromDegrees(lon + dx * s, Math.max(-85, Math.min(85, lat - dy * s)), widthDeg * M_PER_DEG);
  }

  /** 2D: the whole world map fitted into the clear area. */
  private home2D() {
    const { W, H, a } = this.viewGeometry();
    const cw = Math.max(200, W - a.left - a.right), ch = Math.max(150, H - a.top - a.bottom);
    const s = Math.max((WORLD.e - WORLD.w) / cw, (WORLD.n - WORLD.s) / ch) * 1.04;
    return this.view2D((WORLD.w + WORLD.e) / 2, (WORLD.s + WORLD.n) / 2, s * W);
  }

  private homeView() {
    const destination = this.C.Cartesian3.fromDegrees(HOME.lon, HOME.lat, this.homeHeight());
    const o = this.centredOrientation(destination);
    return { destination, orientation: this.toHpr(destination, o.direction, o.up) };
  }

  /** While zooming out, blend the camera towards upright-and-centred, fully there by the home height. */
  private levelOnZoomOut() {
    const h = this.camHeight(), prev = this.prevHeight;
    this.prevHeight = h;
    const cam = this.viewer.camera, C = this.C;
    if (this.viewer.scene.mode !== C.SceneMode.SCENE3D) return;
    if (this.flying || !this.worldMode || h <= prev || prev < LEVEL_FROM || !C.Matrix4.equals(cam.transform, C.Matrix4.IDENTITY)) return;
    const target = this.centredOrientation(cam.positionWC);
    const homeH = this.homeHeight();
    const k = Math.min(1, (h - prev) / Math.max(homeH - prev, prev * 0.3));
    if (C.Cartesian3.dot(cam.directionWC, target.direction) > 0.999999 && C.Cartesian3.dot(cam.upWC, target.up) > 0.999999) return;
    const q0 = frameQuat(C, cam.directionWC, cam.upWC), q1 = frameQuat(C, target.direction, target.up);
    const m = C.Matrix3.fromQuaternion(C.Quaternion.slerp(q0, q1, k, new C.Quaternion()));
    // set the vectors directly: setView's direction/up path snaps near-nadir views (see toHpr)
    C.Matrix3.getColumn(m, 0, cam.direction);
    C.Matrix3.getColumn(m, 1, cam.up);
    C.Matrix3.getColumn(m, 2, cam.right);
  }

  private fly(opts: Omit<Parameters<Viewer["camera"]["flyTo"]>[0], "complete" | "cancel">) {
    this.flying = true;
    const done = () => { this.flying = false; this.prevHeight = this.camHeight(); };
    this.viewer.camera.flyTo({ ...opts, complete: done, cancel: done });
  }

  flyHome(duration = 2) {
    if (this.is2D) {
      const destination = this.home2D();
      if (duration <= 0) this.viewer.camera.setView({ destination });
      else this.fly({ destination, duration });
      return;
    }
    if (this.viewer.scene.mode !== this.C.SceneMode.SCENE3D) return;
    const home = this.homeView();
    this.fly({ destination: home.destination, orientation: home.orientation, duration });
  }

  /** Re-centre button: the default globe view, or the replay's starting view. */
  recenter() {
    if (!this.worldMode && this.replay) this.replay.flyTo(1.6);
    else this.flyHome(1.4);
  }

  /** Country picker: frame a lon/lat box in the clear map area. */
  flyToBox(b: { w: number; s: number; e: number; n: number }) {
    const cx = (b.w + b.e) / 2, cy = (b.s + b.n) / 2;
    if (this.is2D) {
      const { W, H, a } = this.viewGeometry();
      const cw = Math.max(200, W - a.left - a.right), ch = Math.max(150, H - a.top - a.bottom);
      const s = Math.max(Math.max(4, b.e - b.w) / cw, Math.max(3, b.n - b.s) / ch) * 1.5; // degrees per pixel, with a margin
      return this.fly({ destination: this.view2D(cx, cy, Math.min(360, s * W)), duration: 1.4 });
    }
    if (this.viewer.scene.mode !== this.C.SceneMode.SCENE3D) return;
    const spanKm = Math.max((b.e - b.w) * 111 * Math.cos((cy * Math.PI) / 180), (b.n - b.s) * 111, 400);
    const pos = this.C.Cartesian3.fromDegrees(cx, cy, Math.min(1.2e7, spanKm * 1000 * 2.2));
    const o = this.centredOrientation(pos);
    this.fly({ destination: pos, orientation: this.toHpr(pos, o.direction, o.up), duration: 1.6 });
  }

  /** Selecting a flood: fly in so it sits in the middle of the clear map area. */
  flyToEvent(e: FloodEvent) {
    if (this.is2D) return this.fly({ destination: this.view2D(e.lon, e.lat, 40), duration: 1.6 });
    this.flyToPoint(e.lon, e.lat, 1.6e6, 55, 2);
  }

  // ---------------------------------------------------------------- replay
  async startReplay(cfg: SceneConfig, exag: number, peakRise: number, footprint: Footprint | null = null): Promise<FloodReplay> {
    this.stopReplay();
    this.setWorldMode(false);
    await this.morphTo("3d", this.is2D ? 1.2 : 0);
    const r = new FloodReplay(this.C, this.viewer, cfg);
    this.replay = r;
    r.flyTo();
    await r.init(exag, peakRise, footprint);
    return r;
  }

  stopReplay() {
    this.replay?.destroy();
    this.replay = null;
  }

  tick(t: number) {
    this.replay?.tick(t);
    if (this.worldMode) this.spots.tick(t);
  }

  /** Keep drawing for the next ms (after any change the map should show). */
  wake(ms = 700) {
    if (this.viewer.isDestroyed()) return;
    this.awakeUntil = Math.max(this.awakeUntil, performance.now() + ms);
    this.viewer.scene.requestRender();
  }

  private awakeUntil = 0;
  private pulseTimer = 0;
  private onResize = () => this.wake();

  /** After each frame: draw the next one only while something moves. The replay (animated water), a morph,
   *  a layer still building and the moments after a change get every frame; the pulse rings ~15 fps. */
  private keepRendering() {
    const scene = this.viewer.scene;
    if (performance.now() < this.awakeUntil || this.replay || scene.mode === this.C.SceneMode.MORPHING || this.building()) {
      scene.requestRender();
    } else if (this.worldMode && this.spots.animating && !this.pulseTimer) {
      this.pulseTimer = window.setTimeout(() => { this.pulseTimer = 0; if (!this.viewer.isDestroyed()) scene.requestRender(); }, 66);
    }
  }

  /** Is a primitive still being built (in a web worker)? Its first frame needs a render to appear. */
  private building() {
    const P = this.viewer.scene.primitives;
    for (let i = 0; i < P.length; i++) {
      const p = P.get(i) as { ready?: boolean; show?: boolean };
      if (p.ready === false && p.show !== false) return true;
    }
    return false;
  }

  destroy() {
    window.removeEventListener("resize", this.onResize);
    if (this.pulseTimer) clearTimeout(this.pulseTimer);
    this.handler.destroy();
    this.bubbles.clear();
    this.spots.destroy();
    this.basins.destroy();
    this.stopReplay();
    if (!this.viewer.isDestroyed()) this.viewer.destroy();
  }
}

/** Is lon/lat (degrees) inside a view rectangle (radians), with a small margin? Handles the antimeridian. */
function inRect(r: { west: number; south: number; east: number; north: number }, lon: number, lat: number) {
  const x = (lon * Math.PI) / 180, y = (lat * Math.PI) / 180, m = 0.02;
  if (y < r.south - m || y > r.north + m) return false;
  return r.west <= r.east ? x >= r.west - m && x <= r.east + m : x >= r.west - m || x <= r.east + m;
}

/** Rotation (as a quaternion) of the camera frame with these direction and up vectors. */
function frameQuat(C: CesiumNS, dir: Cartesian3, up: Cartesian3) {
  const V = C.Cartesian3;
  const d = V.normalize(dir, new V());
  const u = V.normalize(V.subtract(up, V.multiplyByScalar(d, V.dot(up, d), new V()), new V()), new V());
  const r = V.cross(d, u, new V());
  const m = new C.Matrix3(d.x, u.x, r.x, d.y, u.y, r.y, d.z, u.z, r.z);
  return C.Quaternion.fromRotationMatrix(m);
}
