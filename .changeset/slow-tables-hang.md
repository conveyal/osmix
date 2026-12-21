---
"osmix": patch
---

A `delete()` or `rename()` that overlaps a load or replacement of the same dataset ID now wins. The load rejects with the new `OsmixDatasetRemovedError`, removes what it created on the control worker, and no longer re-registers the removed ID for restart recovery, where the next restart failed with `OsmixDatasetLossError`. Subclasses get `removalMark()`, `assertNotRemovedSince()` and `discardIfRemoved()`, and `populateOtherWorkers()` takes the mark.
