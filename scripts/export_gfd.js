// Paste into the Google Earth Engine Code Editor (code.earthengine.google.com).
// Exports the Global Flood Database event table (one row per flood, with DFO
// metadata and footprint area) to Google Drive as GeoJSON. Download it to
// ./data/gfd_events.geojson and set GFD_EVENTS_PATH.
var gfd = ee.ImageCollection('GLOBAL_FLOOD_DB/MODIS_EVENTS/V1');
var table = gfd.map(function (img) {
  var flooded = img.select('flooded');
  var area = flooded.multiply(ee.Image.pixelArea()).reduceRegion({
    reducer: ee.Reducer.sum(), geometry: img.geometry(), scale: 1000, maxPixels: 1e10, bestEffort: true
  }).get('flooded');
  return ee.Feature(img.geometry().centroid(1000), img.toDictionary())
    .set('area_km2', ee.Number(area).divide(1e6));
});
Export.table.toDrive({ collection: ee.FeatureCollection(table), description: 'gfd_events', fileFormat: 'GeoJSON' });
