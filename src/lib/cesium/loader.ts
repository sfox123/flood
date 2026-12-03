// Loads Cesium's prebuilt bundle from /public/cesium at runtime (client only).
// Types come from the `cesium` npm package; the code itself is never bundled.
export type CesiumNS = typeof import("cesium");

declare global {
  interface Window {
    Cesium?: CesiumNS;
    CESIUM_BASE_URL?: string;
  }
}

let pending: Promise<CesiumNS> | null = null;

export function loadCesium(): Promise<CesiumNS> {
  if (typeof window === "undefined") return Promise.reject(new Error("Cesium can only load in the browser"));
  if (window.Cesium) return Promise.resolve(window.Cesium);
  if (!pending) {
    pending = new Promise((resolve, reject) => {
      window.CESIUM_BASE_URL = "/cesium/";
      const s = document.createElement("script");
      s.src = "/cesium/Cesium.js";
      s.async = true;
      s.onload = () => (window.Cesium ? resolve(window.Cesium) : reject(new Error("Cesium loaded but window.Cesium is missing")));
      s.onerror = () => {
        pending = null;
        reject(new Error("Could not load /cesium/Cesium.js. Run `npm install` (its postinstall step copies Cesium into public/cesium)."));
      };
      document.head.appendChild(s);
    });
  }
  return pending;
}
