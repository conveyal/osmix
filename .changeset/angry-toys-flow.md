---
"@osmix/geo": patch
---

`buildRelationRings` now puts each inner ring in the smallest outer ring that contains it. Before, every inner ring was attached to every outer ring, so multipolygons with several outer rings got holes outside their shells.
