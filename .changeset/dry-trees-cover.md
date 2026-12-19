---
"@osmix/geo": patch
---

`connectWaysToRings` (multipolygon ring assembly) no longer drops a closed member way that an open way touches, keeps rings that touch at a node apart, and backtracks past ways that branch off a ring instead of losing the ring. It is also much faster on large relations: a 20,000-way ring went from 3.8 s to 14 ms.
