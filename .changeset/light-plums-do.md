---
"@osmix/gtfs": minor
---

Use less memory importing large feeds: shapes are held as typed arrays of coordinates instead of row objects, and routes that run on the same shape share its nodes. Add `buildSpatialIndexes` (default `true`) to skip the spatial indexes when you only read entities back.
