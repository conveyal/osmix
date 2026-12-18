---
"osmix": minor
---

`OsmixRemote.fromGtfs` and `fromFile` pass a GTFS `File` to the worker as is, which reads it in slices, instead of reading it into memory first; detecting a GTFS zip reads only its central directory. `GtfsZipInput` is re-exported.
