// River basins on the world map. One fill primitive (every basin, recoloured in place
// when the filters change) and one line primitive (coast, basin edges, rivers). The same layer is the shaded
// choropleth on the flat light map and the plain dark land under the globe's cells.
import type { Viewer, Primitive } from "cesium";
import type { CesiumNS } from "./loader";
import type { Basin, BasinAgg, BasinLines } from "../basins";

export type MapView = "flat" | "globe";

/** White -> navy, as on the flat map's legend. */
export const BLUES = ["#e4eef5", "#c8dce9", "#a3c4da", "#77a3c3", "#4f7ea8", "#335d8a", "#1f3f6c", "#11264a"];
const NO_DATA = { flat: "#dce2e8", globe: "#1b2532" };
/** Line styles [colour, width px]: a dark coastline, fine basin edges, pale rivers (as in the design). */
const LINES: Record<MapView, Record<keyof BasinLines, [string, number]>> = {
  flat: { coast: ["rgba(72,86,100,0.7)", 1], borders: ["rgba(70,90,110,0.13)", 1], rivers: ["rgba(255,255,255,0.55)", 1] },
  globe: { coast: ["rgba(150,172,198,0.5)", 1], borders: ["rgba(120,140,165,0.16)", 1], rivers: ["rgba(110,160,200,0.22)", 1] },
};
const FILL_H = 800, LINE_H = 1600;

export function bluesAt(t: number): string {
  const k = Math.max(0, Math.min(BLUES.length - 1, Math.round(t * (BLUES.length - 1))));
  return BLUES[k];
}

export class BasinLayer {
  private C: CesiumNS;
  private viewer: Viewer;
  private basins: Basin[] = [];
  private parts: string[][] = []; // geometry-instance ids of each basin
  private fill: Primitive | null = null;
  private lines: Primitive | null = null;
  private sel: Primitive | null = null;
  private colours: string[] = [];
  private view: MapView = "flat";
  private visible = true;
  private selected = -1;
  private lineData: BasinLines = { coast: [], borders: [], rivers: [] };

  constructor(C: CesiumNS, viewer: Viewer) {
    this.C = C;
    this.viewer = viewer;
  }

  get loaded() { return this.basins.length > 0; }
  basin(idx: number) { return this.basins[idx]; }
  get all() { return this.basins; }

  setBasins(basins: Basin[], lines: BasinLines) {
    const C = this.C, P = this.viewer.scene.primitives;
    this.basins = basins;
    this.lineData = lines;
    const fills: InstanceType<CesiumNS["GeometryInstance"]>[] = [];
    this.parts = [];
    for (const b of basins) {
      const ids: string[] = [];
      b.polys.forEach((poly, k) => {
        const id = `basin:${b.idx}:${k}`;
        ids.push(id);
        fills.push(new C.GeometryInstance({
          id,
          geometry: new C.PolygonGeometry({
            polygonHierarchy: new C.PolygonHierarchy(
              C.Cartesian3.fromDegreesArray(poly[0].flat()),
              poly.slice(1).map((h) => new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(h.flat()))),
            ),
            height: FILL_H,
            vertexFormat: C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
          }),
          attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(NO_DATA[this.view])) },
        }));
      });
      this.parts.push(ids);
    }
    this.fill = P.add(new C.Primitive({
      geometryInstances: fills,
      appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }),
      asynchronous: true,
      releaseGeometryInstances: false,
    })) as Primitive;
    this.colours = basins.map(() => NO_DATA[this.view]);
    this.rebuildLines();
    this.applyVisibility();
  }

  setView(v: MapView) {
    this.view = v;
    if (this.lines) this.rebuildLines();
  }

  setVisible(v: boolean) {
    this.visible = v;
    this.applyVisibility();
  }

  /** Flat map: shade each basin by its normalised value. Globe: plain dark land. */
  update(agg: Map<number, BasinAgg>, selected: number) {
    this.colours = this.basins.map((b) => {
      if (this.view === "globe") return NO_DATA.globe;
      const a = agg.get(b.idx);
      return a ? bluesAt(0.08 + 0.92 * a.norm) : NO_DATA.flat;
    });
    this.selected = selected;
    this.paint();
    this.buildSelection();
  }

  private paint() {
    const C = this.C, prim = this.fill;
    if (!prim) return;
    const apply = () => {
      this.basins.forEach((b) => {
        const v = C.ColorGeometryInstanceAttribute.toValue(C.Color.fromCssColorString(this.colours[b.idx]));
        for (const id of this.parts[b.idx]) {
          const at = prim.getGeometryInstanceAttributes(id) as { color: Uint8Array } | undefined;
          if (at) at.color = v;
        }
      });
    };
    if (prim.ready) apply();
    else {
      const off = this.viewer.scene.postRender.addEventListener(() => {
        if (!prim.ready || prim.isDestroyed()) return;
        off();
        if (prim === this.fill) apply();
      });
    }
  }

  private rebuildLines() {
    const C = this.C, P = this.viewer.scene.primitives;
    if (!this.basins.length) return;
    const outlines: InstanceType<CesiumNS["GeometryInstance"]>[] = [];
    // rivers first, then edges, then the coast on top
    for (const kind of ["rivers", "borders", "coast"] as const) {
      const [css, width] = LINES[this.view][kind];
      const col = C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(css));
      const h = LINE_H + (kind === "coast" ? 200 : kind === "borders" ? 100 : 0);
      for (const ln of this.lineData[kind])
        if (ln.length >= 2)
          outlines.push(new C.GeometryInstance({
            geometry: new C.PolylineGeometry({
              positions: C.Cartesian3.fromDegreesArrayHeights(ln.flatMap(([x, y]) => [x, y, h])),
              width,
              arcType: C.ArcType.NONE,
              vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
            }),
            attributes: { color: col },
          }));
    }
    const old = this.lines;
    // lines never take clicks: the basin underneath does
    this.lines = P.add(new C.Primitive({ geometryInstances: outlines, appearance: new C.PolylineColorAppearance({ translucent: true }), asynchronous: true, allowPicking: false })) as Primitive;
    this.lines.show = this.visible;
    if (old) P.remove(old);
  }

  /** Thicker outline round the selected basin. */
  private buildSelection() {
    const C = this.C, P = this.viewer.scene.primitives;
    if (this.sel) { P.remove(this.sel); this.sel = null; }
    const b = this.basins[this.selected];
    if (!b) return;
    const col = C.Color.fromCssColorString(this.view === "flat" ? "#0f5f6e" : "#ffffff");
    this.sel = P.add(new C.Primitive({
      geometryInstances: b.polys.filter((p) => p[0].length > 3).map((p) => new C.GeometryInstance({
        geometry: new C.PolylineGeometry({
          positions: C.Cartesian3.fromDegreesArrayHeights(p[0].flatMap(([x, y]) => [x, y, LINE_H * 2])),
          width: 2.5,
          arcType: C.ArcType.NONE,
          vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
        }),
        attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(col) },
      })),
      appearance: new C.PolylineColorAppearance({ translucent: true }),
      asynchronous: false,
      allowPicking: false,
    })) as Primitive;
    this.sel.show = this.visible;
  }

  private applyVisibility() {
    if (this.fill) this.fill.show = this.visible;
    if (this.lines) this.lines.show = this.visible;
    if (this.sel) this.sel.show = this.visible;
  }

  destroy() {
    const P = this.viewer.scene.primitives;
    for (const p of [this.fill, this.lines, this.sel]) if (p) P.remove(p);
  }
}
