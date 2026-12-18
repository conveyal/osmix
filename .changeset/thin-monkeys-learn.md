---
"osmix": minor
---

`fromGtfs` builds route lines from stop sequences for trips with no usable shape, keeps routes whose ids contain `:`, and leaves `gtfs:trip_ids` off unless `includeTripIds: true`. New `buildSpatialIndexes` option. See `@osmix/gtfs`.
