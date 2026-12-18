---
"@osmix/gtfs": minor
---

Stream each GTFS file out of the zip as it is parsed instead of inflating it whole, so reading a large stop_times.txt uses a fraction of the memory. Drops the `but-unzip` dependency. ZIP64 archives, encrypted entries and compression methods other than stored and deflate now throw a clear error. `GtfsArchive.fromZip` throws for data that is not a ZIP archive; `isGtfsZip` still returns false for it.
