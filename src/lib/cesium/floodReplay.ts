// The data-driven 3D water layer.
//
// 1. Sample the terrain on a grid over the event window.
// 2. Estimate the normal river surface S with a HAND-style proxy (height above
//    nearest drainage): local minimum of the terrain, smoothed into a sloping
//    surface that follows the valleys.
// 3. Build a water mesh at S and raise it by the hydrograph's rise. The globe's
//    terrain hides it wherever ground is higher (depth test against terrain).
// 4. A data texture carries HAND (R) and permanent water (B) into the shader; a
//    second texture carries the flood-extent mask, which clips the water. The
//    shader also colours the water by depth and animates the surface.
//
// The mask is the flood's OBSERVED footprint when it has one (Global Flood
// Database / Copernicus GFM, drawn at 1024 px so the edges follow the satellite
// outline) and a SIMULATED low-HAND mask otherwise.
import type { Primitive, Material, Viewer, Entity } from "cesium";
import type { CesiumNS } from "./loader";
import type { SceneConfig, Town } from "./scenes";
import { rasterize, type Footprint } from "../footprint";

const GW = 112, GH = 112;
const HAND_MAX = 40; // metres encoded in the texture's R channel
const MASK_PX = 1024; // observed-footprint mask texture size

export interface ReplayStats {
  areaKm2: number;
  wetTowns: { name: string; pop: number; margin: number }[];
}

const WATER_GLSL = `
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material m = czm_getDefaultMaterial(materialInput);
  vec2 st = materialInput.st;
  vec4 t = texture(tex, st);
  float hand = t.r * handMax;
  float depth = rise - hand;
  float wet = smoothstep(-0.2, 0.35, depth);
  float a = wet * mix(1.0, smoothstep(0.35, 0.6, texture(maskTex, st).r), clip * (1.0 - t.b));
  vec2 p = st * vec2(1400.0, 1400.0);
  float w1 = sin(p.x * 0.9 + time * 1.6 + sin(p.y * 0.45) * 1.7);
  float w2 = sin(p.y * 1.25 - time * 1.2 + sin(p.x * 0.6) * 1.3);
  float w3 = sin((p.x + p.y) * 2.3 + time * 2.6);
  vec3 n = normalize(vec3(w1 * 0.07 + w3 * 0.03, w2 * 0.07, 1.0));
  m.normal = normalize(materialInput.tangentToEyeMatrix * n);
  float d = clamp(depth / max(rise, 0.5), 0.0, 1.0);
  vec3 silt = vec3(0.52, 0.43, 0.27), murky = vec3(0.22, 0.26, 0.21);
  vec3 natural = mix(silt, murky, 0.35 + 0.45 * d + 0.08 * w1 * w2);
  vec3 c0 = vec3(0.55, 0.95, 1.0), c1 = vec3(0.0, 0.62, 0.95), c2 = vec3(0.15, 0.2, 0.75), c3 = vec3(0.55, 0.15, 0.65);
  vec3 ramp = d < 0.33 ? mix(c0, c1, d / 0.33) : d < 0.66 ? mix(c1, c2, (d - 0.33) / 0.33) : mix(c2, c3, (d - 0.66) / 0.34);
  m.diffuse = mix(natural, ramp, depthMode);
  m.specular = 0.55;
  m.shininess = 80.0;
  m.alpha = a * mix(0.93, 0.8, depthMode);
  return m;
}`;

export class FloodReplay {
  private C: CesiumNS;
  private viewer: Viewer;
  readonly cfg: SceneConfig;
  private H = new Float32Array(GW * GH); // terrain
  private S = new Float32Array(GW * GH); // normal river surface
  private sea = new Uint8Array(GW * GH);
  private mask = new Uint8Array(GW * GH);
  private maskImg: HTMLCanvasElement | null = null;
  private footprint: Footprint | null = null;
  private towns: (Town & { h: number })[] = [];
  private water: Primitive | null = null;
  private material: Material | null = null;
  private extent: Entity | null = null;
  private townEnts: Entity[] = [];
  private exag = 1;
  private rise = 0;
  private visible = true;
  private clip = true;
  destroyed = false;

  constructor(C: CesiumNS, viewer: Viewer, cfg: SceneConfig) {
    this.C = C;
    this.viewer = viewer;
    this.cfg = cfg;
  }

  get cellKm2() {
    const r = this.cfg.rect, lat = ((r.s + r.n) / 2) * (Math.PI / 180);
    return (((r.e - r.w) * 111.32 * Math.cos(lat)) * ((r.n - r.s) * 110.57)) / (GW * GH);
  }

  /** Is the mask a real satellite footprint (rather than simulated)? */
  get observed() { return !!this.footprint; }

  async init(exag: number, peakRise: number, footprint: Footprint | null = null) {
    const C = this.C, r = this.cfg.rect;
    this.exag = exag;
    this.footprint = footprint;
    const pts: InstanceType<CesiumNS["Cartographic"]>[] = [];
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) pts.push(C.Cartographic.fromDegrees(r.w + ((r.e - r.w) * i) / (GW - 1), r.s + ((r.n - r.s) * j) / (GH - 1)));
    const tp = pts.concat(this.cfg.towns.map((t) => C.Cartographic.fromDegrees(t.lon, t.lat)));
    const spanDeg = Math.max(r.e - r.w, r.n - r.s);
    const level = Math.max(8, Math.min(12, Math.floor(Math.log2((360 * 6) / spanDeg))));
    await C.sampleTerrain(this.viewer.terrainProvider, level, tp);
    if (this.destroyed) return;
    for (let k = 0; k < GW * GH; k++) {
      const h = tp[k].height ?? 0;
      this.sea[k] = h <= 0.5 ? 1 : 0;
      this.H[k] = Math.max(0, h);
    }
    this.towns = this.cfg.towns.map((t, i) => ({ ...t, h: tp[GW * GH + i].height ?? 0 }));
    this.computeSurface();
    this.buildMask(peakRise);
    this.buildWater();
    this.buildExtent();
    this.buildTowns();
  }

  /** HAND-style river surface: local minimum (radius ~4% of window) then box-smoothed. */
  private computeSurface() {
    const R = Math.max(3, Math.round(GW * 0.04));
    const tmp = new Float32Array(GW * GH);
    // separable min filter
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      let m = Infinity;
      for (let d = -R; d <= R; d++) { const x = Math.min(GW - 1, Math.max(0, i + d)); m = Math.min(m, this.H[j * GW + x]); }
      tmp[j * GW + i] = m;
    }
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      let m = Infinity;
      for (let d = -R; d <= R; d++) { const y = Math.min(GH - 1, Math.max(0, j + d)); m = Math.min(m, tmp[y * GW + i]); }
      this.S[j * GW + i] = m;
    }
    for (let pass = 0; pass < 3; pass++) {
      const src = Float32Array.from(this.S);
      for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
        let s = 0, n = 0;
        for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di += 2) {
          const x = i + di, y = j + dj;
          if (x < 0 || y < 0 || x >= GW || y >= GH) continue;
          s += src[y * GW + x]; n++;
        }
        // never above the ground at the cell itself, so channels stay wet-able
        this.S[j * GW + i] = Math.min(s / n, this.H[j * GW + i]);
      }
    }
  }

  /** The flood-extent mask: the observed footprint, or a simulated one (low HAND, roughened). */
  private buildMask(peakRise: number) {
    if (this.footprint) {
      // grid copy (for the area and town statistics) and a sharp texture (for the shader)
      const low = rasterize(this.footprint, this.cfg.rect, GW, GH).getContext("2d")!.getImageData(0, 0, GW, GH).data;
      for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) this.mask[j * GW + i] = low[((GH - 1 - j) * GW + i) * 4 + 3] >= 128 ? 1 : 0;
      this.maskImg = rasterize(this.footprint, this.cfg.rect, MASK_PX, MASK_PX);
      return;
    }
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < GW * GH; k++) {
      const hand = this.H[k] - this.S[k];
      this.mask[k] = !this.sea[k] && hand < peakRise * 0.92 + (rnd() - 0.5) * 3 ? 1 : 0;
    }
    const c = document.createElement("canvas");
    c.width = GW; c.height = GH;
    const g = c.getContext("2d")!;
    const im = g.createImageData(GW, GH);
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const o = ((GH - 1 - j) * GW + i) * 4, v = this.mask[j * GW + i] * 255;
      im.data[o] = im.data[o + 1] = im.data[o + 2] = v; im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    const big = document.createElement("canvas");
    big.width = GW * 4; big.height = GH * 4;
    const bg = big.getContext("2d")!;
    bg.filter = "blur(2px)";
    bg.drawImage(c, 0, 0, big.width, big.height);
    this.maskImg = big;
  }

  /**
   * With an observed footprint and no measured river level: the rise (m above the river
   * surface) at which the water fills most of the footprint (85th percentile of HAND inside it).
   */
  observedRise(): number | null {
    if (!this.footprint) return null;
    const hand: number[] = [];
    for (let k = 0; k < GW * GH; k++) if (this.mask[k] && !this.sea[k]) hand.push(this.H[k] - this.S[k]);
    if (hand.length < 4) return null;
    hand.sort((a, b) => a - b);
    return Math.max(1.5, Math.min(20, hand[Math.floor(hand.length * 0.85)] + 0.5));
  }

  private dataTexture(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = GW; c.height = GH;
    const g = c.getContext("2d")!;
    const im = g.createImageData(GW, GH);
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const k = j * GW + i, o = ((GH - 1 - j) * GW + i) * 4;
      im.data[o] = Math.min(255, Math.round(((this.H[k] - this.S[k]) / HAND_MAX) * 255));
      im.data[o + 1] = 0;
      im.data[o + 2] = this.sea[k] * 255;
      im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    const big = document.createElement("canvas");
    big.width = GW * 4; big.height = GH * 4;
    const bg = big.getContext("2d")!;
    bg.imageSmoothingEnabled = true;
    bg.filter = "blur(2px)";
    bg.drawImage(c, 0, 0, big.width, big.height);
    return big;
  }

  private buildWater() {
    const C = this.C, r = this.cfg.rect;
    const n = GW * GH;
    const pos = new Float64Array(n * 3), nor = new Float32Array(n * 3), st = new Float32Array(n * 2);
    const tan = new Float32Array(n * 3), bit = new Float32Array(n * 3);
    const ell = C.Ellipsoid.WGS84, Z = C.Cartesian3.UNIT_Z;
    const p = new C.Cartesian3(), nn = new C.Cartesian3(), t = new C.Cartesian3(), b = new C.Cartesian3();
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const k = j * GW + i;
      C.Cartesian3.fromDegrees(r.w + ((r.e - r.w) * i) / (GW - 1), r.s + ((r.n - r.s) * j) / (GH - 1), this.S[k] * this.exag, ell, p);
      ell.geodeticSurfaceNormal(p, nn);
      C.Cartesian3.normalize(C.Cartesian3.cross(Z, nn, t), t);
      C.Cartesian3.cross(nn, t, b);
      pos.set([p.x, p.y, p.z], k * 3); nor.set([nn.x, nn.y, nn.z], k * 3);
      tan.set([t.x, t.y, t.z], k * 3); bit.set([b.x, b.y, b.z], k * 3);
      st.set([i / (GW - 1), j / (GH - 1)], k * 2);
    }
    const idx = new Uint32Array((GW - 1) * (GH - 1) * 6);
    let q = 0;
    for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) {
      const a = j * GW + i, b1 = a + 1, c = a + GW, d = c + 1;
      idx.set([a, b1, d, a, d, c], q); q += 6;
    }
    const attr = (dt: number, v: Float32Array | Float64Array, size: number) => new C.GeometryAttribute({ componentDatatype: dt, componentsPerAttribute: size, values: v });
    const attributes = new C.GeometryAttributes();
    Object.assign(attributes, {
      position: attr(C.ComponentDatatype.DOUBLE, pos, 3),
      normal: attr(C.ComponentDatatype.FLOAT, nor, 3),
      st: attr(C.ComponentDatatype.FLOAT, st, 2),
      tangent: attr(C.ComponentDatatype.FLOAT, tan, 3),
      bitangent: attr(C.ComponentDatatype.FLOAT, bit, 3),
    });
    const geometry = new C.Geometry({
      attributes,
      indices: idx,
      primitiveType: C.PrimitiveType.TRIANGLES,
      boundingSphere: C.BoundingSphere.fromVertices(Array.from(pos)),
    });

    if (!this.material) {
      this.material = new C.Material({
        fabric: {
          // no fixed type: Cesium caches a typed material and deep-clones its uniforms into the next
          // one, which fails on canvas textures (the second replay of a session would not build)
          uniforms: { tex: this.dataTexture(), maskTex: this.maskImg!, rise: 0, handMax: HAND_MAX, time: 0, clip: 1, depthMode: 0 },
          source: WATER_GLSL,
        },
        translucent: true,
      });
    }
    if (this.water) this.viewer.scene.primitives.remove(this.water);
    this.water = this.viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: new C.GeometryInstance({ geometry }),
      appearance: new C.MaterialAppearance({
        material: this.material,
        translucent: true,
        closed: false,
        faceForward: true,
        materialSupport: C.MaterialAppearance.MaterialSupport.ALL,
      }),
      asynchronous: false,
    })) as Primitive;
    this.water.show = this.visible;
    this.setRise(this.rise);
  }

  /** The mask drawn on the terrain in purple ("Observed max extent" layer). */
  private buildExtent() {
    const C = this.C, r = this.cfg.rect, src = this.maskImg!;
    const big = document.createElement("canvas");
    big.width = src.width; big.height = src.height;
    const bg = big.getContext("2d")!;
    bg.fillStyle = "rgba(168,85,247,0.45)";
    bg.fillRect(0, 0, big.width, big.height);
    if (this.footprint) { // the footprint canvas is transparent outside the flood: keep the purple only inside
      bg.globalCompositeOperation = "destination-in";
      bg.drawImage(src, 0, 0);
    } else { // the simulated mask is black/white: use it as a luminance mask
      const m = src.getContext("2d")!.getImageData(0, 0, src.width, src.height).data;
      const im = bg.getImageData(0, 0, big.width, big.height);
      for (let o = 0; o < m.length; o += 4) im.data[o + 3] = Math.round((im.data[o + 3] * m[o]) / 255);
      bg.putImageData(im, 0, 0);
    }
    this.extent = this.viewer.entities.add({
      show: false,
      rectangle: {
        coordinates: C.Rectangle.fromDegrees(r.w, r.s, r.e, r.n),
        classificationType: C.ClassificationType.TERRAIN,
        material: new C.ImageMaterialProperty({ image: big, transparent: true }),
      },
    });
  }

  private buildTowns() {
    const C = this.C;
    this.townEnts = this.towns.map((t) => this.viewer.entities.add({
      position: C.Cartesian3.fromDegrees(t.lon, t.lat),
      point: { pixelSize: 8, color: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 1, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: t.name, font: "600 13px Inter, sans-serif", fillColor: C.Color.WHITE, showBackground: true,
        backgroundColor: C.Color.fromCssColorString("rgba(10,18,30,0.8)"), pixelOffset: new C.Cartesian2(0, -18),
        heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }));
  }

  setRise(rise: number) {
    this.rise = rise;
    if (!this.water || !this.material) return;
    const C = this.C, r = this.cfg.rect;
    const centre = C.Cartesian3.fromDegrees((r.w + r.e) / 2, (r.s + r.n) / 2, 0);
    const up = C.Ellipsoid.WGS84.geodeticSurfaceNormal(centre, new C.Cartesian3());
    this.water.modelMatrix = C.Matrix4.fromTranslation(C.Cartesian3.multiplyByScalar(up, rise * this.exag, new C.Cartesian3()));
    this.material.uniforms.rise = rise;
    this.townEnts.forEach((e, i) => {
      const wet = this.towns[i].h < this.waterAt(this.towns[i]) ;
      if (e.label) e.label.fillColor = new C.ConstantProperty(wet ? C.Color.fromCssColorString("#ff8fa3") : C.Color.WHITE);
    });
  }

  private waterAt(t: { lon: number; lat: number }) {
    const r = this.cfg.rect;
    const i = Math.round(((t.lon - r.w) / (r.e - r.w)) * (GW - 1)), j = Math.round(((t.lat - r.s) / (r.n - r.s)) * (GH - 1));
    const k = Math.min(GH - 1, Math.max(0, j)) * GW + Math.min(GW - 1, Math.max(0, i));
    return this.S[k] + this.rise;
  }

  tick(timeSec: number) {
    if (this.material) this.material.uniforms.time = timeSec;
  }

  stats(): ReplayStats {
    let n = 0;
    for (let k = 0; k < GW * GH; k++) {
      if (this.sea[k]) continue;
      if (this.H[k] - this.S[k] >= this.rise) continue;
      if (this.clip && !this.mask[k]) continue;
      if (this.H[k] - this.S[k] < 0.3) continue; // the normal channel is not "flooded"
      n++;
    }
    return {
      areaKm2: n * this.cellKm2,
      wetTowns: this.towns.map((t) => ({ name: t.name, pop: t.pop, margin: this.waterAt(t) - t.h })),
    };
  }

  /** Inundated area at a given rise without changing state (used for peak normalisation). */
  areaAt(rise: number) {
    const keep = this.rise; this.rise = rise;
    const a = this.stats().areaKm2; this.rise = keep;
    return a;
  }

  setExag(exag: number) {
    if (exag === this.exag) return;
    this.exag = exag;
    if (this.water) this.buildWater();
  }
  setVisible(v: boolean) { this.visible = v; if (this.water) this.water.show = v; }
  setClip(v: boolean) { this.clip = v; if (this.material) this.material.uniforms.clip = v ? 1 : 0; }
  setExtentVisible(v: boolean) { if (this.extent) this.extent.show = v; }
  setDepthColors(v: boolean) { if (this.material) this.material.uniforms.depthMode = v ? 1 : 0; }
  setTownsVisible(v: boolean) { this.townEnts.forEach((e) => (e.show = v)); }

  flyTo(duration = 2.2) {
    const C = this.C, r = this.cfg.rect, cam = this.cfg.camera;
    if (cam) {
      this.viewer.camera.flyTo({
        destination: C.Cartesian3.fromDegrees(cam.lon, cam.lat, cam.h * Math.max(1, this.exag / 1.2)),
        orientation: { heading: C.Math.toRadians(cam.heading), pitch: C.Math.toRadians(cam.pitch), roll: 0 },
        duration,
      });
      return;
    }
    const spanKm = (r.n - r.s) * 111;
    const cLon = (r.w + r.e) / 2, cLat = (r.s + r.n) / 2;
    this.viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(cLon - (r.e - r.w) * 0.12, cLat - (r.n - r.s) * 0.95, spanKm * 1000 * 0.42 * Math.max(1, this.exag / 1.5)),
      orientation: { heading: C.Math.toRadians(12), pitch: C.Math.toRadians(-30), roll: 0 },
      duration,
    });
  }

  destroy() {
    this.destroyed = true;
    if (this.water) this.viewer.scene.primitives.remove(this.water);
    if (this.extent) this.viewer.entities.remove(this.extent);
    this.townEnts.forEach((e) => this.viewer.entities.remove(e));
    this.water = null;
  }
}
