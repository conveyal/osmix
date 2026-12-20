---
"@osmix/load": patch
---

`createExtract` with the `smart` strategy no longer emits a turn restriction nested in a multipolygon with members removed; it leaves out a nested restriction that the source is missing a member of.
