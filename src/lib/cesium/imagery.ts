import type { ImageryProvider } from "cesium";
import type { CesiumNS } from "./loader";
import type { BasemapId } from "../constants";

/** Most recent day GIBS is sure to have. */
export const gibsSafeDate = () => new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);

export function gibsDate(d: string | null | undefined) {
  if (!d || d < "2000-03-01") return gibsSafeDate();
  return d;
}

/** NASA GIBS MODIS Terra imagery for one day. "721" is the false-colour band combo where water is dark blue. */
export function gibsProvider(C: CesiumNS, date: string, product: "truecolor" | "721" = "truecolor"): ImageryProvider {
  const layer = product === "721" ? "MODIS_Terra_CorrectedReflectance_Bands721" : "MODIS_Terra_CorrectedReflectance_TrueColor";
  return new C.UrlTemplateImageryProvider({
    url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
    maximumLevel: 9,
    credit: new C.Credit(`NASA GIBS / EOSDIS, MODIS Terra ${product === "721" ? "bands 7-2-1" : "true colour"}, ${date}`),
  });
}

export function basemapProvider(C: CesiumNS, id: BasemapId, date?: string | null): ImageryProvider {
  if (id === "s2cloudless") {
    return new C.UrlTemplateImageryProvider({
      url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg",
      maximumLevel: 15,
      credit: new C.Credit("Sentinel-2 cloudless 2020 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0"),
    });
  }
  if (id === "gibs") return gibsProvider(C, gibsDate(date));
  return new C.UrlTemplateImageryProvider({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maximumLevel: 19,
    credit: new C.Credit("Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community"),
  });
}

/** Place names: Esri's (made for imagery) in the replay, CARTO's light or dark label-only tiles on the world map. */
export function labelsProvider(C: CesiumNS, kind: "esri" | "light" | "dark" = "esri"): ImageryProvider {
  if (kind !== "esri") {
    return new C.UrlTemplateImageryProvider({
      url: `https://{s}.basemaps.cartocdn.com/${kind}_only_labels/{z}/{x}/{y}.png`,
      subdomains: "abcd",
      maximumLevel: 18,
      credit: new C.Credit("Labels © OpenStreetMap contributors © CARTO"),
    });
  }
  return new C.UrlTemplateImageryProvider({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
    maximumLevel: 19,
    credit: new C.Credit("Boundaries & places © Esri"),
  });
}
