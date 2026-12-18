---
"@osmix/geojson": patch
---

`fromGeoJSON` ignores a `type` property of `node`, `way` or `relation`, the entity type that `osmEntityToGeoJSONFeature` writes, so exported multipolygons import back as areas.
