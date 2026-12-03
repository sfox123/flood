// Copies Cesium's prebuilt static build (JS, web workers, assets, widget CSS)
// into public/cesium so the browser can load it from the same origin.
// Runs automatically after `npm install` (postinstall).
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "cesium", "Build", "Cesium");
const dest = join(root, "public", "cesium");

if (!existsSync(src)) {
  console.warn("[copy-cesium] cesium is not installed yet; skipping.");
  process.exit(0);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const item of ["Cesium.js", "Workers", "ThirdParty", "Assets", "Widgets"]) {
  cpSync(join(src, item), join(dest, item), { recursive: true });
}
console.log("[copy-cesium] Cesium static files copied to public/cesium");
