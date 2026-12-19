---
"@osmix/core": patch
---

A string table rebuilt from transferables now finds and reuses its existing strings. Before, `add()` stored duplicates, and `find()` returned -1 after `buildIndex()` on the copy, so tag search on a rebuilt Osm copy found nothing.
