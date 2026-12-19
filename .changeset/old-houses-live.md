---
"@osmix/core": patch
---

`Osm.isEqual` now throws when either dataset is not built. Before, it reported any two unbuilt datasets as equal, because both had an empty content hash.
