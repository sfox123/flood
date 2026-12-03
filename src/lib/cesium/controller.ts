// Owns the Cesium viewer. React components talk to the globe only through
// this class, which keeps the imperative 3D code out of the render cycle.
import type { Viewer, ImageryLayer, Primitive, PointPrimitiveCollection, LabelCollection, ScreenSpaceEventHandler } from "cesium";
import type { CesiumNS } from "./loader";
import type { FloodEvent, Metric } from "../types";
import type { BasemapId } from "../constants";
import { CAUSES } from "../constants";
import { basemapProvider, gibsDate, gibsProvider, labelsProvider } from "./imagery";
import { makeFreeTerrain } from "./terrain";
import { aggregateHex, HEX_MAX_HEIGHT, ramp, resForHeight, type HexCell } from "./hex";
import { FloodReplay } from "./floodReplay";
import type { SceneConfig } from "./scenes";

export interface GlobeHandlers {
  onPickHex(cell: string, ids: string[]): void;
  onPickEvent(id: string): void;
  onPickNothing(): void;
  onHover(info: { x: number; y: number; html: string } | null): void;
  onStatus(msg: string): void;
}

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const HOME = { lon: 35, lat: 12, h: 2.1e7 };

export class GlobeController {
  readonly C: CesiumNS;
  readonly viewer: Viewer;
  private h: GlobeHandlers;
  private base: ImageryLayer;
  private labels: ImageryLayer | null = null;
  private compare: ImageryLayer | null = null;
  private compareDate = "";
  private hexPrim: Primitive | null = null;
  private hexCells = new Map<string, HexCell>();
  private hexRes = -1;
  private pins: PointPrimitiveCollection;
  private pinLabels: LabelCollection;
  private handler: ScreenSpaceEventHandler;
  private events: FloodEvent[] = [];
  private byId = new Map<string, FloodEvent>();
  private metric: Metric = "count";
  private selectedCell: string | null = null;
  private show = { hex: true, pins: true };
  private worldMode = true;
  private terrainFailed = false;
  replay: FloodReplay | null = null;

  constructor(C: CesiumNS, container: HTMLElement, handlers: GlobeHandlers, ionToken?: string) {
    this.C = C;
    this.h = handlers;
    C.Ion.defaultAccessToken = ionToken || "";
    this.base = new C.ImageryLayer(basemapProvider(C, "esri"));
    this.viewer = new C.Viewer(container, {
      baseLayer: this.base,
      terrainProvider: makeFreeTerrain(C, () => this.terrainError()),
      animation: false, timeline: false, geocoder: false, homeButton: false, sceneModePicker: false,
      baseLayerPicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false,
      selectionIndicator: false, requestRenderMode: false,
    });
    const v = this.viewer, scene = v.scene;
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.showGroundAtmosphere = true;
    scene.globe.enableLighting = false;
    scene.fog.enabled = true;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    scene.backgroundColor = C.Color.fromCssColorString("#060b13");
    v.creditDisplay.addStaticCredit(new C.Credit("Terrain: AWS Terrain Tiles (Mapzen)"));
    this.watchImagery(this.base);

    this.pins = scene.primitives.add(new C.PointPrimitiveCollection()) as PointPrimitiveCollection;
    this.pinLabels = scene.primitives.add(new C.LabelCollection()) as LabelCollection;

    v.camera.setView({ destination: C.Cartesian3.fromDegrees(HOME.lon, HOME.lat, HOME.h) });
    v.camera.percentageChanged = 0.15;
    v.camera.changed.addEventListener(() => this.onCamera());
    // hide pins and labels on the far side of the globe (they ignore depth so terrain never buries them)
    let lastOcc = 0;
    scene.preRender.addEventListener(() => {
      const now = performance.now();
      if (now - lastOcc < 120 || (!this.pins.show && !this.pinLabels.show)) return;
      lastOcc = now;
      const occ = new C.EllipsoidalOccluder(C.Ellipsoid.WGS84, v.camera.positionWC);
      for (let i = 0; i < this.pins.length; i++) { const p = this.pins.get(i); p.show = occ.isPointVisible(p.position); }
      for (let i = 0; i < this.pinLabels.length; i++) { const l = this.pinLabels.get(i); l.show = occ.isPointVisible(l.position); }
    });

    this.handler = new C.ScreenSpaceEventHandler(scene.canvas);
    this.handler.setInputAction((e: { position: InstanceType<CesiumNS["Cartesian2"]> }) => this.click(e.position), C.ScreenSpaceEventType.LEFT_CLICK);
    let last = 0;
    this.handler.setInputAction((e: { endPosition: InstanceType<CesiumNS["Cartesian2"]> }) => {
      const now = performance.now();
      if (now - last < 60) return;
      last = now;
      this.hover(e.endPosition);
    }, C.ScreenSpaceEventType.MOUSE_MOVE);

    if (ionToken) void this.setTerrain(ionToken);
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
    const layers = this.viewer.imageryLayers;
    if (on && !this.labels) this.labels = layers.addImageryProvider(labelsProvider(this.C));
    else if (!on && this.labels) { layers.remove(this.labels, true); this.labels = null; }
    if (this.labels) layers.raiseToTop(this.labels);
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

  async setTerrain(ionToken?: string): Promise<boolean> {
    const C = this.C;
    if (ionToken) {
      try {
        C.Ion.defaultAccessToken = ionToken;
        this.viewer.terrainProvider = await C.createWorldTerrainAsync();
        return true;
      } catch {
        this.h.onStatus("That Cesium ion token did not work. Using the free AWS terrain instead.");
      }
    }
    this.viewer.terrainProvider = makeFreeTerrain(C, () => this.terrainError());
    return !ionToken;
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
    this.buildHex(true);
    this.buildPins();
  }

  setLayerVisibility(v: { hex: boolean; pins: boolean }) {
    this.show = v;
    this.applyVisibility();
  }

  setWorldMode(on: boolean) {
    this.worldMode = on;
    this.applyVisibility();
  }

  private camHeight() {
    return this.viewer.camera.positionCartographic.height;
  }

  private applyVisibility() {
    const h = this.camHeight();
    if (this.hexPrim) this.hexPrim.show = this.worldMode && this.show.hex;
    this.pins.show = this.worldMode && this.show.pins && h < 4.5e6;
    this.pinLabels.show = this.worldMode && h < 9e6;
  }

  private onCamera() {
    const res = resForHeight(this.camHeight());
    if (res !== this.hexRes) this.buildHex(false);
    this.applyVisibility();
  }

  private buildHex(force: boolean) {
    const C = this.C;
    const res = resForHeight(this.camHeight());
    if (!force && res === this.hexRes) return;
    this.hexRes = res;
    const cells = aggregateHex(this.events, this.metric, res);
    this.hexCells = new Map(cells.map((c) => [c.cell, c]));
    const maxH = HEX_MAX_HEIGHT[res];
    const purple = this.metric === "detected";
    const instances = cells.map((c) => {
      const [r, g, b] = purple ? [0.66 + 0.3 * c.norm, 0.33 + 0.2 * c.norm, 0.97] : ramp(c.norm);
      const sel = c.cell === this.selectedCell;
      return new C.GeometryInstance({
        id: "hex:" + c.cell,
        geometry: new C.PolygonGeometry({
          polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(c.boundary.flat())),
          height: 0,
          extrudedHeight: maxH * (0.04 + 0.96 * c.norm),
          vertexFormat: C.PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        attributes: {
          color: C.ColorGeometryInstanceAttribute.fromColor(sel ? new C.Color(1, 1, 1, 0.95) : new C.Color(r, g, b, 0.82)),
        },
      });
    });
    const old = this.hexPrim;
    if (instances.length) {
      this.hexPrim = this.viewer.scene.primitives.add(new C.Primitive({
        geometryInstances: instances,
        appearance: new C.PerInstanceColorAppearance({ translucent: true, closed: true }),
        asynchronous: true,
      })) as Primitive;
    } else this.hexPrim = null;
    // swap once the new one is ready, to avoid a blank frame
    if (old) {
      const np = this.hexPrim;
      if (!np) this.viewer.scene.primitives.remove(old);
      else {
        const off = this.viewer.scene.postRender.addEventListener(() => {
          if (!np.ready && !np.isDestroyed()) return;
          off();
          if (!old.isDestroyed()) this.viewer.scene.primitives.remove(old);
        });
      }
    }
    this.applyVisibility();
  }

  private buildPins() {
    const C = this.C;
    this.pins.removeAll();
    this.pinLabels.removeAll();
    for (const e of this.events) {
      const size = 5 + Math.min(9, Math.log10(1 + (e.deaths ?? 0)) * 2.2);
      this.pins.add({
        id: "ev:" + e.id,
        position: C.Cartesian3.fromDegrees(e.lon, e.lat, 50),
        pixelSize: size,
        color: e.detectedOnly ? C.Color.fromCssColorString("#c084fc") : C.Color.fromCssColorString(CAUSES[e.cause].color),
        outlineColor: C.Color.fromCssColorString("#020617"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      if (e.landmark) {
        this.pinLabels.add({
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
    this.applyVisibility();
  }

  // ---------------------------------------------------------------- picking
  private pickId(pos: InstanceType<CesiumNS["Cartesian2"]>): string | null {
    const p = this.viewer.scene.pick(pos) as { id?: unknown } | undefined;
    return p && typeof p.id === "string" ? p.id : null;
  }

  private click(pos: InstanceType<CesiumNS["Cartesian2"]>) {
    const id = this.pickId(pos);
    if (!id) return this.h.onPickNothing();
    if (id.startsWith("hex:")) {
      const c = this.hexCells.get(id.slice(4));
      if (c) this.h.onPickHex(c.cell, c.ids);
    } else if (id.startsWith("ev:")) this.h.onPickEvent(id.slice(3));
  }

  private hover(pos: InstanceType<CesiumNS["Cartesian2"]>) {
    if (!this.worldMode) return this.h.onHover(null);
    const id = this.pickId(pos);
    if (!id) return this.h.onHover(null);
    if (id.startsWith("hex:")) {
      const c = this.hexCells.get(id.slice(4));
      if (!c) return this.h.onHover(null);
      const evs = c.ids.map((i) => this.byId.get(i)!).filter(Boolean);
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
        html: `<b>${esc(e.name || `${CAUSES[e.cause].name}, ${e.country}`)}</b><br/>${esc(e.country)} · ${esc(e.start)}<br/>${e.detectedOnly ? '<span style="color:#c084fc">Detected, no impact record</span>' : `${(e.deaths ?? 0).toLocaleString("en")} deaths · ${(e.affected ?? 0).toLocaleString("en")} affected`}`,
      });
    }
  }

  // ---------------------------------------------------------------- camera
  flyHome() {
    const C = this.C;
    this.viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(HOME.lon, HOME.lat, HOME.h), duration: 2 });
  }

  flyToEvent(e: FloodEvent) {
    const C = this.C;
    this.viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(e.lon, e.lat - 4, 1.4e6), orientation: { heading: 0, pitch: C.Math.toRadians(-60), roll: 0 }, duration: 2 });
  }

  // ---------------------------------------------------------------- replay
  async startReplay(cfg: SceneConfig, exag: number, peakRise: number): Promise<FloodReplay> {
    this.stopReplay();
    const r = new FloodReplay(this.C, this.viewer, cfg);
    this.replay = r;
    r.flyTo();
    await r.init(exag, peakRise);
    return r;
  }

  stopReplay() {
    this.replay?.destroy();
    this.replay = null;
  }

  tick(t: number) {
    this.replay?.tick(t);
  }

  destroy() {
    this.handler.destroy();
    this.stopReplay();
    if (!this.viewer.isDestroyed()) this.viewer.destroy();
  }
}
