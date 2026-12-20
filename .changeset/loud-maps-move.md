---
"@osmix/load": patch
---

`fromPbf` rejects a `complete_ways` or `smart` extract combined with the View profile, or with `spatialIndexes` that omit `"all"`, with `OsmExtractNodeIndexError` before parsing; it used to fail with an internal error after parsing the whole file. When Auto resolves to View, the error comes before the spatial indexes are built. `createExtract` throws the same error, a `SpatialIndexNotBuiltError` subclass, on a dataset without the all-node index.
