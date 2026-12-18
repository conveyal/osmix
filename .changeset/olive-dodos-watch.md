---
"@osmix/gtfs": minor
---

`fromGtfs` and the new `GtfsArchive.open` accept a `Blob` or `File` and read it in slices, so the whole zip is never held in memory. New exported type `GtfsZipInput`.
