---
"@osmix/pbf": patch
---

Write primitive block lat_offset, lon_offset and granularity as the nearest integer, so values such as an offset of 31 nanodegrees or a granularity of 55 no longer come back one less.
