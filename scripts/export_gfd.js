// Manual fallback for scripts/export_gfd.py (use the Python script if you can:
// it runs per event, retries large floods and resumes after interruptions).
//
// Paste into the Earth Engine Code Editor (code.earthengine.google.com) with your
// Earth Engine-registered Cloud project selected. Exports Global Flood Database
// footprints to Google Drive as GeoJSON: 1 km cells at least 20% flooded,
// excluding permanent water, joined into simplified polygons, with the flooded
// area at the native 250 m. Very large floods may make the batch task slow; the
// Python script handles those one by one.
// Download the result to data/raw/gfd/gfd_footprints.geojson and run
// python scripts/build_derived.py. Licence: CC BY-NC 4.0 (Tellman et al. 2021).
var SCALE = 1000, MIN_FRACTION = 0.2, MIN_POLY_M2 = 2e6;
var gfd = ee.ImageCollection('GLOBAL_FLOOD_DB/MODIS_EVENTS/V1');

var footprints = gfd.map(function (img) {
  var region = img.geometry();
  var water = img.select('flooded').eq(1).and(img.select('jrc_perm_water').neq(1));
  var area = water.multiply(ee.Image.pixelArea()).reduceRegion({
    reducer: ee.Reducer.sum(), geometry: region, scale: 250, maxPixels: 1e11, bestEffort: true
  }).get('flooded');
  var frac = water.unmask(0).reduceResolution({ reducer: ee.Reducer.mean(), maxPixels: 4096 })
    .reproject({ crs: 'EPSG:4326', scale: SCALE });
  var vec = frac.gt(MIN_FRACTION).selfMask().reduceToVectors({
    geometry: region, scale: SCALE, geometryType: 'polygon', eightConnected: true, maxPixels: 1e10, bestEffort: true
  }).map(function (f) { return f.set('a', f.geometry().area(SCALE)); }).filter(ee.Filter.gte('a', MIN_POLY_M2));
  return ee.Feature(vec.geometry(SCALE / 2).simplify(SCALE), {
    dfo_id: ee.Number(img.get('id')).format('%d'),
    start: ee.Date(img.get('system:time_start')).format('YYYY-MM-dd'),
    end: ee.Date(img.get('system:time_end')).format('YYYY-MM-dd'),
    countries: img.get('countries'), cc: img.get('cc'), cause: img.get('dfo_main_cause'),
    dead: img.get('dfo_dead'), displaced: img.get('dfo_displaced'), severity: img.get('dfo_severity'),
    dfo_x: img.get('dfo_centroid_x'), dfo_y: img.get('dfo_centroid_y'),
    flooded_km2: ee.Number(area).divide(1e6), footprint_scale_m: SCALE
  });
});

Export.table.toDrive({ collection: ee.FeatureCollection(footprints), description: 'gfd_footprints', fileFormat: 'GeoJSON' });
