---
"@osmix/geojson": minor
---

Type `OsmGeoJSONProperties` as the flat properties features actually have: `id`, `type`, and every tag and info field, readable without a cast. `id` and `type` now always hold the entity's own values, even when a tag (such as a relation's `type=multipolygon`) uses that key.
