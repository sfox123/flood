// Owns the Cesium viewer. React components talk to the globe only through
// this class, which keeps the imperative 3D code out of the render cycle.
import type { Viewer, ImageryLayer, PointPrimitiveCollection, LabelCollection, ScreenSpaceEventHandler, Cartesian3 } from "cesium";
import { latLngToCell } from "h3-js";
import type { CesiumNS } from "./loader";
import type { FloodEvent, Metric } from "../types";
import type { BasemapId } from "../constants";
import { CAUSES } from "../constants";
import { basemapProvider, gibsDate, gibsProvider, labelsProvider } from "./imagery";
import { makeFreeTerrain } from "./terrain";
import { aggregateHex, resForHeight, type HexCell } from "./hex";
import { HotspotLayer, type VizStyle } from "./hotspots";
import { FloodReplay } from "./floodReplay";
import type { Footprint } from "../footprint";
import type { SceneConfig } from "./scenes";

export interface GlobeHandlers {
  onPickHex(cell: string, ids: string[]): void;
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

export class GlobeController {
  readonly C: CesiumNS;
  readonly viewer: Viewer;
  private h: GlobeHandlers;
  private base: ImageryLayer;
  private labels: ImageryLayer | null = null;
  private compare: ImageryLayer | null = null;
  private compareDate = "";
  private spots: HotspotLayer;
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
  private flying = false;
  private prevHeight = 0;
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

    this.spots = new HotspotLayer(C, v, () => { if (this.labels) v.imageryLayers.raiseToTop(this.labels); });
    this.exactOrientationGetters();

    const home = this.homeView();
    v.camera.setView({ destination: home.destination, orientation: home.orientation });
    this.prevHeight = this.camHeight();
    scene.screenSpaceCameraController.maximumZoomDistance = 4e7;
    // as the user zooms back out, ease the camera upright and centred so the globe never drifts off screen
    scene.preRender.addEventListener(() => this.levelOnZoomOut());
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
    this.buildHex(true, true);
    this.buildPins();
  }

  setLayerVisibility(v: { hex: boolean; pins: boolean }) {
    this.show = v;
    this.applyVisibility();
  }

  setVizStyle(s: VizStyle) {
    this.spots.setStyle(s);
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
    this.spots.setVisible(this.worldMode && this.show.hex);
    this.pins.show = this.worldMode && this.show.pins && h < 4.5e6;
    this.pinLabels.show = this.worldMode && h < 9e6;
  }

  private onCamera() {
    const res = resForHeight(this.camHeight());
    if (res !== this.hexRes) this.buildHex(false, false);
    this.applyVisibility();
  }

  private buildHex(force: boolean, dataChanged: boolean) {
    const res = resForHeight(this.camHeight());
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
    const scene = this.viewer.scene;
    const p = scene.pick(pos) as { id?: unknown } | undefined;
    if (p && typeof p.id === "string") return p.id;
    // thin beams and the heat glow are hard to hit: fall back to the hotspot cell under the cursor
    if (!this.worldMode || !this.show.hex || !this.hexCells.size) return null;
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
    if (id.startsWith("hex:")) {
      const c = this.hexCells.get(id.slice(4));
      if (c) { this.h.onPickHex(c.cell, c.ids); this.centreOn(c.lon, c.lat); }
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
    const def = (name: "heading" | "pitch" | "roll", f: () => number) => Object.defineProperty(cam, name, { get: f, configurable: true });
    def("heading", () => C.Math.zeroToTwoPi(hpr().heading));
    def("pitch", () => hpr().pitch);
    def("roll", () => hpr().roll);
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
    const home = this.homeView();
    this.fly({ destination: home.destination, orientation: home.orientation, duration });
  }

  /** Re-centre button: the default globe view, or the replay's starting view. */
  recenter() {
    if (!this.worldMode && this.replay) this.replay.flyTo(1.6);
    else this.flyHome(1.4);
  }

  /** Selecting a flood: fly in so it sits in the middle of the clear map area. */
  flyToEvent(e: FloodEvent) {
    this.flyToPoint(e.lon, e.lat, 1.6e6, 55, 2);
  }

  // ---------------------------------------------------------------- replay
  async startReplay(cfg: SceneConfig, exag: number, peakRise: number, footprint: Footprint | null = null): Promise<FloodReplay> {
    this.stopReplay();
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

  destroy() {
    this.handler.destroy();
    this.spots.destroy();
    this.stopReplay();
    if (!this.viewer.isDestroyed()) this.viewer.destroy();
  }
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
